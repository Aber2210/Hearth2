// F12-02 远程会话端到端加密中继：真实 WebSocket 中继 + 真实网关，远端观看者自己握钥解密；
// 中继只看得到握手公钥与密文信封，鉴权/RBAC/状态流与既有网关一致；观看者断开后网关出站重连。
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import {
  acceptRelayHandshake, ApiTunnelResponseSchema, generateE2eKeyPair, openE2eMessage, parseHubMessage,
  parseRelayHubMessage, PROTOCOL_VERSION, RELAY_HANDSHAKE_VERSION, RelayAcceptV2Schema, sealE2eMessage,
  type ApiTunnelAnswer, type ApiTunnelRequestInput, type ClientMessage, type E2eKey, type HubMessage, type RelayHubMessage,
} from '@hearth/protocol';
import { createRelay, relayEndpoint } from '../src/relay.ts';
import { demoPlan, demoScene } from '../src/demo.ts';
import { type Hub, type RelayInfo } from '../src/server.ts';
import { createHubWithFixtureConsent as createHub } from './hubConsentFixture.ts';

const scene = demoScene();
const plan = demoPlan(scene);
const freshDir = (): string => mkdtempSync(join(tmpdir(), 'hearth-f12-relay-'));
const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

async function waitFor(check: () => boolean, what: string, timeoutMs = 5000): Promise<void> {
  const began = Date.now();
  while (!check()) {
    if (Date.now() - began > timeoutMs) throw new Error(`等待超时：${what}`);
    await sleep(10);
  }
}

/** A remote viewer that only has the pinned hub public key; it never trusts the relay. */
class RemoteViewer {
  readonly messages: HubMessage[] = [];
  decryptErrors = 0;
  /** True once the v2 accept was opened with the pinned hub key (WU-277); `acceptError` says why it was not. */
  accepted = false;
  acceptError: string | undefined;
  closeNotice: number | undefined;
  private readonly ws: WebSocket;
  private key: E2eKey | undefined;
  private queue: Promise<void> = Promise.resolve();
  private nextApiId = 0;
  private nextSendSeq = 0;
  private nextReceiveSeq = 0;
  private readonly apiPending = new Map<string, (answer: ApiTunnelAnswer) => void>();

  private constructor(ws: WebSocket) {
    this.ws = ws;
  }

  static async connect(relayUrl: string, channel: string, hubKey: string, key?: string): Promise<RemoteViewer> {
    const ws = new WebSocket(relayEndpoint(relayUrl, channel, 'viewer', key));
    const viewer = new RemoteViewer(ws);
    await new Promise<void>((resolve, reject) => {
      ws.addEventListener('open', () => resolve(), { once: true });
      ws.addEventListener('error', () => reject(new Error('无法连接中继')), { once: true });
    });
    const pair = await generateE2eKeyPair();
    ws.addEventListener('message', (event) => {
      const message = parseRelayHubMessage(String(event.data));
      if (message === undefined) return;
      if (message.type === 'e2e.accept') {
        viewer.queue = viewer.queue.then(async () => {
          const accept = RelayAcceptV2Schema.safeParse(message);
          if (!accept.success) {
            viewer.acceptError = 'not a v2 accept';
            return;
          }
          const result = await acceptRelayHandshake(pair, hubKey, accept.data);
          if (!result.ok) {
            viewer.acceptError = result.reason;
            return;
          }
          viewer.accepted = true;
          viewer.key = result.sessionKey;
        });
        return;
      }
      if (message.type === 'e2e.close') {
        viewer.closeNotice = message.code;
        return;
      }
      const sealedMessage: Extract<RelayHubMessage, { type: 'e2e.sealed' }> = message;
      viewer.queue = viewer.queue.then(async () => {
        if (viewer.key === undefined) {
          viewer.decryptErrors += 1;
          return;
        }
        try {
          const plain = await openE2eMessage(viewer.key, {
            iv: sealedMessage.iv, ct: sealedMessage.ct, seq: sealedMessage.seq,
          }, viewer.nextReceiveSeq);
          viewer.nextReceiveSeq += 1;
          let tagged: unknown;
          try {
            tagged = JSON.parse(plain);
          } catch {
            tagged = undefined;
          }
          const tag = typeof tagged === 'object' && tagged !== null ? (tagged as { type?: unknown }).type : undefined;
          if (tag === 'api.response') {
            const response = ApiTunnelResponseSchema.safeParse(tagged);
            if (!response.success) {
              viewer.decryptErrors += 1;
              return;
            }
            const resolve = viewer.apiPending.get(response.data.id);
            if (resolve !== undefined) {
              viewer.apiPending.delete(response.data.id);
              resolve({ status: response.data.status, body: response.data.body });
            }
            return;
          }
          const parsed = parseHubMessage(plain);
          if (parsed.ok) viewer.messages.push(parsed.value);
          else viewer.decryptErrors += 1;
        } catch {
          viewer.decryptErrors += 1;
        }
      });
    });
    ws.send(JSON.stringify({ type: 'e2e.hello', pub: pair.publicKeyText, v: RELAY_HANDSHAKE_VERSION }));
    await waitFor(() => viewer.key !== undefined, `握手完成（${viewer.acceptError ?? '等待应答'}）`);
    return viewer;
  }

  async send(message: ClientMessage): Promise<void> {
    assert.ok(this.key, 'session key ready');
    const seq = this.nextSendSeq;
    this.nextSendSeq += 1;
    const sealed = await sealE2eMessage(this.key, JSON.stringify(message), seq);
    this.ws.send(JSON.stringify({ type: 'e2e.sealed', ...sealed }));
  }

  async request(input: ApiTunnelRequestInput): Promise<ApiTunnelAnswer> {
    assert.ok(this.key, 'session key ready');
    this.nextApiId += 1;
    const id = `test-api-${this.nextApiId}`;
    const answer = new Promise<ApiTunnelAnswer>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.apiPending.delete(id);
        reject(new Error('API 隧道响应超时'));
      }, 5000);
      this.apiPending.set(id, (value) => {
        clearTimeout(timer);
        resolve(value);
      });
    });
    const seq = this.nextSendSeq;
    this.nextSendSeq += 1;
    const sealed = await sealE2eMessage(this.key, JSON.stringify({ type: 'api.request', id, ...input }), seq);
    this.ws.send(JSON.stringify({ type: 'e2e.sealed', ...sealed }));
    return answer;
  }

  async until(testFn: (message: HubMessage) => boolean, timeoutMs = 5000): Promise<HubMessage> {
    await waitFor(() => this.messages.some(testFn), '收到预期加密消息', timeoutMs);
    const found = this.messages.find(testFn);
    assert.ok(found);
    return found;
  }

  close(): void {
    this.ws.close();
  }
}

test('F12-02 remote viewer gets the encrypted stream through an opaque relay, sends commands, and the relay sees no plaintext', async () => {
  const forwarded: Array<{ from: 'hub' | 'viewer'; data: string }> = [];
  const relay = await createRelay({ port: 0, onForward: (from, data) => forwarded.push({ from, data }) });
  let hub: Hub | undefined;
  try {
    hub = await createHub({
      scene, plan, dataDir: freshDir(), token: 'pair-e2e', port: 0, clock: false,
      relay: { url: relay.url, channel: 'home-1', reconnectMs: 30 },
    });
    const info: RelayInfo | undefined = hub.relay;
    assert.ok(info);
    assert.equal(info.channel, 'home-1');
    assert.equal(info.publicKey.length, 43);
    await waitFor(() => relay.status().some((s) => s.channel === 'home-1' && s.hub), '网关出站连接中继');

    const viewer = await RemoteViewer.connect(relay.url, 'home-1', info.publicKey);
    assert.equal(viewer.accepted, true, `观看者用固定的网关公钥打开了握手应答（${viewer.acceptError ?? ''}）`);
    await viewer.send({ type: 'hello', clientId: 'remote-1', version: PROTOCOL_VERSION, token: 'pair-e2e' });
    const welcome = await viewer.until((m) => m.type === 'welcome');
    assert.ok(welcome.type === 'welcome');
    assert.equal(welcome.scene.id, scene.id);
    assert.equal(welcome.role, 'owner');
    assert.equal(welcome.drills.length, 8);
    await waitFor(() => hub?.viewers() === 1, '远端观看者计入网关观看人数');

    hub.startDrill('fall-living-room', 1);
    hub.tick(5);
    const state = await viewer.until((m) => m.type === 'state' && m.snapshot.drill?.id === 'fall-living-room');
    assert.ok(state.type === 'state');

    await viewer.send({ type: 'ping', nonce: 77 });
    const pong = await viewer.until((m) => m.type === 'pong');
    assert.ok(pong.type === 'pong' && pong.nonce === 77);

    await viewer.send({ type: 'mode.set', mode: 'night' });
    const night = await viewer.until((m) => m.type === 'state' && m.snapshot.mode === 'night');
    assert.ok(night.type === 'state');
    assert.equal(hub.driver.mode, 'night');
    assert.equal(viewer.decryptErrors, 0, 'every frame decrypted cleanly');
    assert.deepEqual(relay.status().filter((s) => s.channel === 'home-1'), [{ channel: 'home-1', hub: true, viewer: true }]);

    const parsedFrames = forwarded.map((frame) => ({ from: frame.from, raw: frame.data, parsed: JSON.parse(frame.data) as Record<string, unknown> }));
    assert.ok(parsedFrames.some((f) => f.from === 'viewer' && f.parsed.type === 'e2e.hello'));
    assert.ok(parsedFrames.some((f) => f.from === 'hub' && f.parsed.type === 'e2e.accept'));
    const sealedFrames = parsedFrames.filter((f) => f.parsed.type === 'e2e.sealed');
    assert.ok(sealedFrames.length >= 4, 'welcome / state / pong / night state crossed the relay sealed');
    for (const frame of parsedFrames) {
      assert.equal(frame.raw.includes('pair-e2e'), false, '配对令牌不以明文经过中继');
      assert.equal(frame.raw.includes('"welcome"'), false, '状态流消息不以明文经过中继');
      assert.equal(frame.raw.includes('"state"'), false);
      assert.equal(frame.raw.includes('"drill"'), false);
      if (frame.parsed.type === 'e2e.sealed') {
        assert.deepEqual(Object.keys(frame.parsed).sort(), ['ct', 'iv', 'seq', 'type']);
      }
    }

    const audit = hub.journal.read('audit');
    assert.ok(audit.some((line) => line.kind === 'relay.tunnel_opened' && line.data.channel === 'home-1'));
    assert.ok(audit.some((line) => line.kind === 'relay.session_opened' && line.data.channel === 'home-1'));
    const connected = audit.find((line) => line.kind === 'viewer.connected' && String(line.data.remote).startsWith('relay:'));
    assert.ok(connected);
    assert.equal(connected.data.role, 'owner');
    assert.equal(connected.data.accountId, null);
    assert.equal(hub.journal.verify('audit'), true);

    viewer.close();
    await waitFor(() => relay.status().some((s) => s.channel === 'home-1' && s.hub && !s.viewer), '观看者离开后网关重新出站连接');
    await waitFor(() => hub?.viewers() === 0, '观看者从网关移除');
  } finally {
    await hub?.close();
    await relay.close();
  }
});

test('F12-02 wrong credentials are refused inside the encrypted channel and a fresh session works after reconnect', async () => {
  const relay = await createRelay({ port: 0 });
  let hub: Hub | undefined;
  try {
    hub = await createHub({
      scene, plan, dataDir: freshDir(), token: 'pair-e2e', port: 0, clock: false,
      relay: { url: relay.url, channel: 'home-2', reconnectMs: 30 },
    });
    await waitFor(() => relay.status().some((s) => s.channel === 'home-2' && s.hub), '网关出站连接中继');

    const hubKey = hub.relay?.publicKey ?? '';
    assert.equal(hubKey.length, 43);
    const stranger = await RemoteViewer.connect(relay.url, 'home-2', hubKey);
    await stranger.send({ type: 'hello', clientId: 'stranger', version: PROTOCOL_VERSION, token: 'guess' });
    const refused = await stranger.until((m) => m.type === 'error');
    assert.ok(refused.type === 'error' && refused.code === 'unauthorized');
    await waitFor(() => stranger.closeNotice === 4001, '加密错误后收到加密通道关闭码 4001');
    await waitFor(() => relay.status().some((s) => s.channel === 'home-2' && s.hub && !s.viewer), '网关再次连上中继');
    stranger.close();

    const friend = await RemoteViewer.connect(relay.url, 'home-2', hubKey);
    assert.equal(friend.accepted, true, `第二个观看者用固定的网关公钥打开了握手应答（${friend.acceptError ?? ''}）`);
    await friend.send({ type: 'hello', clientId: 'friend', version: PROTOCOL_VERSION, token: 'pair-e2e' });
    const welcome = await friend.until((m) => m.type === 'welcome');
    assert.ok(welcome.type === 'welcome' && welcome.scene.id === scene.id);

    const audit = hub.journal.read('audit');
    const refusal = audit.find((line) => line.kind === 'viewer.refused' && line.data.reason === 'unauthorized');
    assert.ok(refusal);
    assert.equal(String(refusal.data.remote), 'relay:home-2');
    assert.ok(audit.filter((line) => line.kind === 'relay.session_opened').length >= 2, '每个观看者独立握手');
    assert.equal(hub.journal.verify('audit'), true);

    friend.close();
    await waitFor(() => hub?.viewers() === 0, '观看者断开');
  } finally {
    await hub?.close();
    await relay.close();
  }
});

test('F12-02 API tunnel runs /api calls inside the encrypted relay session with auth, RBAC, validation and audit reused', async () => {
  const forwarded: Array<{ from: 'hub' | 'viewer'; data: string }> = [];
  const relay = await createRelay({ port: 0, onForward: (from, data) => forwarded.push({ from, data }) });
  let hub: Hub | undefined;
  try {
    hub = await createHub({
      scene, plan, dataDir: freshDir(), token: 'pair-e2e', port: 0, clock: false, stateEverySteps: 1,
      relay: { url: relay.url, channel: 'home-api', reconnectMs: 30 },
    });
    await waitFor(() => relay.status().some((s) => s.channel === 'home-api' && s.hub), '网关连接中继');
    const viewer = await RemoteViewer.connect(relay.url, 'home-api', hub.relay?.publicKey ?? '');
    await viewer.send({ type: 'hello', clientId: 'remote-api', version: PROTOCOL_VERSION, token: 'pair-e2e' });
    await viewer.until((m) => m.type === 'welcome');

    // Wrong token is refused by the same API auth inside the tunnel.
    const refused = await viewer.request({ method: 'GET', path: '/api/notifications', token: 'wrong' });
    assert.equal(refused.status, 401);
    assert.equal((refused.body as { error?: string }).error, 'unauthorized');

    hub.startDrill('fall-living-room', 1);
    hub.tick(30);
    hub.stopDrill();

    const notifications = await viewer.request({ method: 'GET', path: '/api/notifications', token: 'pair-e2e' });
    assert.equal(notifications.status, 200);
    const notifyBody = notifications.body as { policy: { channels: Array<{ id: string }> }; deliveries: unknown[] };
    assert.deepEqual(notifyBody.policy.channels.map((channel) => channel.id), ['in-app', 'system-push']);
    assert.equal(Array.isArray(notifyBody.deliveries), true);

    const runs = await viewer.request({ method: 'GET', path: '/api/replay/runs', token: 'pair-e2e' });
    assert.equal(runs.status, 200);
    const runList = (runs.body as { runs: Array<{ runId: string; frames: number }> }).runs;
    assert.equal(runList.length, 1);
    assert.ok((runList[0]?.frames ?? 0) > 0);
    const runId = runList[0]?.runId ?? '';
    const frame = await viewer.request({ method: 'GET', path: `/api/replay?run=${encodeURIComponent(runId)}&t=1`, token: 'pair-e2e' });
    assert.equal(frame.status, 200);
    assert.equal((frame.body as { frame: { runId: string } }).frame.runId, runId);

    const badPolicy = await viewer.request({
      method: 'POST', path: '/api/notifications/policy', token: 'pair-e2e',
      body: { channels: [{ id: 'only', kind: 'in_app', enabled: true, minSeverity: 'info' }] },
    });
    assert.equal(badPolicy.status, 400);
    assert.equal((badPolicy.body as { error?: string }).error, 'bad_notify_policy');
    const update = await viewer.request({
      method: 'POST', path: '/api/notifications/policy', token: 'pair-e2e',
      body: { quietHours: { enabled: true, start: '23:00', end: '06:00', utcOffsetMinutes: 480 } },
    });
    assert.equal(update.status, 200);
    assert.equal((update.body as { policy: { quietHours: { utcOffsetMinutes: number } } }).policy.quietHours.utcOffsetMinutes, 480);
    const after = await viewer.request({ method: 'GET', path: '/api/notifications', token: 'pair-e2e' });
    assert.equal((after.body as { policy: { quietHours: { enabled: boolean } } }).policy.quietHours.enabled, true);

    const outside = await viewer.request({ method: 'GET', path: '/etc/passwd', token: 'pair-e2e' });
    assert.equal(outside.status, 404);
    assert.equal((outside.body as { error?: string }).error, 'not_found');
    const oversized = await viewer.request({ method: 'POST', path: '/api/notifications/policy', token: 'pair-e2e', body: { blob: 'x'.repeat(20_000) } });
    assert.equal(oversized.status, 400);
    assert.equal((oversized.body as { error?: string }).error, 'bad_request');

    // Relay sees only handshake keys and sealed envelopes; tokens and API payloads never cross in clear.
    for (const item of forwarded) {
      assert.equal(item.data.includes('pair-e2e'), false, '配对令牌不以明文经过中继');
      assert.equal(item.data.includes('"api.request"'), false);
      assert.equal(item.data.includes('"policy"'), false);
      assert.equal(item.data.includes('"quietHours"'), false);
    }
    const audit = hub.journal.read('audit');
    assert.ok(audit.some((line) => line.kind === 'api.refused' && line.data.reason === 'unauthorized'));
    assert.ok(audit.some((line) => line.kind === 'replay.viewed'));
    assert.ok(audit.some((line) => line.kind === 'notify.policy_updated'));
    assert.equal(hub.journal.verify('audit'), true);

    viewer.close();
    await waitFor(() => hub?.viewers() === 0, '观看者断开');
  } finally {
    await hub?.close();
    await relay.close();
  }
});

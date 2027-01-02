// F12-02 relay anti-replay (WU-102): a replayed sealed viewer frame is rejected by sequence check,
// audited as relay.message_rejected (seq_mismatch), and closes the tunnel without re-running the command.
// WU-277 (audit R1-AS-02 / K5 and R1-AS-09 / K6): a recorded handshake must not restore an old session key,
// a handshake public key already used on this hub is refused (bounded memory), the pre-WU-277 handshake is
// refused explicitly, and tunnelled API calls need the viewer to have authenticated in the channel first.
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import {
  acceptRelayHandshake, ApiTunnelResponseSchema, deriveE2eKey, generateE2eKeyPair, importE2ePublicKey,
  openE2eMessage, parseHubMessage, parseRelayHubMessage, PROTOCOL_VERSION, RelayAcceptV2Schema, sealE2eMessage,
  type ApiTunnelAnswer, type ApiTunnelRequestInput, type ClientMessage, type E2eKey, type E2eKeyPair, type HubMessage,
  type SealedEnvelope,
} from '@hearth/protocol';
import { createRelay, relayEndpoint } from '../src/relay.ts';
import { demoPlan, demoScene } from '../src/demo.ts';
import { type Hub } from '../src/server.ts';
import { createHubWithFixtureConsent as createHub } from './hubConsentFixture.ts';

const scene = demoScene();
const plan = demoPlan(scene);
const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

async function waitFor(check: () => boolean, what: string, timeoutMs = 5000): Promise<void> {
  const began = Date.now();
  while (!check()) {
    if (Date.now() - began > timeoutMs) throw new Error(`等待超时：${what}`);
    await sleep(10);
  }
}

/** The reason of an `e2e.close` frame read as raw JSON ('' when it has none); undefined for any other frame. */
const closeReasonOf = (raw: string): string | undefined => {
  try {
    const frame = JSON.parse(raw) as { type?: unknown; reason?: unknown };
    if (frame.type !== 'e2e.close') return undefined;
    return typeof frame.reason === 'string' ? frame.reason : '';
  } catch {
    return undefined;
  }
};

const auditOf = (hub: Hub, kind: string, reason?: string): Array<{ data: Record<string, unknown> }> =>
  hub.journal.read('audit').filter((line) => line.kind === kind && (reason === undefined || line.data.reason === reason));

async function dial(relayUrl: string, channel: string): Promise<WebSocket> {
  const ws = new WebSocket(relayEndpoint(relayUrl, channel, 'viewer'));
  await new Promise<void>((resolve, reject) => {
    ws.addEventListener('open', () => resolve(), { once: true });
    ws.addEventListener('error', () => reject(new Error('无法连接中继')), { once: true });
  });
  return ws;
}

/** A remote viewer holding only the pinned hub public key; it speaks handshake v2 only. */
class ReplayViewer {
  readonly messages: HubMessage[] = [];
  readonly sent: string[] = [];
  readonly helloRaw: string;
  readonly ready: Promise<void>;
  /** The v2 accept exactly as it crossed the relay. */
  accept: SealedEnvelope | undefined;
  handshakeError: unknown;
  private readonly ws: WebSocket;
  private readonly hubKey: string;
  /** This viewer's handshake key pair, kept so a test can derive the pre-WU-277 key from it. */
  readonly pair: E2eKeyPair;
  private key: E2eKey | undefined;
  private nextSendSeq = 0;
  private nextReceiveSeq = 0;
  private nextApiId = 0;
  private queue: Promise<void> = Promise.resolve();
  private readonly apiPending = new Map<string, (answer: ApiTunnelAnswer) => void>();
  private resolveReady!: () => void;

  private constructor(ws: WebSocket, pair: E2eKeyPair, hubKey: string) {
    this.ws = ws;
    this.pair = pair;
    this.hubKey = hubKey;
    this.helloRaw = JSON.stringify({ type: 'e2e.hello', pub: pair.publicKeyText, v: 2 });
    this.ready = new Promise<void>((resolve) => {
      this.resolveReady = resolve;
    });
    ws.addEventListener('message', (event) => {
      const message = parseRelayHubMessage(String(event.data));
      if (message === undefined) return;
      if (message.type === 'e2e.accept') {
        this.queue = this.queue.then(async () => {
          if (this.key !== undefined) return;
          const accept = RelayAcceptV2Schema.safeParse(message);
          if (!accept.success) {
            this.handshakeError = new Error('网关的应答不是 v2 信封');
            return;
          }
          this.accept = accept.data;
          const result = await acceptRelayHandshake(this.pair, this.hubKey, accept.data);
          if (!result.ok) {
            this.handshakeError = new Error(`握手被拒绝：${result.reason}`);
            return;
          }
          this.key = result.sessionKey;
          this.resolveReady();
        });
        return;
      }
      if (message.type === 'e2e.close') return;
      this.queue = this.queue.then(async () => {
        if (this.key === undefined) return;
        try {
          const plain = await openE2eMessage(this.key, message, this.nextReceiveSeq);
          this.nextReceiveSeq += 1;
          let tagged: unknown;
          try {
            tagged = JSON.parse(plain);
          } catch {
            tagged = undefined;
          }
          const tag = typeof tagged === 'object' && tagged !== null ? (tagged as { type?: unknown }).type : undefined;
          if (tag === 'api.response') {
            const response = ApiTunnelResponseSchema.safeParse(tagged);
            if (response.success) this.apiPending.get(response.data.id)?.({ status: response.data.status, body: response.data.body });
            return;
          }
          const parsed = parseHubMessage(plain);
          if (parsed.ok) this.messages.push(parsed.value);
        } catch {
          // Tampered or replayed hub frames are ignored by this viewer.
        }
      });
    });
  }

  static async connect(relayUrl: string, channel: string, hubKey: string): Promise<ReplayViewer> {
    const ws = await dial(relayUrl, channel);
    const viewer = new ReplayViewer(ws, await generateE2eKeyPair(), hubKey);
    ws.send(viewer.helloRaw);
    // Never wait on the socket promise alone: a refused handshake would hang the runner.
    await Promise.race([
      viewer.ready,
      sleep(5000).then(() => {
        throw new Error(`握手没有完成：${viewer.handshakeError === undefined ? '网关没有应答' : String(viewer.handshakeError)}`);
      }),
    ]);
    return viewer;
  }

  private async seal(key: E2eKey, plain: string): Promise<string> {
    const seq = this.nextSendSeq;
    this.nextSendSeq += 1;
    return JSON.stringify({ type: 'e2e.sealed', ...(await sealE2eMessage(key, plain, seq)) });
  }

  async send(message: ClientMessage): Promise<string> {
    assert.ok(this.key, 'session key ready');
    const raw = await this.seal(this.key, JSON.stringify(message));
    this.sent.push(raw);
    this.ws.send(raw);
    return raw;
  }

  request(input: ApiTunnelRequestInput): Promise<ApiTunnelAnswer> {
    assert.ok(this.key, 'session key ready');
    const key = this.key;
    const id = `replay-api-${(this.nextApiId += 1)}`;
    const answer = new Promise<ApiTunnelAnswer>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.apiPending.delete(id);
        reject(new Error('接口隧道响应超时'));
      }, 5000);
      this.apiPending.set(id, (value) => {
        clearTimeout(timer);
        resolve(value);
      });
    });
    void this.seal(key, JSON.stringify({ type: 'api.request', id, ...input })).then((raw) => {
      this.sent.push(raw);
      this.ws.send(raw);
    });
    return answer;
  }

  replay(raw: string): void {
    this.ws.send(raw);
  }

  async until(match: (message: HubMessage) => boolean, timeoutMs = 5000): Promise<HubMessage> {
    await waitFor(() => this.messages.some(match), '收到预期加密消息', timeoutMs);
    const found = this.messages.find(match);
    assert.ok(found);
    return found;
  }

  close(): void {
    this.ws.close();
  }
}

const hubReady = (relay: Awaited<ReturnType<typeof createRelay>>, channel: string): boolean =>
  relay.status().some((s) => s.channel === channel && s.hub && !s.viewer);

test('F12-02 replayed sealed viewer frame is rejected with seq_mismatch audit and closes the session', async () => {
  const relay = await createRelay({ port: 0 });
  let hub: Hub | undefined;
  try {
    hub = await createHub({
      scene, plan, dataDir: mkdtempSync(join(tmpdir(), 'hearth-f12-relay-replay-')), token: 'pair-e2e',
      port: 0, clock: false, relay: { url: relay.url, channel: 'home-replay', reconnectMs: 30 },
    });
    await waitFor(() => relay.status().some((s) => s.channel === 'home-replay' && s.hub), '网关连接中继');
    const viewer = await ReplayViewer.connect(relay.url, 'home-replay', hub.relay?.publicKey ?? '');
    await viewer.send({ type: 'hello', clientId: 'replay-viewer', version: PROTOCOL_VERSION, token: 'pair-e2e' });
    await viewer.until((m) => m.type === 'welcome');
    await waitFor(() => hub?.viewers() === 1, '观看者已接入');

    await viewer.send({ type: 'ping', nonce: 4242 });
    await viewer.until((m) => m.type === 'pong' && m.nonce === 4242);
    const captured = viewer.sent.at(-1);
    assert.ok(captured !== undefined && captured.includes('"seq":1'), 'ping was sealed with sequence 1');

    viewer.replay(captured);
    await waitFor(
      () => hub!.journal.read('audit').some((line) => line.kind === 'relay.message_rejected' && line.data.reason === 'seq_mismatch'),
      '重放帧被审计为 seq_mismatch',
    );
    await waitFor(() => hub?.viewers() === 0, '重放后会话关闭');
    await waitFor(() => relay.status().some((s) => s.channel === 'home-replay' && s.hub && !s.viewer), '网关重新连接中继等待新观看者');

    const line = hub.journal.read('audit').find((entry) => entry.kind === 'relay.message_rejected' && entry.data.reason === 'seq_mismatch');
    assert.ok(line);
    assert.equal(line.data.channel, 'home-replay');
    assert.equal(line.data.expected, 2);
    assert.equal(line.data.received, 1);
    assert.equal(viewer.messages.filter((m) => m.type === 'pong' && m.nonce === 4242).length, 1, 'replayed ping is not processed again');
    assert.equal(hub.journal.verify('audit'), true);
    viewer.close();
  } finally {
    await hub?.close();
    await relay.close();
  }
});

test('F12-02 a recorded handshake replayed with its sealed frames never restores the old session (WU-277, audit R1-AS-02)', async () => {
  const relay = await createRelay({ port: 0 });
  let hub: Hub | undefined;
  let attacker: WebSocket | undefined;
  try {
    hub = await createHub({
      scene, plan, dataDir: mkdtempSync(join(tmpdir(), 'hearth-f12-relay-recording-')), token: 'pair-e2e',
      port: 0, clock: false, relay: { url: relay.url, channel: 'home-recording', reconnectMs: 30 },
    });
    await waitFor(() => relay.status().some((s) => s.channel === 'home-recording' && s.hub), '网关连接中继');
    const hubKey = hub.relay?.publicKey ?? '';
    assert.equal(hubKey.length, 43);
    const viewer = await ReplayViewer.connect(relay.url, 'home-recording', hubKey);
    await viewer.send({ type: 'hello', clientId: 'recorded', version: PROTOCOL_VERSION, token: 'pair-e2e' });
    await viewer.until((m) => m.type === 'welcome');
    await viewer.send({ type: 'ping', nonce: 4242 });
    await viewer.until((m) => m.type === 'pong' && m.nonce === 4242);
    await waitFor(() => hub?.viewers() === 1, '观看者已接入');
    const recording = [viewer.helloRaw, ...viewer.sent];
    viewer.close();
    await waitFor(() => hubReady(relay, 'home-recording'), '观看者离开后网关重新连接中继');
    assert.equal(auditOf(hub, 'relay.session_opened').length, 1);

    // Someone who recorded the viewer's side of the relay replays hello and frames verbatim.
    attacker = await dial(relay.url, 'home-recording');
    let closedByHub = false;
    attacker.addEventListener('message', (event) => {
      if (closeReasonOf(String(event.data)) !== undefined) closedByHub = true;
    });
    attacker.addEventListener('close', () => {
      closedByHub = true;
    });
    for (const raw of recording) attacker.send(raw);
    await waitFor(
      () => auditOf(hub!, 'relay.handshake_rejected', 'replayed_hello').length > 0 || auditOf(hub!, 'viewer.connected').length > 1,
      '重放的握手被拒绝或被接受',
    );
    assert.equal(auditOf(hub, 'relay.handshake_rejected', 'replayed_hello').length, 1, '重放的握手公钥被拒绝并审计');
    assert.equal(auditOf(hub, 'relay.session_opened').length, 1, '重放没有开出第二个会话');
    assert.equal(auditOf(hub, 'viewer.connected').length, 1, '录下的内层 hello 没有再生效一次');
    assert.equal(hub.viewers(), 0, '重放的密文帧没有被当成观看者命令执行');
    // The frame key came from a hub key made for that one handshake: the pre-WU-277 key (static hub key x
    // viewer key) does not even open the accept, let alone the frames.
    assert.ok(viewer.accept, '收到 v2 应答信封');
    const preFixKey = await deriveE2eKey(viewer.pair.privateKey, await importE2ePublicKey(hubKey));
    await assert.rejects(openE2eMessage(preFixKey, viewer.accept, 0), '修复前由网关静态公钥派生的密钥打不开新应答');
    await waitFor(() => closedByHub, '网关关闭了重放连接');
    assert.equal(hub.journal.verify('audit'), true);
  } finally {
    attacker?.close();
    await hub?.close();
    await relay.close();
  }
});

test('F12-02 a handshake public key already used on this hub is refused, and the memory of used keys stays bounded (WU-277)', async () => {
  const relay = await createRelay({ port: 0 });
  let hub: Hub | undefined;
  const sockets: WebSocket[] = [];
  try {
    hub = await createHub({
      scene, plan, dataDir: mkdtempSync(join(tmpdir(), 'hearth-f12-relay-duplicate-')), token: 'pair-e2e',
      port: 0, clock: false, relay: { url: relay.url, channel: 'home-duplicate', reconnectMs: 30, handshakeMemory: 2 },
    });
    await waitFor(() => relay.status().some((s) => s.channel === 'home-duplicate' && s.hub), '网关连接中继');
    const helloOf = async (): Promise<string> =>
      JSON.stringify({ type: 'e2e.hello', pub: (await generateE2eKeyPair()).publicKeyText, v: 2 });

    /** Send one hello on a fresh relay connection; report whether the hub refused it or opened a session. */
    const attempt = async (raw: string): Promise<'refused' | 'opened'> => {
      const ws = await dial(relay.url, 'home-duplicate');
      sockets.push(ws);
      const rejected = auditOf(hub!, 'relay.handshake_rejected', 'replayed_hello').length;
      const opened = auditOf(hub!, 'relay.session_opened').length;
      ws.send(raw);
      await waitFor(
        () => auditOf(hub!, 'relay.handshake_rejected', 'replayed_hello').length > rejected || auditOf(hub!, 'relay.session_opened').length > opened,
        '握手被拒绝或被接受',
      );
      ws.close();
      await waitFor(() => hubReady(relay, 'home-duplicate'), '网关重新连接中继');
      return auditOf(hub!, 'relay.session_opened').length > opened ? 'opened' : 'refused';
    };

    const [first, second, third] = [await helloOf(), await helloOf(), await helloOf()];
    assert.equal(await attempt(first), 'opened');
    assert.equal(await attempt(first), 'refused', '同一握手公钥第二次被拒绝');
    assert.equal(await attempt(second), 'opened');
    assert.equal(await attempt(third), 'opened');
    assert.equal(await attempt(second), 'refused', '记忆容量内的公钥仍被拒绝');
    assert.equal(await attempt(first), 'opened', '记忆有界：最早的公钥已被淘汰，握手只会开出全新密钥的会话');
    assert.equal(auditOf(hub, 'relay.handshake_rejected', 'replayed_hello').length, 2);
  } finally {
    for (const ws of sockets) ws.close();
    await hub?.close();
    await relay.close();
  }
});

test('F12-02 a handshake without a version is refused with an explicit close instead of the replayable static-key handshake (WU-277)', async () => {
  const relay = await createRelay({ port: 0 });
  let hub: Hub | undefined;
  let ws: WebSocket | undefined;
  try {
    hub = await createHub({
      scene, plan, dataDir: mkdtempSync(join(tmpdir(), 'hearth-f12-relay-legacy-')), token: 'pair-e2e',
      port: 0, clock: false, relay: { url: relay.url, channel: 'home-legacy', reconnectMs: 30 },
    });
    await waitFor(() => relay.status().some((s) => s.channel === 'home-legacy' && s.hub), '网关连接中继');
    ws = await dial(relay.url, 'home-legacy');
    const closes: string[] = [];
    let socketClosed = false;
    ws.addEventListener('message', (event) => {
      const reason = closeReasonOf(String(event.data));
      if (reason !== undefined) closes.push(reason);
    });
    ws.addEventListener('close', () => {
      socketClosed = true;
    });
    ws.send(JSON.stringify({ type: 'e2e.hello', pub: (await generateE2eKeyPair()).publicKeyText }));
    await waitFor(
      () => closes.length > 0 || socketClosed || auditOf(hub!, 'relay.session_opened').length > 0,
      '旧版握手被关闭或被接受',
    );
    assert.deepEqual(closes, ['legacy_hello'], '旧版 hello 得到带原因的明确关闭');
    assert.equal(auditOf(hub, 'relay.session_opened').length, 0, '旧版 hello 不再开出会话');
    assert.equal(auditOf(hub, 'relay.handshake_rejected', 'legacy_hello').length, 1);
    assert.equal(hub.journal.verify('audit'), true);
  } finally {
    ws?.close();
    await hub?.close();
    await relay.close();
  }
});

test('F12-02 api.request inside the tunnel is refused until the viewer has authenticated in the encrypted channel (WU-277, audit R1-AS-09)', async () => {
  const relay = await createRelay({ port: 0 });
  let hub: Hub | undefined;
  try {
    hub = await createHub({
      scene, plan, dataDir: mkdtempSync(join(tmpdir(), 'hearth-f12-relay-api-gate-')), token: 'pair-e2e',
      port: 0, clock: false, relay: { url: relay.url, channel: 'home-api-gate', reconnectMs: 30 },
    });
    await waitFor(() => relay.status().some((s) => s.channel === 'home-api-gate' && s.hub), '网关连接中继');
    // Handshake only: the pairing token in the request is valid, but nobody has said hello in the channel.
    const viewer = await ReplayViewer.connect(relay.url, 'home-api-gate', hub.relay?.publicKey ?? '');
    const refused = await viewer.request({ method: 'GET', path: '/api/notifications', token: 'pair-e2e' });
    assert.equal(refused.status, 401, `未认证的接口请求被拒绝，实际 ${refused.status}`);
    assert.deepEqual(refused.body, { error: 'unauthenticated', message: '请先在加密通道内完成观看者认证' });
    assert.equal(auditOf(hub, 'relay.api_rejected', 'not_authenticated').length, 1);

    await viewer.send({ type: 'hello', clientId: 'gated', version: PROTOCOL_VERSION, token: 'pair-e2e' });
    await viewer.until((m) => m.type === 'welcome');
    const allowed = await viewer.request({ method: 'GET', path: '/api/notifications', token: 'pair-e2e' });
    assert.equal(allowed.status, 200, '认证后同一请求放行');
    assert.equal(hub.journal.verify('audit'), true);
    viewer.close();
  } finally {
    await hub?.close();
    await relay.close();
  }
});

/** A hub whose API source bucket allows three requests a minute, behind a relay. */
async function limitedHub(channel: string): Promise<{ relay: Awaited<ReturnType<typeof createRelay>>; hub: Hub }> {
  const relay = await createRelay({ port: 0 });
  const hub = await createHub({
    scene, plan, dataDir: mkdtempSync(join(tmpdir(), 'hearth-f12-relay-api-limit-')), token: 'pair-e2e',
    port: 0, clock: false, rateLimit: { maxRequests: 3, windowMs: 60_000 },
    relay: { url: relay.url, channel, reconnectMs: 30 },
  });
  await waitFor(() => relay.status().some((s) => s.channel === channel && s.hub), '网关连接中继');
  return { relay, hub };
}

const ASK: ApiTunnelRequestInput = { method: 'GET', path: '/api/notifications', token: 'pair-e2e' };

/** A viewer that has completed the handshake and said hello in the channel. */
async function signedIn(channel: string, relayUrl: string, hubKey: string): Promise<ReplayViewer> {
  const viewer = await ReplayViewer.connect(relayUrl, channel, hubKey);
  await viewer.send({ type: 'hello', clientId: 'limited', version: PROTOCOL_VERSION, token: 'pair-e2e' });
  await viewer.until((m) => m.type === 'welcome');
  return viewer;
}

test('F12-02 tunnelled API calls are rate limited per relay viewer, not in one shared bucket (WU-277, audit R1-AS-09)', async () => {
  const { relay, hub } = await limitedHub('home-api-bucket');
  try {
    const hubKey = hub.relay?.publicKey ?? '';
    const first = await signedIn('home-api-bucket', relay.url, hubKey);
    for (let round = 0; round < 3; round += 1) assert.equal((await first.request(ASK)).status, 200);
    // The relay pairs one viewer with the hub per channel, so the next viewer comes after this one leaves.
    first.close();
    await waitFor(() => hubReady(relay, 'home-api-bucket'), '观看者离开后网关重新连接中继');
    const second = await signedIn('home-api-bucket', relay.url, hubKey);
    const fresh = await second.request(ASK);
    assert.equal(fresh.status, 200, `另一个观看者有自己的限流桶，实际 ${fresh.status} ${JSON.stringify(fresh.body)}`);
    second.close();
  } finally {
    await hub.close();
    await relay.close();
  }
});

test('F12-02 a rate-limit hit inside the tunnel answers 429, not a 400 (WU-277, audit R1-AS-09)', async () => {
  const { relay, hub } = await limitedHub('home-api-429');
  try {
    const viewer = await signedIn('home-api-429', relay.url, hub.relay?.publicKey ?? '');
    for (let round = 0; round < 3; round += 1) assert.equal((await viewer.request(ASK)).status, 200);
    const exhausted = await viewer.request(ASK);
    assert.equal(exhausted.status, 429, `超限得到 429，实际 ${exhausted.status} ${JSON.stringify(exhausted.body)}`);
    assert.equal((exhausted.body as { error?: string }).error, 'rate_limited');
    viewer.close();
  } finally {
    await hub.close();
    await relay.close();
  }
});

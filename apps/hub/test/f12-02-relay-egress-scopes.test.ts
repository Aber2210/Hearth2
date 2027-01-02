// F12-02 / NFR-S1 relay channel/global egress quotas (WU-123): channel quotas shared by hub+viewer,
// global quotas spanning channels/roles, fail-closed 4429 close of receiving target and relay-main flags.
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { join } from 'node:path';
import test from 'node:test';
import { WebSocket } from 'ws';
import { createRelay, relayEndpoint } from '../src/relay.ts';

const ROOT = join(import.meta.dirname, '..', '..', '..');
const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

async function waitFor(check: () => boolean, what: string, timeoutMs = 5000): Promise<void> {
  const began = Date.now();
  while (!check()) {
    if (Date.now() - began > timeoutMs) throw new Error(`等待超时：${what}`);
    await sleep(10);
  }
}

const open = (url: string): Promise<WebSocket> => new Promise((resolve, reject) => {
  const ws = new WebSocket(url);
  ws.addEventListener('open', () => resolve(ws), { once: true });
  ws.addEventListener('error', () => reject(new Error(`无法连接中继：${url}`)), { once: true });
});

const closedCode = (ws: WebSocket): Promise<number> => new Promise((resolve) => {
  ws.addEventListener('close', (event) => resolve(event.code), { once: true });
});

test('F12-02 relay channel egress quota is shared by hub and viewer and isolated per channel', async () => {
  const limited: Array<[string, string]> = [];
  const relay = await createRelay({
    port: 0,
    channelEgressLimit: { maxMessages: 2, maxBytes: 100, windowMs: 60000 },
    egressLimit: false,
    globalEgressLimit: false,
    rateLimit: false,
    globalRateLimit: false,
    channelRateLimit: false,
    onRateLimited: (role, channel) => limited.push([role, channel]),
  });
  try {
    const hubA = await open(relayEndpoint(relay.url, 'chan-a', 'hub'));
    const viewerA = await open(relayEndpoint(relay.url, 'chan-a', 'viewer'));
    const hubB = await open(relayEndpoint(relay.url, 'chan-b', 'hub'));
    const viewerB = await open(relayEndpoint(relay.url, 'chan-b', 'viewer'));
    const hubAInbox: string[] = [];
    const viewerAInbox: string[] = [];
    const hubBInbox: string[] = [];
    const viewerBInbox: string[] = [];
    hubA.addEventListener('message', (event) => hubAInbox.push(String(event.data)));
    viewerA.addEventListener('message', (event) => viewerAInbox.push(String(event.data)));
    hubB.addEventListener('message', (event) => hubBInbox.push(String(event.data)));
    viewerB.addEventListener('message', (event) => viewerBInbox.push(String(event.data)));
    await waitFor(() => relay.stats().connections === 4, 'two pairs paired');

    hubA.send('a1'); // channel A outbound #1 (to viewerA)
    viewerA.send('a2'); // channel A outbound #2 (to hubA), same hub+viewer channel budget
    hubB.send('b1'); // channel B outbound #1, independent channel quota
    await waitFor(() => viewerAInbox.length === 1 && hubAInbox.length === 1 && viewerBInbox.length === 1, 'first frames forwarded');

    const viewerAClosed = closedCode(viewerA);
    const hubAClosed = closedCode(hubA);
    hubA.send('a3'); // channel A outbound #3 exceeds maxMessages 2
    assert.equal(await viewerAClosed, 4429, 'target viewer is closed with egress_limited');
    assert.equal(await hubAClosed, 4000, 'sender hub is closed by the existing peer drop path');
    await waitFor(() => relay.stats().connections === 2 && relay.stats().channels === 1, 'channel A cleaned, channel B remains');
    assert.deepEqual(viewerAInbox, ['a1'], 'denied frame is not forwarded');
    assert.deepEqual(limited, [['viewer', 'chan-a']]);
    let stats = relay.stats();
    assert.equal(stats.forwardedFrames, 3);
    assert.equal(stats.forwardedBytes, 2 + 2 + 2);
    assert.equal(stats.egressLimitedFrames, 1);
    assert.equal(stats.egressLimitedBytes, 2);

    viewerB.send('b2'); // channel B outbound #2 within its own quota
    await waitFor(() => hubBInbox.length === 1, 'channel B continues with its own quota');
    const viewerBClosed = closedCode(viewerB);
    const hubBClosed = closedCode(hubB);
    hubB.send('b3'); // channel B outbound #3 exceeds maxMessages 2
    assert.equal(await viewerBClosed, 4429);
    assert.equal(await hubBClosed, 4000);
    await waitFor(() => relay.stats().connections === 0 && relay.stats().channels === 0, 'all connections cleaned');
    assert.deepEqual(viewerBInbox, ['b1']);
    assert.deepEqual(hubBInbox, ['b2']);
    assert.deepEqual(limited, [['viewer', 'chan-a'], ['viewer', 'chan-b']]);
    stats = relay.stats();
    assert.equal(stats.forwardedFrames, 4);
    assert.equal(stats.forwardedBytes, 8);
    assert.equal(stats.egressLimitedFrames, 2);
    assert.equal(stats.egressLimitedBytes, 4);
    const response = await fetch(`http://127.0.0.1:${relay.port}/status`);
    const body = await response.json() as { ok: boolean; egressLimitedFrames: number; egressLimitedBytes: number };
    assert.equal(body.ok, true);
    assert.equal(body.egressLimitedFrames, 2);
    assert.equal(body.egressLimitedBytes, 4);
  } finally {
    await relay.close();
  }
});

test('F12-02 relay global egress quota spans channels and both target roles', async () => {
  const limited: Array<[string, string]> = [];
  const relay = await createRelay({
    port: 0,
    globalEgressLimit: { maxMessages: 2, maxBytes: 100, windowMs: 60000 },
    egressLimit: false,
    channelEgressLimit: false,
    rateLimit: false,
    globalRateLimit: false,
    channelRateLimit: false,
    onRateLimited: (role, channel) => limited.push([role, channel]),
  });
  try {
    const hubA = await open(relayEndpoint(relay.url, 'chan-a', 'hub'));
    const viewerA = await open(relayEndpoint(relay.url, 'chan-a', 'viewer'));
    const hubB = await open(relayEndpoint(relay.url, 'chan-b', 'hub'));
    const viewerB = await open(relayEndpoint(relay.url, 'chan-b', 'viewer'));
    const hubBInbox: string[] = [];
    const viewerAInbox: string[] = [];
    const viewerBInbox: string[] = [];
    viewerA.addEventListener('message', (event) => viewerAInbox.push(String(event.data)));
    hubB.addEventListener('message', (event) => hubBInbox.push(String(event.data)));
    viewerB.addEventListener('message', (event) => viewerBInbox.push(String(event.data)));
    await waitFor(() => relay.stats().connections === 4, 'two pairs paired');

    hubA.send('x1'); // global outbound #1 (to viewerA)
    hubB.send('x2'); // global outbound #2 (to viewerB)
    await waitFor(() => viewerAInbox.length === 1 && viewerBInbox.length === 1, 'two global frames forwarded');
    const viewerAClosed = closedCode(viewerA);
    const hubAClosed = closedCode(hubA);
    hubA.send('x3'); // global outbound #3 exceeds maxMessages 2
    assert.equal(await viewerAClosed, 4429);
    assert.equal(await hubAClosed, 4000);
    await waitFor(() => relay.stats().connections === 2 && relay.stats().channels === 1, 'channel A cleaned, channel B remains');
    assert.deepEqual(viewerAInbox, ['x1']);
    assert.deepEqual(limited, [['viewer', 'chan-a']]);
    let stats = relay.stats();
    assert.equal(stats.forwardedFrames, 2);
    assert.equal(stats.forwardedBytes, 4);
    assert.equal(stats.egressLimitedFrames, 1);
    assert.equal(stats.egressLimitedBytes, 2);

    const hubBClosed = closedCode(hubB);
    const viewerBClosed = closedCode(viewerB);
    viewerB.send('y1'); // global outbound #3 towards hubB; the receiving role is now hub
    assert.equal(await hubBClosed, 4429, 'receiving hub is closed with egress_limited');
    assert.equal(await viewerBClosed, 4000);
    await waitFor(() => relay.stats().connections === 0 && relay.stats().channels === 0, 'all connections cleaned');
    assert.deepEqual(hubBInbox, []);
    assert.deepEqual(viewerBInbox, ['x2']);
    assert.deepEqual(limited, [['viewer', 'chan-a'], ['hub', 'chan-b']]);
    stats = relay.stats();
    assert.equal(stats.forwardedFrames, 2);
    assert.equal(stats.forwardedBytes, 4);
    assert.equal(stats.egressLimitedFrames, 2);
    assert.equal(stats.egressLimitedBytes, 4);
  } finally {
    await relay.close();
  }
});

interface RelayMain {
  child: ChildProcess;
  port: number;
  output: () => string;
}

const startRelayMain = async (args: string[], env: Record<string, string>): Promise<RelayMain> => {
  const child = spawn(process.execPath, ['apps/hub/src/relay-main.ts', '--port', '0', ...args], {
    cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, ...env },
  });
  let out = '';
  let err = '';
  child.stdout?.setEncoding('utf8');
  child.stdout?.on('data', (chunk: string) => { out += chunk; });
  child.stderr?.setEncoding('utf8');
  child.stderr?.on('data', (chunk: string) => { err += chunk; });
  let port: number | undefined;
  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline && port === undefined) {
    const match = /Hearth 中继已启动：ws:\/\/127\.0\.0\.1:(\d+)\/relay/.exec(out);
    if (match) port = Number(match[1]);
    else await sleep(50);
  }
  if (port === undefined) {
    child.kill('SIGKILL');
    throw new Error(`中继未启动：${err || out}`);
  }
  const logDeadline = Date.now() + 5000;
  while (Date.now() < logDeadline && !out.includes('中继单帧上限')) await sleep(20);
  return { child, port, output: () => out };
};

test('F12-02 relay-main configures channel/global egress quotas from env and CLI flags', async () => {
  const relay = await startRelayMain([], {
    HEARTH_RELAY_CHANNEL_EGRESS_RATE_LIMIT_MAX: '1',
    HEARTH_RELAY_CHANNEL_EGRESS_RATE_LIMIT_MAX_BYTES: '64',
    HEARTH_RELAY_CHANNEL_EGRESS_RATE_LIMIT_WINDOW_MS: '60000',
    HEARTH_RELAY_GLOBAL_EGRESS_RATE_LIMIT_MAX: '2',
    HEARTH_RELAY_GLOBAL_EGRESS_RATE_LIMIT_MAX_BYTES: '128',
    HEARTH_RELAY_GLOBAL_EGRESS_RATE_LIMIT_WINDOW_MS: '60000',
    HEARTH_RELAY_KEY: '',
  });
  let disabled: RelayMain | undefined;
  try {
    assert.match(relay.output(), /中继通道出站限流：每通道出站 1 帧 \/ 64 字节 \/ 60000 ms/);
    assert.match(relay.output(), /中继全局出站限流：所有连接合计出站 2 帧 \/ 128 字节 \/ 60000 ms/);
    const raw = `ws://127.0.0.1:${relay.port}/relay`;
    const hub = await open(`${raw}?channel=cli-scope&role=hub`);
    const viewer = await open(`${raw}?channel=cli-scope&role=viewer`);
    const inbox: string[] = [];
    viewer.addEventListener('message', (event) => inbox.push(String(event.data)));
    let paired = false;
    for (let attempt = 0; attempt < 100 && !paired; attempt += 1) {
      const status = await fetch(`http://127.0.0.1:${relay.port}/status`);
      paired = ((await status.json()) as { connections?: number }).connections === 2;
      if (!paired) await sleep(20);
    }
    assert.equal(paired, true, 'hub/viewer paired through relay-main');
    const viewerClosed = closedCode(viewer);
    const hubClosed = closedCode(hub);
    hub.send('hi');
    await waitFor(() => inbox.length === 1, 'first frame forwarded');
    hub.send('yo'); // channel egress maxMessages is 1
    assert.equal(await viewerClosed, 4429);
    assert.equal(await hubClosed, 4000);
    await waitFor(() => inbox.length === 1, 'second frame denied');
    const status = await fetch(`http://127.0.0.1:${relay.port}/status`);
    const body = await status.json() as { forwardedFrames: number; egressLimitedFrames: number; egressLimitedBytes: number };
    assert.equal(body.forwardedFrames, 1);
    assert.equal(body.egressLimitedFrames, 1);
    assert.equal(body.egressLimitedBytes, 2);

    disabled = await startRelayMain(['--no-channel-egress-rate-limit', '--no-global-egress-rate-limit'], { HEARTH_RELAY_KEY: '' });
    assert.match(disabled.output(), /中继通道出站限流：已关闭/);
    assert.match(disabled.output(), /中继全局出站限流：已关闭/);
  } finally {
    relay.child.kill('SIGKILL');
    disabled?.child.kill('SIGKILL');
    await sleep(150);
  }
});

// F12-02 / NFR-S1 relay egress quota (WU-121): per-receiving-connection outbound frame/byte quotas,
// egressLimited counters and fail-closed 4429 close of the receiving target (peer gets 4000).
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

test('F12-02 relay egress quota limits frames sent to each receiving connection independently', async () => {
  const limited: Array<[string, string]> = [];
  const forwarded: string[] = [];
  const relay = await createRelay({
    port: 0,
    egressLimit: { maxMessages: 2, maxBytes: 100, windowMs: 60000 },
    onRateLimited: (role, channel) => limited.push([role, channel]),
    onForward: (_from, data) => forwarded.push(data),
  });
  try {
    const hub = await open(relayEndpoint(relay.url, 'egress-1', 'hub'));
    const viewer = await open(relayEndpoint(relay.url, 'egress-1', 'viewer'));
    const hubInbox: string[] = [];
    const viewerInbox: string[] = [];
    hub.addEventListener('message', (event) => hubInbox.push(String(event.data)));
    viewer.addEventListener('message', (event) => viewerInbox.push(String(event.data)));
    await waitFor(() => relay.stats().connections === 2, 'hub/viewer paired');
    // Both directions have separate quotas: hub's egress counts frames sent to hub, viewer's to viewer.
    hub.send('one');
    hub.send('two');
    await waitFor(() => viewerInbox.length === 2, 'two frames forwarded to viewer');
    viewer.send('back');
    await waitFor(() => hubInbox.includes('back'), 'viewer frame forwarded to hub');
    const viewerClosed = closedCode(viewer);
    const hubClosed = closedCode(hub);
    hub.send('three');
    assert.equal(await viewerClosed, 4429, 'receiving viewer is closed with egress_limited');
    assert.equal(await hubClosed, 4000, 'sending hub is closed by the existing peer drop path');
    await waitFor(() => relay.stats().connections === 0 && relay.stats().channels === 0, 'connections cleaned');
    assert.deepEqual(viewerInbox, ['one', 'two'], 'denied third frame is not forwarded');
    assert.deepEqual(forwarded, ['one', 'two', 'back'], 'onForward is not called for denied egress');
    assert.deepEqual(limited, [['viewer', 'egress-1']], 'onRateLimited names the receiving role');
    const stats = relay.stats();
    assert.equal(stats.forwardedFrames, 3);
    assert.equal(stats.forwardedBytes, 3 + 3 + 4);
    assert.equal(stats.egressLimitedFrames, 1);
    assert.equal(stats.egressLimitedBytes, 5);
    assert.equal(stats.rateLimitedFrames, 0);
    const response = await fetch(`http://127.0.0.1:${relay.port}/status`);
    const body = await response.json() as Record<string, unknown>;
    assert.equal(body.ok, true);
    assert.equal(body.egressLimitedFrames, 1);
    assert.equal(body.egressLimitedBytes, 5);
    assert.deepEqual({ ...body, ok: undefined }, { ...relay.stats(), ok: undefined });

    // A fresh pair on the same channel gets fresh per-connection quotas.
    const hub2 = await open(relayEndpoint(relay.url, 'egress-1', 'hub'));
    const viewer2 = await open(relayEndpoint(relay.url, 'egress-1', 'viewer'));
    const inbox2: string[] = [];
    viewer2.addEventListener('message', (event) => inbox2.push(String(event.data)));
    await waitFor(() => relay.stats().connections === 2, 'fresh pair connected');
    hub2.send('a');
    hub2.send('b');
    await waitFor(() => inbox2.length === 2, 'fresh pair forwards both frames');
    const hubClosed2 = closedCode(hub2);
    const viewerClosed2 = closedCode(viewer2);
    hub2.send('c');
    assert.equal(await viewerClosed2, 4429);
    assert.equal(await hubClosed2, 4000);
    await waitFor(() => relay.stats().connections === 0, 'fresh pair cleaned');
    assert.deepEqual(inbox2, ['a', 'b']);
    assert.equal(relay.stats().egressLimitedFrames, 2);
  } finally {
    await relay.close();
  }
});

test('F12-02 relay egress quota enforces its byte limit and can be disabled', async () => {
  const relay = await createRelay({
    port: 0, egressLimit: { maxMessages: 100, maxBytes: 8, windowMs: 60000 },
    rateLimit: false, globalRateLimit: false, channelRateLimit: false,
  });
  try {
    const hub = await open(relayEndpoint(relay.url, 'egress-bytes', 'hub'));
    const viewer = await open(relayEndpoint(relay.url, 'egress-bytes', 'viewer'));
    const inbox: string[] = [];
    viewer.addEventListener('message', (event) => inbox.push(String(event.data)));
    await waitFor(() => relay.stats().connections === 2, 'paired');
    hub.send('1234');
    hub.send('5678');
    await waitFor(() => inbox.length === 2, 'two frames within 8 bytes');
    const viewerClosed = closedCode(viewer);
    const hubClosed = closedCode(hub);
    hub.send('9');
    assert.equal(await viewerClosed, 4429);
    assert.equal(await hubClosed, 4000);
    await waitFor(() => relay.stats().connections === 0, 'cleaned');
    assert.deepEqual(inbox, ['1234', '5678']);
    const stats = relay.stats();
    assert.equal(stats.forwardedFrames, 2);
    assert.equal(stats.forwardedBytes, 8);
    assert.equal(stats.egressLimitedFrames, 1);
    assert.equal(stats.egressLimitedBytes, 1);
  } finally {
    await relay.close();
  }

  const openRelay = await createRelay({ port: 0, egressLimit: false, rateLimit: false, globalRateLimit: false });
  try {
    const hub = await open(relayEndpoint(openRelay.url, 'egress-off', 'hub'));
    const viewer = await open(relayEndpoint(openRelay.url, 'egress-off', 'viewer'));
    const inbox: string[] = [];
    viewer.addEventListener('message', (event) => inbox.push(String(event.data)));
    await waitFor(() => openRelay.stats().connections === 2, 'paired (disabled)');
    for (const text of ['a', 'b', 'c', 'd']) hub.send(text);
    await waitFor(() => inbox.length === 4, 'all frames forwarded with egress disabled');
    assert.deepEqual(inbox, ['a', 'b', 'c', 'd']);
    assert.equal(openRelay.stats().egressLimitedFrames, 0);
    assert.equal(openRelay.stats().connections, 2);
    const hubClosed = closedCode(hub);
    const viewerClosed = closedCode(viewer);
    hub.close();
    viewer.close();
    await Promise.all([hubClosed, viewerClosed]);
  } finally {
    await openRelay.close();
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

test('F12-02 relay-main configures egress quota from env and CLI flags and reports it in /status', async () => {
  const relay = await startRelayMain([], {
    HEARTH_RELAY_EGRESS_RATE_LIMIT_MAX: '1',
    HEARTH_RELAY_EGRESS_RATE_LIMIT_MAX_BYTES: '4',
    HEARTH_RELAY_EGRESS_RATE_LIMIT_WINDOW_MS: '60000',
    HEARTH_RELAY_NO_EGRESS_RATE_LIMIT: '',
    HEARTH_RELAY_KEY: '',
  });
  let disabled: RelayMain | undefined;
  try {
    assert.match(relay.output(), /中继出站限流：每接收连接出站 1 帧 \/ 4 字节 \/ 60000 ms（超出以 4429 关闭接收连接）/);
    const raw = `ws://127.0.0.1:${relay.port}/relay`;
    const hub = await open(`${raw}?channel=cli-egress&role=hub`);
    const viewer = await open(`${raw}?channel=cli-egress&role=viewer`);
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
    hub.send('yo');
    assert.equal(await viewerClosed, 4429);
    assert.equal(await hubClosed, 4000);
    await waitFor(() => inbox.length === 1, 'second frame denied');
    const status = await fetch(`http://127.0.0.1:${relay.port}/status`);
    const body = await status.json() as { ok: boolean; forwardedFrames: number; forwardedBytes: number; egressLimitedFrames: number; egressLimitedBytes: number };
    assert.equal(body.ok, true);
    assert.equal(body.forwardedFrames, 1);
    assert.equal(body.forwardedBytes, 2);
    assert.equal(body.egressLimitedFrames, 1);
    assert.equal(body.egressLimitedBytes, 2);

    disabled = await startRelayMain(['--no-egress-rate-limit'], { HEARTH_RELAY_KEY: '' });
    assert.match(disabled.output(), /中继出站限流：已关闭/);
  } finally {
    relay.child.kill('SIGKILL');
    disabled?.child.kill('SIGKILL');
    await sleep(150);
  }
});

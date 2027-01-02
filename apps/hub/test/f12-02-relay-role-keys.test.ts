// F12-02 / NFR-S1 relay role-scoped keys and counters (WU-117): hub/viewer authenticate with separate keys
// (falling back to the shared key), rejected upgrades/forwarded frames are counted and GET /status leaks nothing.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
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

const refusedStatus = (url: string): Promise<string> => new Promise((resolve) => {
  let done = false;
  const finish = (value: string): void => {
    if (done) return;
    done = true;
    resolve(value);
  };
  const ws = new WebSocket(url);
  ws.on('unexpected-response', (_req, res) => {
    res.resume();
    finish(`status:${res.statusCode ?? 0}`);
    ws.terminate();
  });
  ws.on('open', () => {
    finish('open');
    ws.close();
  });
  ws.on('error', (error) => finish(`error:${error.message}`));
});

test('F12-02 relay role keys authenticate hub and viewer separately with shared-key fallback', async () => {
  const relay = await createRelay({
    port: 0, hubKey: 'hub-key-1', viewerKey: 'viewer-key-1', rateLimit: false, globalRateLimit: false,
  });
  try {
    assert.equal(await refusedStatus(relayEndpoint(relay.url, 'home-1', 'hub')), 'status:401');
    assert.equal(await refusedStatus(relayEndpoint(relay.url, 'home-1', 'hub', 'viewer-key-1')), 'status:401');
    assert.equal(await refusedStatus(relayEndpoint(relay.url, 'home-1', 'viewer', 'hub-key-1')), 'status:401');
    assert.equal(await refusedStatus(relayEndpoint(relay.url, 'home-1', 'viewer')), 'status:401');
    assert.equal(relay.stats().rejectedAuth, 4);
    assert.equal(relay.stats().connections, 0);

    const hub = await open(relayEndpoint(relay.url, 'home-1', 'hub', 'hub-key-1'));
    const hubInbox: string[] = [];
    hub.addEventListener('message', (event) => hubInbox.push(String(event.data)));
    const viewer = await open(relayEndpoint(relay.url, 'home-1', 'viewer', 'viewer-key-1'));
    const viewerInbox: string[] = [];
    viewer.addEventListener('message', (event) => viewerInbox.push(String(event.data)));
    await waitFor(() => relay.stats().connections === 2, 'hub/viewer paired');
    hub.send('from-hub');
    viewer.send('from-viewer');
    await waitFor(() => viewerInbox.includes('from-hub') && hubInbox.includes('from-viewer'), 'frames forwarded both ways');
    const stats = relay.stats();
    assert.equal(stats.channels, 1);
    assert.equal(stats.hubConnections, 1);
    assert.equal(stats.viewerConnections, 1);
    assert.equal(stats.forwardedFrames, 2);
    assert.equal(stats.forwardedBytes, Buffer.byteLength('from-hub') + Buffer.byteLength('from-viewer'));
    assert.equal(stats.rateLimitedFrames, 0);
    assert.equal(stats.rejectedProtocol, 0);
    assert.equal(stats.rejectedLimit, 0);
    const hubClosed = closedCode(hub);
    const viewerClosed = closedCode(viewer);
    hub.close();
    viewer.close();
    await Promise.all([hubClosed, viewerClosed]);
    await waitFor(() => relay.stats().connections === 0 && relay.stats().channels === 0, 'connections cleaned');
  } finally {
    await relay.close();
  }

  // A role-specific key overrides the shared key for that role only.
  const mixed = await createRelay({ port: 0, key: 'shared-key', viewerKey: 'viewer-key-2', rateLimit: false, globalRateLimit: false });
  try {
    assert.equal(await refusedStatus(relayEndpoint(mixed.url, 'mix-1', 'hub', 'viewer-key-2')), 'status:401');
    assert.equal(await refusedStatus(relayEndpoint(mixed.url, 'mix-1', 'viewer', 'shared-key')), 'status:401');
    const hub = await open(relayEndpoint(mixed.url, 'mix-1', 'hub', 'shared-key'));
    const viewer = await open(relayEndpoint(mixed.url, 'mix-1', 'viewer', 'viewer-key-2'));
    await waitFor(() => mixed.stats().connections === 2, 'mixed keys paired');
    assert.equal(mixed.stats().rejectedAuth, 2);
    const hubClosed = closedCode(hub);
    const viewerClosed = closedCode(viewer);
    hub.close();
    viewer.close();
    await Promise.all([hubClosed, viewerClosed]);
    await waitFor(() => mixed.stats().connections === 0, 'mixed cleaned');
  } finally {
    await mixed.close();
  }

  // Shared-key-only relays still require the same key for both roles; empty keys count as absent.
  const sharedOnly = await createRelay({ port: 0, key: 'only-shared', rateLimit: false, globalRateLimit: false });
  try {
    assert.equal(await refusedStatus(relayEndpoint(sharedOnly.url, 's-1', 'hub')), 'status:401');
    assert.equal(await refusedStatus(relayEndpoint(sharedOnly.url, 's-1', 'hub', 'wrong')), 'status:401');
    const hub = await open(relayEndpoint(sharedOnly.url, 's-1', 'hub', 'only-shared'));
    const viewer = await open(relayEndpoint(sharedOnly.url, 's-1', 'viewer', 'only-shared'));
    await waitFor(() => sharedOnly.stats().connections === 2, 'shared-only paired');
    assert.equal(sharedOnly.stats().rejectedAuth, 2);
    const hubClosed = closedCode(hub);
    const viewerClosed = closedCode(viewer);
    hub.close();
    viewer.close();
    await Promise.all([hubClosed, viewerClosed]);
  } finally {
    await sharedOnly.close();
  }
  const emptyKeys = await createRelay({ port: 0, key: '', hubKey: '', viewerKey: '', rateLimit: false, globalRateLimit: false });
  try {
    const hub = await open(relayEndpoint(emptyKeys.url, 'e-1', 'hub'));
    await waitFor(() => emptyKeys.stats().hubConnections === 1, 'empty keys mean open');
    const hubClosed = closedCode(hub);
    hub.close();
    await hubClosed;
  } finally {
    await emptyKeys.close();
  }
});

test('F12-02 relay counters track protocol/auth/limit rejections and rate-limited frames; /status leaks no keys', async () => {
  const relay = await createRelay({
    port: 0, hubKey: 'hub-secret-status', viewerKey: 'viewer-secret-status',
    maxConnections: 2, rateLimit: { maxMessages: 2, windowMs: 60_000 }, channelRateLimit: false, globalRateLimit: false,
  });
  try {
    assert.equal(await refusedStatus(relayEndpoint(relay.url, 'p-1', 'hub', 'bad')), 'status:401');
    assert.equal(await refusedStatus(relay.url.replace(/\/relay$/, '/other')), 'status:404');
    assert.equal(await refusedStatus(relay.url.replace(/\/relay$/, '/')), 'status:404');
    assert.equal(await refusedStatus(`${relay.url}?channel=${encodeURIComponent('bad name')}&role=hub&key=hub-secret-status`), 'status:400');
    assert.equal(await refusedStatus(`${relay.url}?channel=ok-1&role=robot&key=hub-secret-status`), 'status:400');
    assert.equal(relay.stats().rejectedAuth, 1);
    assert.equal(relay.stats().rejectedProtocol, 4);

    const hub = await open(relayEndpoint(relay.url, 'p-1', 'hub', 'hub-secret-status'));
    const viewer = await open(relayEndpoint(relay.url, 'p-1', 'viewer', 'viewer-secret-status'));
    assert.equal(await refusedStatus(relayEndpoint(relay.url, 'p-2', 'hub', 'hub-secret-status')), 'status:503');
    assert.equal(relay.stats().rejectedLimit, 1);
    await waitFor(() => relay.stats().connections === 2, 'paired');
    const viewerInbox: string[] = [];
    viewer.addEventListener('message', (event) => viewerInbox.push(String(event.data)));
    const viewerClosed = closedCode(viewer);
    hub.send('one');
    hub.send('two');
    await waitFor(() => viewerInbox.length === 2, 'two frames forwarded');
    const hubClosed = closedCode(hub);
    hub.send('three');
    assert.equal(await hubClosed, 4429);
    assert.equal(await viewerClosed, 4000);
    await waitFor(() => relay.stats().rateLimitedFrames === 1, 'rate-limited frame counted');

    const response = await fetch(`http://127.0.0.1:${relay.port}/status`);
    assert.equal(response.status, 200);
    assert.match(response.headers.get('content-type') ?? '', /^application\/json; charset=utf-8/);
    const statusText = await response.text();
    const body = JSON.parse(statusText) as Record<string, unknown>;
    assert.equal(body.ok, true);
    assert.equal(body.connections, 0);
    assert.equal(body.channels, 0);
    assert.equal(body.forwardedFrames, 2);
    assert.equal(body.forwardedBytes, Buffer.byteLength('one') + Buffer.byteLength('two'));
    assert.equal(body.rateLimitedFrames, 1);
    assert.equal(body.rejectedAuth, 1);
    assert.equal(body.rejectedProtocol, 4);
    assert.equal(body.rejectedLimit, 1);
    assert.deepEqual({ ...body, ok: undefined }, { ...relay.stats(), ok: undefined });
    assert.equal(
      /hub-secret-status|viewer-secret-status|p-1|p-2/.test(statusText),
      false,
      'status must not expose keys or channel names',
    );
    const notFound = await fetch(`http://127.0.0.1:${relay.port}/nope`);
    assert.equal(notFound.status, 404);
    assert.match(await notFound.text(), /Hearth 中继/);
  } finally {
    await relay.close();
  }
});

test('F12-02 relay-main enables role keys from env without printing them and serves /status', async () => {
  const child = spawn(process.execPath, ['apps/hub/src/relay-main.ts', '--port', '0', '--rate-limit-max', '100'], {
    cwd: ROOT,
    stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, HEARTH_RELAY_HUB_KEY: 'env-hub-secret', HEARTH_RELAY_VIEWER_KEY: 'env-viewer-secret', HEARTH_RELAY_KEY: '' },
  });
  let out = '';
  let err = '';
  child.stdout?.setEncoding('utf8');
  child.stdout?.on('data', (chunk: string) => { out += chunk; });
  child.stderr?.setEncoding('utf8');
  child.stderr?.on('data', (chunk: string) => { err += chunk; });
  try {
    let port: number | undefined;
    const deadline = Date.now() + 15_000;
    const ready = (): boolean => port !== undefined
      && out.includes('已启用角色专用中继键') && out.includes('中继角色键：hub 已启用；viewer 已启用（不打印密钥）')
      && out.includes('中继状态：');
    while (Date.now() < deadline && !ready()) {
      const match = /Hearth 中继已启动：ws:\/\/127\.0\.0\.1:(\d+)\/relay/.exec(out);
      if (match) port = Number(match[1]);
      if (!ready()) await sleep(50);
    }
    assert.ok(port !== undefined, `中继未启动：${err || out}`);
    assert.equal(ready(), true, `中继启动日志不完整：${out}`);
    assert.match(out, /已启用角色专用中继键/);
    assert.match(out, /中继角色键：hub 已启用；viewer 已启用（不打印密钥）/);
    assert.match(out, /中继状态：http:\/\/127\.0\.0\.1:\d+\/status/);
    assert.equal(out.includes('env-hub-secret') || out.includes('env-viewer-secret') || err.includes('env-hub-secret') || err.includes('env-viewer-secret'), false);
    const raw = `ws://127.0.0.1:${port}/relay`;
    assert.equal(await refusedStatus(`${raw}?channel=cli-1&role=hub&key=wrong`), 'status:401');
    assert.equal(await refusedStatus(`${raw}?channel=cli-1&role=viewer&key=env-hub-secret`), 'status:401');
    const hub = await open(`${raw}?channel=cli-1&role=hub&key=env-hub-secret`);
    const viewer = await open(`${raw}?channel=cli-1&role=viewer&key=env-viewer-secret`);
    const inbox: string[] = [];
    viewer.addEventListener('message', (event) => inbox.push(String(event.data)));
    hub.send('ping-cli');
    await waitFor(() => inbox.includes('ping-cli'), 'forward via CLI relay');
    const status = await fetch(`http://127.0.0.1:${port}/status`);
    const body = await status.json() as { ok: boolean; rejectedAuth: number; connections: number; forwardedFrames: number };
    assert.equal(body.ok, true);
    assert.equal(body.rejectedAuth, 2);
    assert.equal(body.connections, 2);
    assert.equal(body.forwardedFrames, 1);
    const hubClosed = closedCode(hub);
    const viewerClosed = closedCode(viewer);
    hub.close();
    viewer.close();
    await Promise.all([hubClosed, viewerClosed]);
  } finally {
    child.kill('SIGKILL');
    await sleep(150);
  }
});

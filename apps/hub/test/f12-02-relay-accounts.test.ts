// F12-02 / NFR-S1 relay per-account token identities and per-account / per-role quotas (WU-141):
// account tokens use the existing ?key= slot, bind connections to an opaque account id, and are bounded
// by fixed-window inbound/egress quotas shared across an account's or role's connections.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { join } from 'node:path';
import test from 'node:test';
import { WebSocket } from 'ws';
import { createRelay, relayEndpoint } from '../src/relay.ts';
import { normalizeRelayAccounts, parseRelayAccountSpecs } from '../src/relayAccounts.ts';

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

const inboxOf = (ws: WebSocket): string[] => {
  const inbox: string[] = [];
  ws.addEventListener('message', (event) => inbox.push(String(event.data)));
  return inbox;
};

test('F12-02 relay account specs validate ids, roles, tokens and reject duplicates', () => {
  assert.deepEqual(normalizeRelayAccounts(undefined), []);
  assert.deepEqual(parseRelayAccountSpecs(['home-a:hub:tok-a', 'view-b:viewer:tok:with:colons']), [
    { id: 'home-a', role: 'hub', token: 'tok-a' },
    { id: 'view-b', role: 'viewer', token: 'tok:with:colons' },
  ]);
  assert.throws(() => parseRelayAccountSpecs(['missing-colon']), /中继账号配置无效：格式须为 账号:角色:令牌/);
  assert.throws(() => parseRelayAccountSpecs(['bad id:hub:tok']), /中继账号配置无效：账号 ID/);
  assert.throws(() => parseRelayAccountSpecs(['ok:robot:tok']), /中继账号配置无效：角色须为 hub 或 viewer/);
  assert.throws(() => parseRelayAccountSpecs(['ok:hub:']), /中继账号配置无效：令牌不能为空/);
  assert.throws(() => parseRelayAccountSpecs(['dup:hub:a', 'dup:viewer:b']), /账号 ID 重复：dup/);
  assert.throws(() => parseRelayAccountSpecs(['a:hub:same', 'b:viewer:same']), /令牌与其他账号重复/);
});

test('F12-02 relay account tokens authenticate per role and per-account inbound quotas are shared and isolated', async () => {
  const limited: Array<[string, string]> = [];
  const relay = await createRelay({
    port: 0,
    accounts: [
      { id: 'hub-a', role: 'hub', token: 'hub-token-a' },
      { id: 'view-a', role: 'viewer', token: 'view-token-a' },
      { id: 'view-b', role: 'viewer', token: 'view-token-b' },
    ],
    accountRateLimit: { maxMessages: 2, maxBytes: 1000, windowMs: 60_000 },
    onRateLimited: (role, channel) => limited.push([role, channel]),
  });
  try {
    // Roles with accounts require a token matching that role; missing/wrong/cross-role tokens are 401.
    assert.equal(await refusedStatus(relayEndpoint(relay.url, 'acct-1', 'hub')), 'status:401');
    assert.equal(await refusedStatus(relayEndpoint(relay.url, 'acct-1', 'hub', 'view-token-a')), 'status:401');
    assert.equal(await refusedStatus(relayEndpoint(relay.url, 'acct-1', 'viewer', 'hub-token-a')), 'status:401');
    assert.equal(await refusedStatus(relayEndpoint(relay.url, 'acct-1', 'viewer', 'wrong-token')), 'status:401');
    assert.equal(relay.stats().rejectedAuth, 4);
    assert.equal(relay.stats().connections, 0);
    assert.equal(relay.stats().accountConnections, 0);

    const hubA = await open(relayEndpoint(relay.url, 'acct-1', 'hub', 'hub-token-a'));
    const viewerA = await open(relayEndpoint(relay.url, 'acct-1', 'viewer', 'view-token-a'));
    const hubInbox = inboxOf(hubA);
    const viewerInbox = inboxOf(viewerA);
    await waitFor(() => relay.stats().connections === 2, 'account hub/viewer paired');
    assert.equal(relay.stats().accountConnections, 2);
    hubA.send('h1');
    hubA.send('h2');
    await waitFor(() => viewerInbox.length === 2, 'two frames to viewer');
    viewerA.send('v1');
    viewerA.send('v2');
    await waitFor(() => hubInbox.length === 2, 'two frames to hub');
    assert.deepEqual(viewerInbox, ['h1', 'h2']);
    assert.deepEqual(hubInbox, ['v1', 'v2']);
    assert.equal(relay.stats().forwardedFrames, 4);

    // view-a already used its 2-frame account quota; a third frame closes only that connection and its peer.
    const viewerAClosed = closedCode(viewerA);
    const hubAClosed = closedCode(hubA);
    viewerA.send('v3');
    assert.equal(await viewerAClosed, 4429);
    assert.equal(await hubAClosed, 4000);
    await waitFor(() => relay.stats().connections === 0 && relay.stats().channels === 0, 'first pair cleaned');
    assert.deepEqual(limited, [['viewer', 'acct-1']]);
    assert.equal(relay.stats().accountLimitedFrames, 1);
    assert.equal(relay.stats().accountLimitedBytes, Buffer.byteLength('v3'));
    assert.equal(relay.stats().rateLimitedFrames, 1);
    assert.equal(relay.stats().forwardedFrames, 4);
    assert.deepEqual(hubInbox, ['v1', 'v2']);

    // view-b has its own quota, shared across two connections/channels: one frame on each is allowed,
    // then a third frame on either connection is rejected for the whole account.
    const hubA2 = await open(relayEndpoint(relay.url, 'acct-2', 'hub', 'hub-token-a'));
    const viewerB = await open(relayEndpoint(relay.url, 'acct-2', 'viewer', 'view-token-b'));
    const hubA3 = await open(relayEndpoint(relay.url, 'acct-3', 'hub', 'hub-token-a'));
    const viewerB2 = await open(relayEndpoint(relay.url, 'acct-3', 'viewer', 'view-token-b'));
    const hubA2Inbox = inboxOf(hubA2);
    const hubA3Inbox = inboxOf(hubA3);
    await waitFor(() => relay.stats().connections === 4, 'second account four connections');
    assert.equal(relay.stats().accountConnections, 4);
    viewerB.send('b1');
    viewerB2.send('b2');
    await waitFor(() => hubA2Inbox.length === 1 && hubA3Inbox.length === 1, 'one frame per view-b connection');
    assert.deepEqual(hubA2Inbox, ['b1']);
    assert.deepEqual(hubA3Inbox, ['b2']);

    const viewerBClosed = closedCode(viewerB);
    const hubA2Closed = closedCode(hubA2);
    viewerB.send('b3');
    assert.equal(await viewerBClosed, 4429);
    assert.equal(await hubA2Closed, 4000);
    await waitFor(() => relay.stats().connections === 2, 'other view-b connection remains open');
    assert.equal(relay.stats().accountConnections, 2);
    assert.equal(relay.stats().viewerConnections, 1);
    assert.equal(relay.stats().hubConnections, 1);
    assert.deepEqual(limited, [['viewer', 'acct-1'], ['viewer', 'acct-2']]);
    assert.equal(relay.stats().accountLimitedFrames, 2);
    assert.equal(relay.stats().accountLimitedBytes, Buffer.byteLength('v3') + Buffer.byteLength('b3'));
    assert.equal(relay.stats().rateLimitedFrames, 2);

    const viewerB2Closed = closedCode(viewerB2);
    const hubA3Closed = closedCode(hubA3);
    viewerB2.close();
    hubA3.close();
    await Promise.all([viewerB2Closed, hubA3Closed]);
    await waitFor(() => relay.stats().connections === 0 && relay.stats().channels === 0, 'all connections cleaned');

    const response = await fetch(`http://127.0.0.1:${relay.port}/status`);
    assert.equal(response.status, 200);
    const text = await response.text();
    const body = JSON.parse(text) as Record<string, unknown>;
    assert.equal(body.ok, true);
    assert.deepEqual({ ...body, ok: undefined }, { ...relay.stats(), ok: undefined });
    assert.equal(body.accountConnections, 0);
    assert.equal(body.accountLimitedFrames, 2);
    assert.equal(
      /hub-token-a|view-token-a|view-token-b|hub-a|view-a|view-b|acct-1|acct-2|acct-3/.test(text),
      false,
      'status must not expose tokens, account ids or channel names',
    );
  } finally {
    await relay.close();
  }
});

test('F12-02 relay role keys still work alongside accounts and tokens are rejected for the wrong role', async () => {
  const relay = await createRelay({
    port: 0,
    key: 'shared-key',
    accounts: [{ id: 'hub-only', role: 'hub', token: 'hub-account-token' }],
  });
  try {
    assert.equal(await refusedStatus(relayEndpoint(relay.url, 'rk-1', 'hub', 'wrong')), 'status:401');
    assert.equal(await refusedStatus(relayEndpoint(relay.url, 'rk-1', 'viewer', 'hub-account-token')), 'status:401');
    assert.equal(relay.stats().rejectedAuth, 2);

    // Unattributed role-key connection (shared key fallback for hub) pairs with a viewer shared key.
    const sharedHub = await open(relayEndpoint(relay.url, 'rk-1', 'hub', 'shared-key'));
    const sharedViewer = await open(relayEndpoint(relay.url, 'rk-1', 'viewer', 'shared-key'));
    await waitFor(() => relay.stats().connections === 2, 'unattributed pair connected');
    assert.equal(relay.stats().accountConnections, 0);

    // Account-token hub pairs with a viewer on the shared key; only the token-bound socket is attributed.
    const tokenHub = await open(relayEndpoint(relay.url, 'rk-2', 'hub', 'hub-account-token'));
    const tokenViewer = await open(relayEndpoint(relay.url, 'rk-2', 'viewer', 'shared-key'));
    await waitFor(() => relay.stats().connections === 4, 'both channels paired');
    assert.equal(relay.stats().accountConnections, 1);

    const sharedInbox = inboxOf(sharedViewer);
    const tokenInbox = inboxOf(tokenViewer);
    sharedHub.send('shared-frame');
    tokenHub.send('token-frame');
    await waitFor(() => sharedInbox.includes('shared-frame') && tokenInbox.includes('token-frame'), 'frames forwarded');
    assert.equal(relay.stats().forwardedFrames, 2);

    const sockets = [sharedHub, sharedViewer, tokenHub, tokenViewer];
    const closed = sockets.map((socket) => closedCode(socket));
    for (const socket of sockets) socket.close();
    await Promise.all(closed);
    await waitFor(() => relay.stats().connections === 0 && relay.stats().channels === 0, 'connections cleaned');
    assert.equal(relay.stats().accountConnections, 0);
  } finally {
    await relay.close();
  }
});

test('F12-02 relay role quotas bound inbound and egress frames per hub/viewer role across channels', async () => {
  const limited: Array<[string, string]> = [];
  const relay = await createRelay({
    port: 0,
    roleRateLimit: { maxMessages: 2, maxBytes: 1000, windowMs: 60_000 },
    roleEgressLimit: false,
    channelRateLimit: false, globalRateLimit: false, rateLimit: false,
    egressLimit: false, channelEgressLimit: false, globalEgressLimit: false,
    onRateLimited: (role, channel) => limited.push([role, channel]),
  });
  try {
    const hubA = await open(relayEndpoint(relay.url, 'role-a', 'hub'));
    const viewerA = await open(relayEndpoint(relay.url, 'role-a', 'viewer'));
    const hubB = await open(relayEndpoint(relay.url, 'role-b', 'hub'));
    const viewerB = await open(relayEndpoint(relay.url, 'role-b', 'viewer'));
    const hubAInbox = inboxOf(hubA);
    const viewerAInbox = inboxOf(viewerA);
    const viewerBInbox = inboxOf(viewerB);
    await waitFor(() => relay.stats().connections === 4, 'role channels paired');

    hubA.send('a1');
    hubB.send('b1');
    viewerA.send('v1');
    await waitFor(
      () => viewerAInbox.includes('a1') && viewerBInbox.includes('b1') && hubAInbox.includes('v1'),
      'role frames forwarded',
    );
    // Hub role already used 2 inbound frames (a1 + b1); the next hub frame closes hubB and its viewer.
    const hubBClosed = closedCode(hubB);
    const viewerBClosed = closedCode(viewerB);
    hubB.send('b2');
    assert.equal(await hubBClosed, 4429);
    assert.equal(await viewerBClosed, 4000);
    await waitFor(() => relay.stats().connections === 2, 'hubB pair cleaned');
    assert.deepEqual(limited, [['hub', 'role-b']]);
    assert.equal(relay.stats().roleLimitedFrames, 1);
    assert.equal(relay.stats().roleLimitedBytes, Buffer.byteLength('b2'));
    assert.equal(relay.stats().rateLimitedFrames, 1);
    assert.equal(relay.stats().accountLimitedFrames, 0);

    // Viewer role has its own quota: v2 passes (second viewer frame), v3 closes viewerA and peer hubA.
    viewerA.send('v2');
    await waitFor(() => hubAInbox.includes('v2'), 'second viewer frame forwarded');
    const viewerAClosed = closedCode(viewerA);
    const hubAClosed = closedCode(hubA);
    viewerA.send('v3');
    assert.equal(await viewerAClosed, 4429);
    assert.equal(await hubAClosed, 4000);
    await waitFor(() => relay.stats().connections === 0 && relay.stats().channels === 0, 'role connections cleaned');
    assert.deepEqual(limited, [['hub', 'role-b'], ['viewer', 'role-a']]);
    assert.equal(relay.stats().roleLimitedFrames, 2);
    assert.equal(relay.stats().roleLimitedBytes, Buffer.byteLength('b2') + Buffer.byteLength('v3'));
    assert.equal(relay.stats().rateLimitedFrames, 2);
    assert.equal(relay.stats().forwardedFrames, 4);
  } finally {
    await relay.close();
  }

  const egressLimited: Array<[string, string]> = [];
  const egressRelay = await createRelay({
    port: 0,
    roleEgressLimit: { maxMessages: 2, maxBytes: 1000, windowMs: 60_000 },
    roleRateLimit: false,
    channelRateLimit: false, globalRateLimit: false, rateLimit: false,
    egressLimit: false, channelEgressLimit: false, globalEgressLimit: false,
    onRateLimited: (role, channel) => egressLimited.push([role, channel]),
  });
  try {
    const hub = await open(relayEndpoint(egressRelay.url, 'reg-1', 'hub'));
    const viewer = await open(relayEndpoint(egressRelay.url, 'reg-1', 'viewer'));
    const hubInbox = inboxOf(hub);
    const viewerInbox = inboxOf(viewer);
    await waitFor(() => egressRelay.stats().connections === 2, 'egress role pair');
    // Each target role gets its own 2-frame egress quota: viewer role (hub→viewer), hub role (viewer→hub).
    hub.send('x1');
    hub.send('x2');
    await waitFor(() => viewerInbox.length === 2, 'two frames to viewer');
    viewer.send('y1');
    viewer.send('y2');
    await waitFor(() => hubInbox.length === 2, 'two frames to hub');
    assert.deepEqual(viewerInbox, ['x1', 'x2']);
    assert.deepEqual(hubInbox, ['y1', 'y2']);

    const viewerClosed = closedCode(viewer);
    const hubClosed = closedCode(hub);
    hub.send('x3');
    assert.equal(await viewerClosed, 4429);
    assert.equal(await hubClosed, 4000);
    await waitFor(() => egressRelay.stats().connections === 0 && egressRelay.stats().channels === 0, 'egress pair cleaned');
    assert.deepEqual(viewerInbox, ['x1', 'x2']);
    assert.deepEqual(egressLimited, [['viewer', 'reg-1']]);
    assert.equal(egressRelay.stats().roleEgressLimitedFrames, 1);
    assert.equal(egressRelay.stats().roleEgressLimitedBytes, Buffer.byteLength('x3'));
    assert.equal(egressRelay.stats().egressLimitedFrames, 1);
    assert.equal(egressRelay.stats().egressLimitedBytes, Buffer.byteLength('x3'));
    assert.equal(egressRelay.stats().accountEgressLimitedFrames, 0);
    assert.equal(egressRelay.stats().forwardedFrames, 4);

    // Hub role egress quota is already exhausted by y1+y2 across the previous channel: a new channel's
    // viewer frame to its hub is denied at egress and closes the receiving hub with 4429.
    const hubD = await open(relayEndpoint(egressRelay.url, 'reg-2', 'hub'));
    const viewerD = await open(relayEndpoint(egressRelay.url, 'reg-2', 'viewer'));
    await waitFor(() => egressRelay.stats().connections === 2, 'second egress pair');
    const hubDClosed = closedCode(hubD);
    const viewerDClosed = closedCode(viewerD);
    viewerD.send('z1');
    assert.equal(await hubDClosed, 4429);
    assert.equal(await viewerDClosed, 4000);
    await waitFor(() => egressRelay.stats().connections === 0 && egressRelay.stats().channels === 0, 'second pair cleaned');
    assert.deepEqual(egressLimited, [['viewer', 'reg-1'], ['hub', 'reg-2']]);
    assert.equal(egressRelay.stats().roleEgressLimitedFrames, 2);
    assert.equal(egressRelay.stats().roleEgressLimitedBytes, Buffer.byteLength('x3') + Buffer.byteLength('z1'));
    assert.equal(egressRelay.stats().egressLimitedFrames, 2);
    assert.equal(egressRelay.stats().egressLimitedBytes, Buffer.byteLength('x3') + Buffer.byteLength('z1'));
    assert.equal(egressRelay.stats().forwardedFrames, 4);
  } finally {
    await egressRelay.close();
  }
});

test('F12-02 relay-main loads accounts and account/role quota flags without printing tokens', async () => {
  const child = spawn(process.execPath, [
    'apps/hub/src/relay-main.ts', '--port', '0', '--account', 'extra-hub:hub:cli-extra-token',
  ], {
    cwd: ROOT,
    stdio: ['ignore', 'pipe', 'pipe'],
    env: {
      ...process.env,
      HEARTH_RELAY_KEY: '',
      HEARTH_RELAY_HUB_KEY: '',
      HEARTH_RELAY_VIEWER_KEY: '',
      HEARTH_RELAY_ACCOUNTS: 'cli-hub:hub:cli-hub-token,cli-view:viewer:cli-view-token',
      HEARTH_RELAY_ACCOUNT_RATE_LIMIT_MAX: '1',
      HEARTH_RELAY_NO_ROLE_RATE_LIMIT: '1',
      HEARTH_RELAY_ROLE_EGRESS_RATE_LIMIT_MAX: '1',
      HEARTH_RELAY_ROLE_EGRESS_RATE_LIMIT_MAX_BYTES: '100',
      HEARTH_RELAY_ROLE_EGRESS_RATE_LIMIT_WINDOW_MS: '60000',
    },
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
      && out.includes('中继账号：3 个（hub 2 个 / viewer 1 个；不打印账号 ID 或令牌）')
      && out.includes('中继账号限流：每账号入站 1 帧 / 16777216 字节 / 60000 ms')
      && out.includes('中继角色限流：已关闭')
      && out.includes('中继角色出站限流：每角色出站 1 帧 / 100 字节 / 60000 ms')
      && out.includes('中继状态：');
    while (Date.now() < deadline && !ready()) {
      const match = /Hearth 中继已启动：ws:\/\/127\.0\.0\.1:(\d+)\/relay/.exec(out);
      if (match) port = Number(match[1]);
      if (!ready()) await sleep(50);
    }
    assert.ok(port !== undefined, `中继未启动：${err || out}`);
    assert.equal(ready(), true, `中继启动日志不完整：${out}`);
    assert.match(out, /中继账号：3 个（hub 2 个 \/ viewer 1 个；不打印账号 ID 或令牌）/);
    assert.match(out, /中继账号出站限流：每账号出站 2400 帧 \/ 33554432 字节/);
    assert.equal(
      /cli-hub-token|cli-view-token|cli-extra-token|cli-hub|cli-view|extra-hub/.test(out + err),
      false,
      'logs must not print account tokens or ids',
    );
    const raw = `ws://127.0.0.1:${port}/relay`;
    assert.equal(await refusedStatus(`${raw}?channel=cli-1&role=hub&key=cli-view-token`), 'status:401');

    const hub = await open(`${raw}?channel=cli-1&role=hub&key=cli-hub-token`);
    const viewer = await open(`${raw}?channel=cli-1&role=viewer&key=cli-view-token`);
    const hubInbox = inboxOf(hub);
    const viewerInbox = inboxOf(viewer);
    let accounted = false;
    const accountDeadline = Date.now() + 5000;
    while (Date.now() < accountDeadline && !accounted) {
      const res = await fetch(`http://127.0.0.1:${port}/status`);
      const body = await res.json() as { accountConnections?: number; connections?: number };
      accounted = body.accountConnections === 2 && body.connections === 2;
      if (!accounted) await sleep(20);
    }
    assert.equal(accounted, true, '中继账号连接未被计数');
    hub.send('h-cli');
    viewer.send('v-cli');
    await waitFor(() => viewerInbox.includes('h-cli') && hubInbox.includes('v-cli'), 'cli frames forwarded');

    const viewerClosed = closedCode(viewer);
    const hubClosed = closedCode(hub);
    viewer.send('v-cli-2');
    assert.equal(await viewerClosed, 4429);
    assert.equal(await hubClosed, 4000);
    let body: Record<string, unknown> = {};
    const statDeadline = Date.now() + 5000;
    do {
      const statusAfter = await fetch(`http://127.0.0.1:${port}/status`);
      body = await statusAfter.json() as Record<string, unknown>;
      if (body.connections === 0 && body.accountConnections === 0 && body.accountLimitedFrames === 1) break;
      await sleep(20);
    } while (Date.now() < statDeadline);
    assert.equal(body.ok, true);
    assert.equal(body.accountConnections, 0);
    assert.equal(body.connections, 0);
    assert.equal(body.accountLimitedFrames, 1);
    assert.equal(body.accountLimitedBytes, Buffer.byteLength('v-cli-2'));
    assert.equal(body.roleLimitedFrames, 0);
    assert.equal(body.roleEgressLimitedFrames, 0);
    assert.equal(body.forwardedFrames, 2);
  } finally {
    child.kill('SIGKILL');
    await sleep(150);
  }
});

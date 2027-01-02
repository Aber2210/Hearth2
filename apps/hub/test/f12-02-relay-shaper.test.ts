// F12-02 / NFR-S egress shaping (WU-132): per-receiving-connection token bucket with bounded FIFO queue,
// hysteresis sender backpressure, overflow fail-closed close and relay-main CLI/env enablement.
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { join } from 'node:path';
import test from 'node:test';
import { WebSocket } from 'ws';
import { createRelay, relayEndpoint } from '../src/relay.ts';
import { createRelayShaper } from '../src/relayShaper.ts';

const ROOT = join(import.meta.dirname, '..', '..', '..');
const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

const makeFakeClock = () => {
  let nowMs = 0;
  let nextId = 1;
  const timers = new Map<number, { at: number; fn: () => void }>();
  const schedule = (fn: () => void, ms: number): (() => void) => {
    const id = nextId++;
    timers.set(id, { at: nowMs + Math.max(0, ms), fn });
    return () => {
      timers.delete(id);
    };
  };
  const advance = (ms: number): void => {
    const target = nowMs + ms;
    for (;;) {
      let foundId: number | undefined;
      let foundAt = Number.POSITIVE_INFINITY;
      for (const [id, timer] of timers) {
        if (timer.at > target) continue;
        if (timer.at < foundAt || (timer.at === foundAt && (foundId === undefined || id < foundId))) {
          foundAt = timer.at;
          foundId = id;
        }
      }
      if (foundId === undefined) break;
      const timer = timers.get(foundId);
      if (timer === undefined) break;
      timers.delete(foundId);
      nowMs = timer.at;
      timer.fn();
    }
    nowMs = target;
  };
  return { now: () => nowMs, schedule, advance, pending: () => timers.size };
};

interface SentFrame {
  data: string;
  bytes: number;
  at: number;
}

test('F12-02 relay shaper token bucket paces a FIFO queue, passes oversized frames and reports overflow and backpressure (WU-132)', () => {
  const clock = makeFakeClock();
  const sent: SentFrame[] = [];
  const shaper = createRelayShaper({
    bytesPerSecond: 1000, burstBytes: 100, maxQueueBytes: 1000, maxQueueFrames: 10,
    now: clock.now, schedule: clock.schedule,
  }, { send: (data, bytes) => sent.push({ data, bytes, at: clock.now() }) });
  assert.equal(shaper.enqueue('a', 80), true);
  assert.deepEqual(sent.map((frame) => [frame.data, frame.at]), [['a', 0]], 'burst bucket sends the first frame immediately');
  assert.equal(shaper.enqueue('b', 30), true);
  assert.equal(shaper.enqueue('c', 20), true);
  assert.equal(shaper.queuedFrames, 2);
  assert.equal(shaper.queuedBytes, 50);
  clock.advance(10);
  assert.deepEqual(sent.map((frame) => [frame.data, frame.at]), [['a', 0], ['b', 10]]);
  assert.equal(shaper.queuedFrames, 1);
  clock.advance(19);
  assert.equal(sent.length, 2, 'no early send before tokens suffice');
  clock.advance(1);
  assert.deepEqual(sent.map((frame) => [frame.data, frame.at]), [['a', 0], ['b', 10], ['c', 30]]);
  assert.equal(shaper.queuedFrames, 0);
  assert.equal(shaper.queuedBytes, 0);
  assert.equal(clock.pending(), 0, 'timer is cancelled once the queue drains');
  clock.advance(1000);
  assert.equal(shaper.enqueue('d', 95), true);
  assert.deepEqual(sent.at(-1), { data: 'd', bytes: 95, at: 1030 }, 'idle bucket refills up to burst');

  const bigClock = makeFakeClock();
  const bigSent: SentFrame[] = [];
  const big = createRelayShaper({
    bytesPerSecond: 1000, burstBytes: 50, maxQueueBytes: 500, now: bigClock.now, schedule: bigClock.schedule,
  }, { send: (data, bytes) => bigSent.push({ data, bytes, at: bigClock.now() }) });
  assert.equal(big.enqueue('big', 120), true, 'a frame larger than burst queues and accumulates tokens');
  assert.equal(bigSent.length, 0);
  assert.equal(big.queuedBytes, 120);
  bigClock.advance(69);
  assert.equal(bigSent.length, 0);
  bigClock.advance(1);
  assert.deepEqual(bigSent.map((frame) => [frame.data, frame.bytes, frame.at]), [['big', 120, 70]]);
  assert.equal(big.queuedFrames, 0);

  const overClock = makeFakeClock();
  const overflows: number[] = [];
  const small = createRelayShaper({
    bytesPerSecond: 100, burstBytes: 10, maxQueueBytes: 50, maxQueueFrames: 2,
    now: overClock.now, schedule: overClock.schedule,
  }, { send: () => undefined, onOverflow: (bytes) => overflows.push(bytes) });
  assert.equal(small.enqueue('x', 10), true);
  assert.equal(small.enqueue('y', 30), true);
  assert.equal(small.enqueue('z', 30), false, 'queue byte cap rejects the frame');
  assert.equal(small.queuedFrames, 1);
  assert.equal(small.queuedBytes, 30);
  assert.deepEqual(overflows, [30]);
  assert.equal(small.enqueue('w', 20), true);
  assert.equal(small.enqueue('v', 1), false, 'queue frame cap rejects the frame');
  assert.deepEqual(overflows, [30, 1]);
  assert.equal(small.queuedBytes, 50);
  small.clear();
  assert.equal(small.queuedFrames, 0);
  assert.equal(small.queuedBytes, 0);
  assert.equal(overClock.pending(), 0);

  const bpClock = makeFakeClock();
  const bpEvents: string[] = [];
  const bpSent: SentFrame[] = [];
  const bp = createRelayShaper({
    bytesPerSecond: 1000, burstBytes: 10, maxQueueBytes: 1000, pauseAtBytes: 60, resumeAtBytes: 20,
    now: bpClock.now, schedule: bpClock.schedule,
  }, {
    send: (data, bytes) => bpSent.push({ data, bytes, at: bpClock.now() }),
    onPause: () => bpEvents.push('pause'),
    onResume: () => bpEvents.push('resume'),
  });
  assert.equal(bp.enqueue('a', 10), true);
  assert.equal(bp.enqueue('b', 70), true);
  assert.equal(bp.paused, true);
  assert.equal(bp.enqueue('c', 30), true);
  assert.deepEqual(bpEvents, ['pause'], 'pause fires once while the queue stays above the threshold');
  bpClock.advance(100);
  assert.deepEqual(bpSent.map((frame) => [frame.data, frame.at]), [['a', 0], ['b', 70], ['c', 100]]);
  assert.deepEqual(bpEvents, ['pause', 'resume']);
  assert.equal(bp.paused, false);

  const clearClock = makeFakeClock();
  const clearEvents: string[] = [];
  const cleared = createRelayShaper({
    bytesPerSecond: 100, burstBytes: 5, maxQueueBytes: 100, pauseAtBytes: 20, resumeAtBytes: 5,
    now: clearClock.now, schedule: clearClock.schedule,
  }, { send: () => undefined, onPause: () => clearEvents.push('pause'), onResume: () => clearEvents.push('resume') });
  assert.equal(cleared.enqueue('p', 25), true);
  assert.equal(cleared.paused, true);
  cleared.clear();
  assert.equal(cleared.paused, false);
  cleared.clear();
  assert.deepEqual(clearEvents, ['pause', 'resume']);
  assert.equal(clearClock.pending(), 0);
});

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

test('F12-02 relay egress shaping paces forwarded frames, pauses the sender and resumes after drain (WU-132)', async () => {
  const relay = await createRelay({
    port: 0, rateLimit: false,
    egressShaping: { bytesPerSecond: 512, burstBytes: 200, pauseAtBytes: 250, resumeAtBytes: 80, maxQueueBytes: 4096, maxQueueFrames: 32 },
  });
  try {
    const hub = await open(relayEndpoint(relay.url, 'shape-pace', 'hub'));
    const viewer = await open(relayEndpoint(relay.url, 'shape-pace', 'viewer'));
    const received: Array<{ data: string; at: number }> = [];
    viewer.addEventListener('message', (event) => received.push({ data: String(event.data), at: Date.now() }));
    await waitFor(() => relay.stats().connections === 2, 'hub/viewer paired');
    const payloads = ['A', 'B', 'C', 'D'].map((letter) => letter.repeat(150));
    for (const payload of payloads) hub.send(payload);
    await waitFor(() => received.length === 4, 'all shaped frames delivered', 10_000);
    assert.deepEqual(received.map((frame) => frame.data), payloads, 'FIFO order is preserved');
    const spread = (received[3]?.at ?? 0) - (received[0]?.at ?? 0);
    assert.ok(spread >= 350, `frames should be paced by the token bucket (spread ${spread} ms)`);
    assert.equal(relay.stats().shapingPauseCount, 1, 'sender paused once when the queue crossed the high-water mark');
    assert.equal(relay.stats().shapingOverflowFrames, 0);
    assert.equal(relay.stats().forwardedFrames, 4);
    assert.equal(relay.stats().forwardedBytes, 600);
    hub.send('after');
    await waitFor(() => received.length === 5, 'frame sent after resume is delivered', 5000);
    assert.equal(received[4]?.data, 'after');
    assert.equal(relay.stats().shapingPauseCount, 1);
    assert.equal(relay.stats().forwardedFrames, 5);
    const body = await (await fetch(`http://127.0.0.1:${relay.port}/status`)).json() as Record<string, unknown>;
    assert.equal(body.shapingPauseCount, 1);
    assert.equal(body.shapingOverflowFrames, 0);
    assert.equal(body.forwardedFrames, 5);
    assert.deepEqual({ ...body, ok: undefined }, { ...relay.stats(), ok: undefined });
    const viewerClosed = closedCode(viewer);
    const hubClosed = closedCode(hub);
    hub.close();
    viewer.close();
    await Promise.all([viewerClosed, hubClosed]);
  } finally {
    await relay.close();
  }
});

test('F12-02 relay egress shaping queue overflow closes receiver 4429, sender 4000 and counts dropped bytes (WU-132)', async () => {
  const limited: Array<[string, string]> = [];
  const relay = await createRelay({
    port: 0, rateLimit: false,
    egressShaping: { bytesPerSecond: 1, burstBytes: 1, maxQueueBytes: 100, maxQueueFrames: 1 },
    onRateLimited: (role, channel) => limited.push([role, channel]),
  });
  try {
    const hub = await open(relayEndpoint(relay.url, 'shape-full', 'hub'));
    const viewer = await open(relayEndpoint(relay.url, 'shape-full', 'viewer'));
    const inbox: string[] = [];
    viewer.addEventListener('message', (event) => inbox.push(String(event.data)));
    await waitFor(() => relay.stats().connections === 2, 'hub/viewer paired');
    const viewerClosed = closedCode(viewer);
    const hubClosed = closedCode(hub);
    hub.send('aaaa');
    hub.send('bbbb');
    assert.equal(await viewerClosed, 4429, 'receiver is closed for shaping queue overflow');
    assert.equal(await hubClosed, 4000, 'sender is closed by the existing peer drop path');
    await waitFor(() => relay.stats().connections === 0 && relay.stats().channels === 0, 'connections cleaned');
    const stats = relay.stats();
    assert.equal(stats.forwardedFrames, 0);
    assert.equal(stats.shapingOverflowFrames, 1);
    assert.equal(stats.shapingOverflowBytes, 4);
    assert.deepEqual(limited, [['viewer', 'shape-full']]);
    assert.deepEqual(inbox, []);
    const body = await (await fetch(`http://127.0.0.1:${relay.port}/status`)).json() as Record<string, unknown>;
    assert.equal(body.shapingOverflowFrames, 1);
    assert.equal(body.shapingOverflowBytes, 4);
  } finally {
    await relay.close();
  }
});

test('F12-02 relay-main enables egress shaping from CLI flags and env and reports the configuration (WU-132)', async () => {
  const child: ChildProcess = spawn(process.execPath, [
    'apps/hub/src/relay-main.ts', '--port', '0', '--egress-shape-bps', '2048',
  ], {
    cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'],
    env: {
      ...process.env,
      HEARTH_RELAY_EGRESS_SHAPE_BPS: '999',
      HEARTH_RELAY_EGRESS_SHAPE_BURST_BYTES: '512',
      HEARTH_RELAY_EGRESS_SHAPE_QUEUE_BYTES: '4096',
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
    while (Date.now() < deadline && (port === undefined || !out.includes('中继单帧上限'))) {
      const match = /Hearth 中继已启动：ws:\/\/127\.0\.0\.1:(\d+)\/relay/.exec(out);
      if (match) port = Number(match[1]);
      await sleep(50);
    }
    assert.ok(port !== undefined, `中继未启动：${err || out}`);
    assert.match(out, /中继出站整形：每接收连接 2048 字节\/秒（突发 512 字节、队列上限 4096 字节/);
    assert.equal(out.includes('999'), false, 'CLI bps overrides the env value');
    const status = await (await fetch(`http://127.0.0.1:${port}/status`)).json() as Record<string, unknown>;
    assert.equal(status.ok, true);
    assert.equal(status.shapingOverflowFrames, 0);
    assert.equal(status.shapingPauseCount, 0);
  } finally {
    child.kill('SIGKILL');
    await sleep(150);
  }
});

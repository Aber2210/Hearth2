// F3-09/F10 latest-wins async queue (WU-197): one task per key runs at a time; while it runs, newer requests
// replace any queued one, superseded queued promises reject before starting and failures release the key.
import assert from 'node:assert/strict';
import test from 'node:test';
import { createLatestQueue, SupersededRequestError } from '../src/lib/latestQueue.ts';

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const isSuperseded = (error: unknown): boolean =>
  error instanceof SupersededRequestError && /已被更新的请求替换/.test(error.message);

test('F3-09 latest queue runs one task per key and supersedes queued ones (WU-197)', async () => {
  const queue = createLatestQueue();
  const starts: string[] = [];
  const first = deferred<number>();
  const p1 = queue.run('overlay', () => {
    starts.push('first');
    return first.promise;
  });
  assert.equal(queue.isActive('overlay'), true);
  assert.equal(queue.hasPending('overlay'), false);
  assert.deepEqual(starts, ['first']);

  const second = deferred<number>();
  const p2 = queue.run('overlay', () => {
    starts.push('second');
    return second.promise;
  });
  const third = deferred<number>();
  const p3 = queue.run('overlay', () => {
    starts.push('third');
    return third.promise;
  });
  assert.equal(queue.isActive('overlay'), true);
  assert.equal(queue.hasPending('overlay'), true);
  assert.deepEqual(starts, ['first'], 'queued tasks wait until the active one settles');
  await assert.rejects(p2, isSuperseded);

  let otherStarted = false;
  const other = queue.run('plan', () => {
    otherStarted = true;
    return Promise.resolve('plan-ok');
  });
  assert.equal(otherStarted, true, 'other keys run immediately');
  assert.equal(await other, 'plan-ok');

  first.resolve(1);
  assert.equal(await p1, 1);
  assert.deepEqual(starts, ['first', 'third'], 'only the newest queued task starts');
  assert.equal(queue.hasPending('overlay'), false);
  assert.equal(queue.isActive('overlay'), true);
  third.resolve(3);
  assert.equal(await p3, 3);
  assert.equal(queue.isActive('overlay'), false);
  assert.equal(queue.hasPending('overlay'), false);
});

test('F3-09 latest queue recovers from failures and synchronous throws (WU-197)', async () => {
  const queue = createLatestQueue();
  const gate = deferred<number>();
  const p1 = queue.run('overlay', () => gate.promise);
  const p2 = queue.run('overlay', () => Promise.resolve(22));
  gate.reject(new Error('boom'));
  await assert.rejects(p1, /boom/);
  assert.equal(await p2, 22);
  assert.equal(queue.isActive('overlay'), false);
  assert.equal(queue.hasPending('overlay'), false);
  assert.equal(await queue.run('overlay', () => Promise.resolve(42)), 42);
  await assert.rejects(queue.run('overlay', () => {
    throw new Error('sync');
  }), /sync/);
  assert.equal(queue.isActive('overlay'), false);

  const gate2 = deferred<string>();
  const a = queue.run('k', () => gate2.promise);
  const b = queue.run('k', () => Promise.resolve('b'));
  const c = queue.run('k', () => Promise.resolve('c'));
  await assert.rejects(b, isSuperseded);
  assert.equal(queue.hasPending('k'), true);
  gate2.resolve('a');
  assert.equal(await a, 'a');
  assert.equal(await c, 'c');
  assert.equal(queue.isActive('k'), false);
  assert.equal(queue.hasPending('k'), false);

  const gate3 = deferred<number>();
  const slow = queue.run('one', () => gate3.promise);
  assert.equal(await queue.run('two', () => Promise.resolve('two')), 'two');
  assert.equal(queue.isActive('one'), true);
  gate3.resolve(1);
  assert.equal(await slow, 1);
});

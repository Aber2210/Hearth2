// F7-02 / NFR-S Webhook 接收端持久化重放缓存：原子落盘、重启后拒绝重放、失败不消耗 nonce、损坏/写失败 fail-closed、TTL 与容量淘汰。
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createPersistentWebhookReplayGuard } from '../src/webhookReplayStore.ts';
import { signWebhookPayload, type WebhookReplayGuardInput } from '../src/webhookSign.ts';

const freshDir = (): string => mkdtempSync(join(tmpdir(), 'hearth-f7-replaystore-'));
const NOW = 1_767_000_000_000;
const hex = (char: string): string => char.repeat(32);
const request = (secret: string, nonce: string, atMs: number, body = '{"ok":true}'): WebhookReplayGuardInput => {
  const timestamp = String(Math.floor(atMs / 1000));
  return { secret, body, timestamp, nonce, signature: signWebhookPayload(secret, timestamp, nonce, body) };
};
const readStore = (file: string): { version: number; nonces: Array<{ nonce: string; expiresAt: number }> } =>
  JSON.parse(readFileSync(file, 'utf8')) as { version: number; nonces: Array<{ nonce: string; expiresAt: number }> };

test('F7-02 persistent replay guard stores accepted nonces and rejects replays after a restart', () => {
  const dir = freshDir();
  const file = join(dir, 'webhook-replay.json');
  const guard = createPersistentWebhookReplayGuard(file, { now: () => NOW });
  assert.equal(guard.size(), 0);
  const first = request('s3cret', hex('a'), NOW);
  assert.deepEqual(guard.verify(first), { ok: true });
  assert.equal(guard.size(), 1);
  const stored = readStore(file);
  assert.equal(stored.version, 1);
  assert.equal(stored.nonces.length, 1);
  assert.equal(stored.nonces[0]?.nonce, hex('a'));
  assert.equal(stored.nonces[0]?.expiresAt, NOW + 600_000, 'expiry uses max(now + ttl, timestamp + tolerance + 1)');
  assert.equal(readFileSync(file, 'utf8').includes('s3cret'), false, 'the cache never stores the secret');
  assert.deepEqual(guard.verify(first), { ok: false, reason: 'replayed_nonce' });

  const restarted = createPersistentWebhookReplayGuard(file, { now: () => NOW });
  assert.equal(restarted.size(), 1);
  assert.deepEqual(restarted.verify(first), { ok: false, reason: 'replayed_nonce' });
  assert.deepEqual(restarted.verify(request('s3cret', hex('b'), NOW)), { ok: true });
  assert.equal(restarted.size(), 2);
  assert.deepEqual(readStore(file).nonces.map((entry) => entry.nonce), [hex('a'), hex('b')]);
});

test('F7-02 persistent replay guard ignores failed verifications, clears cleanly and fails closed on corrupt files or write errors', () => {
  const dir = freshDir();
  const file = join(dir, 'webhook-replay.json');
  const guard = createPersistentWebhookReplayGuard(file, { now: () => NOW });
  const forged = request('other-secret', hex('c'), NOW);
  assert.deepEqual(guard.verify({ ...forged, secret: 's3cret' }), { ok: false, reason: 'bad_signature' });
  assert.equal(existsSync(file), false, 'failed verification does not write the cache');
  assert.equal(guard.size(), 0);
  assert.deepEqual(guard.verify(request('s3cret', hex('c'), NOW)), { ok: true }, 'the nonce was not consumed');
  assert.deepEqual(guard.verify(request('s3cret', hex('d'), NOW - 400_000)), { ok: false, reason: 'stale_timestamp' });
  assert.deepEqual(guard.verify(request('s3cret', hex('d'), NOW)), { ok: true });
  assert.equal(guard.size(), 2);

  guard.clear();
  assert.equal(guard.size(), 0);
  assert.deepEqual(readStore(file).nonces, []);
  assert.deepEqual(guard.verify(request('s3cret', hex('c'), NOW)), { ok: true }, 'clear forgets the nonce');
  guard.clear();

  writeFileSync(file, '{not json', 'utf8');
  assert.throws(() => createPersistentWebhookReplayGuard(file), /Webhook 重放缓存文件损坏或格式不正确/);
  writeFileSync(file, JSON.stringify({ version: 2, nonces: [] }), 'utf8');
  assert.throws(() => createPersistentWebhookReplayGuard(file), /Webhook 重放缓存文件损坏或格式不正确/);
  writeFileSync(file, JSON.stringify({ version: 1, nonces: [{ nonce: 'NOT-HEX', expiresAt: NOW + 1000 }] }), 'utf8');
  assert.throws(() => createPersistentWebhookReplayGuard(file), /Webhook 重放缓存文件损坏或格式不正确/);
  assert.throws(() => createPersistentWebhookReplayGuard('   '), /Webhook 重放缓存文件路径不能为空/);

  const blocker = join(dir, 'blocker');
  writeFileSync(blocker, 'x', 'utf8');
  const broken = createPersistentWebhookReplayGuard(join(blocker, 'webhook-replay.json'), { now: () => NOW });
  assert.throws(() => broken.verify(request('s3cret', hex('e'), NOW)), /Webhook 重放缓存写入失败/);
  assert.equal(broken.size(), 0, 'a failed write rolls back the in-memory nonce');
  unlinkSync(blocker);
  assert.deepEqual(broken.verify(request('s3cret', hex('e'), NOW)), { ok: true }, 'the nonce stays usable after a failed write');
});

test('F7-02 persistent replay guard prunes expired nonces, evicts beyond capacity and reloads cleanly', () => {
  const dir = freshDir();
  const file = join(dir, 'webhook-replay.json');
  let clock = NOW;
  const guard = createPersistentWebhookReplayGuard(file, { now: () => clock, toleranceMs: 1000, nonceTtlMs: 1000, maxNonces: 2 });
  assert.deepEqual(guard.verify(request('s3cret', hex('1'), NOW)), { ok: true });
  assert.equal(readStore(file).nonces[0]?.expiresAt, NOW + 1001);
  clock = NOW + 1002;
  assert.deepEqual(guard.verify(request('s3cret', hex('2'), clock)), { ok: true });
  assert.equal(guard.size(), 1, 'expired nonces are pruned before verifying');
  assert.deepEqual(readStore(file).nonces.map((entry) => entry.nonce), [hex('2')]);

  assert.deepEqual(guard.verify(request('s3cret', hex('3'), clock)), { ok: true });
  assert.deepEqual(guard.verify(request('s3cret', hex('4'), clock)), { ok: true });
  assert.equal(guard.size(), 2);
  assert.deepEqual(readStore(file).nonces.map((entry) => entry.nonce), [hex('3'), hex('4')], 'oldest nonce is evicted first');

  writeFileSync(file, JSON.stringify({
    version: 1,
    nonces: [
      { nonce: hex('5'), expiresAt: clock - 1 },
      { nonce: hex('6'), expiresAt: clock + 100_000 },
    ],
  }), 'utf8');
  const reloaded = createPersistentWebhookReplayGuard(file, { now: () => clock, maxNonces: 2 });
  assert.equal(reloaded.size(), 1, 'expired nonces are dropped on load');
  assert.deepEqual(reloaded.verify(request('s3cret', hex('6'), clock)), { ok: false, reason: 'replayed_nonce' });
  assert.deepEqual(reloaded.verify(request('s3cret', hex('5'), clock)), { ok: true }, 'expired nonce no longer blocks');

  const clamped = createPersistentWebhookReplayGuard(join(dir, 'clamped.json'), { now: () => clock, maxNonces: 0 });
  assert.deepEqual(clamped.verify(request('s3cret', hex('7'), clock)), { ok: true });
  assert.deepEqual(clamped.verify(request('s3cret', hex('8'), clock)), { ok: true });
  assert.equal(clamped.size(), 1, 'capacity is clamped to at least one nonce');
});

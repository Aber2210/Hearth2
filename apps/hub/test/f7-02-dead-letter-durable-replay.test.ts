// F7-02 / R1-AS-07 (WU-285, ADR-035): dead-letter replay is at-least-once and delete-after-delivery. The persisted
// record stays on disk throughout delivery, survives a simulated process crash/restart during delivery, and
// concurrent duplicate replays are suppressed in flight.
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import type { AlertRecord } from '@hearth/protocol';
import { createJournal, type Journal } from '../src/journal.ts';
import { createNotifyService } from '../src/notify.ts';
import type { NotifyAttemptResult, NotifyOptions, NotifyTransport } from '../src/notifyTypes.ts';

const freshDir = (): string => mkdtempSync(join(tmpdir(), 'hearth-dl-durable-'));
const hookChannels = (target: string) => [
  { id: 'in-app', kind: 'in_app' as const, enabled: true, minSeverity: 'severe' as const },
  { id: 'hook', kind: 'webhook' as const, enabled: true, minSeverity: 'warning' as const, target },
];
const warning = (id: string): AlertRecord => ({
  id, type: 'fall', severity: 'warning', status: 'open', recurrences: 0, raisedAt: 1,
  message: '疑似跌倒', evidence: ['规则'], modalities: ['rf'], suppressed: false,
});
const publicLookup = async (): Promise<string[]> => ['93.184.216.34'];

const deferred = <T,>() => {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => { resolve = r; });
  return { promise, resolve };
};

const tickWait = async (cond: () => boolean, label: string): Promise<void> => {
  const deadline = Date.now() + 2000;
  while (!cond()) {
    if (Date.now() > deadline) throw new Error(`等待超时：${label}`);
    await new Promise((r) => setTimeout(r, 5));
  }
};

const diskEntries = (file: string): Array<{ id: string; replayCount?: number }> =>
  JSON.parse(readFileSync(file, 'utf8')) as Array<{ id: string; replayCount?: number }>;

const makeService = (dir: string, transport: NotifyTransport, extra: Partial<NotifyOptions> = {}) => {
  const journal: Journal = createJournal(dir);
  const deadLettersFile = join(dir, 'notify-dead-letters.json');
  const service = createNotifyService({
    journal,
    transports: { webhook: transport },
    lookup: publicLookup,
    webhookRetries: 0,
    webhookRetryDelayMs: 0,
    sleep: async () => undefined,
    deadLettersFile,
    now: () => 1_767_000_000_000,
    ...extra,
  });
  return { service, journal, deadLettersFile };
};

const seedDeadLetter = async (dir: string, transport: NotifyTransport, extra: Partial<NotifyOptions> = {}) => {
  const made = makeService(dir, transport, extra);
  made.service.updatePolicy({ channels: hookChannels('https://hooks.example.com/hook'), webhookAllowedHosts: ['hooks.example.com'] });
  made.service.observe(warning('durable-1'), { drill: false, at: '2026-12-17T09:00:00.000Z' });
  await made.service.flush();
  const entry = made.service.deadLetters()[0];
  assert.ok(entry !== undefined, '夹具：投递失败后进入死信队列');
  assert.equal(diskEntries(made.deadLettersFile).length, 1);
  return { ...made, id: entry.id };
};

test('F7-02 dead-letter replay keeps the entry on disk while delivery is in flight and removes it only on success', async () => {
  const dir = freshDir();
  const gate = deferred<NotifyAttemptResult>();
  let inReplay = false;
  let replayCalls = 0;
  const transport: NotifyTransport = async () => {
    if (!inReplay) return { delivered: false, detail: '503' };
    replayCalls += 1;
    return gate.promise;
  };
  const { service, id, deadLettersFile } = await seedDeadLetter(dir, transport);

  inReplay = true;
  const pending = service.replayDeadLetter(id);
  await tickWait(() => replayCalls === 1, '重放已进入 transport');
  assert.equal(diskEntries(deadLettersFile).length, 1, '投递在途时磁盘死信文件里条目仍在（未提前 take）');
  assert.equal(diskEntries(deadLettersFile)[0]?.id, id);
  assert.equal(service.deadLetters().length, 1, '内存死信列表在投递完成前也保留该条目');

  gate.resolve({ delivered: true });
  assert.equal(await pending, true);
  assert.deepEqual(service.deadLetters(), [], '投递成功后才删除死信');
  assert.deepEqual(diskEntries(deadLettersFile), [], '磁盘文件同步清空');
});

test('F7-02 a process crash/restart during an in-flight replay never loses the dead letter on disk', async () => {
  const dir = freshDir();
  let inReplay = false;
  let entered = false;
  const stuck: NotifyTransport = async () => {
    if (!inReplay) return { delivered: false, detail: '503' };
    entered = true;
    return new Promise<NotifyAttemptResult>(() => undefined); // hangs forever: simulates crash window during replay
  };
  const first = await seedDeadLetter(dir, stuck);
  inReplay = true;
  void first.service.replayDeadLetter(first.id).catch(() => undefined);
  await tickWait(() => entered, '第一次重放进入挂起的传输');
  assert.equal(diskEntries(first.deadLettersFile).length, 1, '投递挂起窗口内落盘文件仍保留死信');

  // Simulate restart: brand-new service and in-memory store loaded from the same durable files.
  const restarted = makeService(dir, async () => ({ delivered: true }));
  assert.equal(restarted.service.deadLetters().length, 1, '重启后从磁盘读到崩溃窗口内的死信');
  assert.equal(restarted.service.deadLetters()[0]?.id, first.id);
  assert.equal(await restarted.service.replayDeadLetter(first.id), true, '重启后该死信仍可成功重投');
  assert.deepEqual(diskEntries(restarted.deadLettersFile), [], '重投成功后落盘移除');
});

test('F7-02 concurrent manual replays of one dead letter deliver only once', async () => {
  const dir = freshDir();
  const gate = deferred<NotifyAttemptResult>();
  let inReplay = false;
  let replayCalls = 0;
  const transport: NotifyTransport = async () => {
    if (!inReplay) return { delivered: false, detail: '503' };
    replayCalls += 1;
    return gate.promise;
  };
  const { service, journal, deadLettersFile, id } = await seedDeadLetter(dir, transport);
  inReplay = true;

  const p1 = service.replayDeadLetter(id);
  await tickWait(() => replayCalls === 1, '第一路重放已进入投递');
  const second = await service.replayDeadLetter(id);
  assert.equal(second, false, '在途期间第二路并发重放被阻断');
  assert.equal(replayCalls, 1, '第二路并发重放没有再次调用传输');
  assert.equal(diskEntries(deadLettersFile).length, 1);

  gate.resolve({ delivered: true });
  assert.equal(await p1, true);
  assert.deepEqual(diskEntries(deadLettersFile), []);
  const replayAudits = journal.read('audit').filter((line) => line.kind === 'notify.dead_letter_replay');
  assert.equal(replayAudits.length, 2, '一路成功审计、一路并发阻断审计');
  const success = replayAudits.find((l) => l.data.delivered === true);
  const blocked = replayAudits.find((l) => l.data.blocked === true);
  assert.equal(success?.data.replayCount, 1);
  assert.equal(blocked?.data.replayCount, 0, '并发阻断不消耗重放次数');
});

test('F7-02 exceptions escaping the retry chain (sleep throwing) neither reject replay nor drop disk entry', async () => {
  const dir = freshDir();
  let inReplay = false;
  let sleepThrows = true;
  let up = false;
  const transport: NotifyTransport = async () => (up ? { delivered: true } : { delivered: false, detail: 'busy' });
  const extra: Partial<NotifyOptions> = {
    webhookRetries: 1,
    webhookRetryDelayMs: 25,
    sleep: async () => {
      if (inReplay && sleepThrows) throw new Error('timer subsystem offline');
    },
  };
  const { service, journal, id, deadLettersFile } = await seedDeadLetter(dir, transport, extra);
  inReplay = true;

  const result = await service.replayDeadLetter(id);
  assert.equal(result, false, '重试链 sleep 抛错时重放收敛为 false 而不向外抛异常');
  assert.equal(diskEntries(deadLettersFile).length, 1, '异常后磁盘死信条目仍在');
  assert.equal(service.deadLetters().length, 1);
  assert.equal(service.deadLetters()[0]?.id, id);
  const replayAudits = journal.read('audit').filter((line) => line.kind === 'notify.dead_letter_replay');
  assert.equal(replayAudits.length, 1, '异常路径只写一条重放审计');
  assert.equal(replayAudits[0]?.data.delivered, false);

  sleepThrows = false;
  up = true;
  assert.equal(await service.replayDeadLetter(id), true, '异常恢复后下一次重放可以正常送达');
  assert.deepEqual(diskEntries(deadLettersFile), []);
});

test('F7-02 pre-delivery policy guard refusal updates the same disk entry without calling transport', async () => {
  const dir = freshDir();
  let calls = 0;
  const { service, id, deadLettersFile } = await seedDeadLetter(dir, async () => {
    calls += 1;
    return { delivered: false, detail: '503' };
  });
  calls = 0;
  service.updatePolicy({
    channels: [
      { id: 'in-app', kind: 'in_app', enabled: true, minSeverity: 'severe' },
      { id: 'system-push', kind: 'system_push', enabled: true, minSeverity: 'severe' },
    ],
    webhookAllowedHosts: ['other.example.com'],
  });
  assert.equal(await service.replayDeadLetter(id), false);
  assert.equal(calls, 0, '策略守卫拒绝时不调用传输');
  const onDisk = diskEntries(deadLettersFile);
  assert.equal(onDisk.length, 1, '守卫拒绝后磁盘仍只有这一条原 id 死信');
  assert.equal(onDisk[0]?.id, id);
  assert.equal(onDisk[0]?.replayCount, 1, '磁盘条目 replayCount 原子更新为 1');
  assert.equal(service.deadLetters()[0]?.replayCount, 1);
});

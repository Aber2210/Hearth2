// F7-02 通知后台任务的异常要进审计（WU-278）：`enqueue` 里被吞掉的 rejection 曾无声无息。
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import type { AlertRecord } from '@hearth/protocol';
import { createJournal } from '../src/journal.ts';
import { createNotifyService } from '../src/notify.ts';

const warning: AlertRecord = {
  id: 'task-1', type: 'fall', severity: 'warning', status: 'open', recurrences: 0, raisedAt: 1,
  message: '疑似跌倒', evidence: ['规则'], modalities: ['rf'], suppressed: false,
};

const waitFor = async (condition: () => boolean): Promise<void> => {
  const deadline = Date.now() + 5000;
  while (!condition()) {
    if (Date.now() > deadline) throw new Error('等待超时');
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
};

test('F7-02 a background notify task that throws is audited instead of swallowed (WU-278)', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'hearth-f7-task-'));
  const target = 'https://hooks.example.com/hook';
  const queueFile = join(dir, 'notify-retry-queue.json');
  const deadLettersFile = join(dir, 'notify-dead-letters.json');
  const lookup = async (): Promise<string[]> => ['93.184.216.34'];

  // Service one fails the webhook and then waits "forever" before the retry: one retry stays queued on disk.
  const first = createNotifyService({
    journal: createJournal(dir), fetch: async () => new Response('busy', { status: 503 }), lookup,
    webhookRetries: 1, webhookRetryDelayMs: 60_000, retryQueueFile: queueFile, deadLettersFile,
    sleep: () => new Promise<void>(() => undefined),
  });
  first.updatePolicy({
    channels: [
      { id: 'in-app', kind: 'in_app', enabled: true, minSeverity: 'severe' },
      { id: 'hook', kind: 'webhook', enabled: true, minSeverity: 'warning', target },
    ],
    webhookAllowedHosts: ['hooks.example.com'],
  });
  first.observe(warning, { drill: false, at: '2026-12-17T09:00:00.000Z' });
  const queued = (): number => (JSON.parse(readFileSync(queueFile, 'utf8')) as unknown[]).length;
  await waitFor(() => existsSync(queueFile) && queued() === 1);

  // The hub restarts on that queue, and the task now throws before it can do anything.
  const journal = createJournal(dir);
  const second = createNotifyService({
    journal, fetch: async () => new Response('ok'), lookup,
    webhookRetries: 1, retryQueueFile: queueFile, deadLettersFile,
    sleep: async () => {
      throw new Error('计时器故障');
    },
  });
  await second.flush();
  const failed = journal.read('audit').filter((line) => line.kind === 'notify.task_failed');
  assert.equal(failed.length, 1, '后台任务抛错进审计');
  assert.equal(failed[0]?.data.message, '计时器故障');
});

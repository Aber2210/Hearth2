// F13-06 安装引导（WU-279，审计 R1-C-10）：引导让人到日志里找的原话，必须是网关真的会打印的。
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { INSTALL_GUIDE } from '../src/installPreflight.ts';

const SRC = fileURLToPath(new URL('../src', import.meta.url));
/** Every hub source file except the guide itself, so the guide cannot vouch for its own wording. */
const printed = readdirSync(SRC)
  .filter((name) => name.endsWith('.ts') && name !== 'installPreflight.ts')
  .map((name) => readFileSync(join(SRC, name), 'utf8'))
  .join('\n');

test('F13-06 every log line the start-up step tells the installer to look for is really printed by the hub', () => {
  const step = INSTALL_GUIDE.find((entry) => entry.title === '启动网关');
  assert.ok(step, '引导里有“启动网关”一步');
  const quoted = [...step.detail.matchAll(/“([^”]+)”/g)].map((match) => match[1] ?? '');
  assert.ok(quoted.length >= 2, `“启动网关”应逐字引用“网关已启动”与“数据目录锁”两处日志原文，实际 ${JSON.stringify(quoted)}`);
  for (const phrase of quoted) {
    assert.ok(printed.includes(phrase), `引导让人找“${phrase}”，网关源码里没有这句原话`);
  }
});

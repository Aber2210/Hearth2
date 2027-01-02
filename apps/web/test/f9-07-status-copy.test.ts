// F9-07 状态指示（WU-279，审计 R1-C-06 / R1-C-07、R1-B-12）：页面对自己所处的状态与接下来会做什么要说实话——
// 重试间隔按实际调度描述；本机演示起不来、或走的是不回退的远程中继时，不再承诺“连不上会自动改用本机演示”。
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const source = (relative: string): string => readFileSync(new URL(relative, import.meta.url), 'utf8');

test('F9-07 the page describes its retry schedule the way it really behaves', () => {
  const controls = source('../src/components/Controls.tsx');
  assert.ok(!controls.includes('每 10 秒重试一次'), '重试是 600 ms 起逐步放慢到 10 s，不是固定每 10 秒一次');
  assert.ok(controls.includes('逐步放慢') && controls.includes('10 秒'), '应如实写明重试间隔逐步放慢、最长 10 秒');
});

test('F9-07 the stage does not promise a local demo for every waiting state', () => {
  const stage = source('../src/components/LivePage.tsx');
  assert.ok(
    !/connecting:\s*'正在连接网关……连不上会自动改用本机演示'/.test(stage),
    '“正在连接”不再无条件承诺会自动改用本机演示：远程中继不回退，本机演示启动失败时也切不过去',
  );
});

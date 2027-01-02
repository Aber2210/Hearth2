// Replay bad-frame failure browser E2E scenario (WU-098/WU-106): records a seed frame, rewrites replay.jsonl into
// three single-frame runs (bad hash, broken prev link, missing hash) plus a truncated JSON line, restarts the hub
// and checks the panel renders the exact multi-run failure summary with the ignored-line warning and bad style.

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { freePort } from '../cdp.mjs';
import { assert, bearerApi, startNode, waitFor, waitForText } from '../smoke-helpers.mjs';
import { ensureE2eConsents } from '../consent-bootstrap.mjs';

const hubArgs = (port, dataDir, accountsPath, drill) => [
  'apps/hub/src/main.ts', '--port', String(port), '--host', '127.0.0.1',
  '--accounts', accountsPath, '--data', dataDir, '--drill', drill,
];

const startHub = async (port, dataDir, accountsPath, drill) => {
  const hub = startNode(hubArgs(port, dataDir, accountsPath, drill), 'replay-chain-hub');
  await waitFor(
    () => hub.out.includes('Hearth 网关已启动') || hub.err.includes('网关启动失败'),
    '回放坏帧场景网关启动',
    120000,
  );
  assert(!hub.err.includes('网关启动失败'), `回放坏帧场景网关启动失败：${hub.err.trim().slice(-500)}`);
  await waitFor(async () => {
    const health = await bearerApi(port, '/api/health', 'owner-token');
    return health.status === 200;
  }, '回放坏帧场景网关 /api/health 就绪', 120000);
  await ensureE2eConsents(port, 'owner-token', drill !== 'none' ? { restartDrill: drill } : {});
  return hub;
};

const stopHub = async (hub) => {
  if (hub.child.exitCode === null && hub.child.signalCode === null) hub.child.kill();
  await waitFor(() => hub.child.exitCode !== null || hub.child.signalCode !== null, '回放坏帧种子网关退出', 15000);
};

export async function runReplayChainFailures({ page, tmp, accountsPath, setStep, services }) {
  setStep('回放坏帧/断链/缺哈希浏览器展示');
  const port = await freePort();
  const dataDir = join(tmp, 'replay-failures-data');
  mkdirSync(dataDir, { recursive: true });
  const seedHub = await startHub(port, dataDir, accountsPath, 'fall-living-room');
  services.replayChainSeedHub = seedHub;
  await waitFor(async () => {
    const response = await bearerApi(port, '/api/replay/runs', 'owner-token');
    return (response.json?.runs ?? []).some((run) => run.frames >= 1);
  }, '回放坏帧种子帧写入', 30000);
  await stopHub(seedHub);

  const replayPath = join(dataDir, 'replay.jsonl');
  const original = readFileSync(replayPath, 'utf8').trim().split('\n').filter(Boolean);
  assert(original.length >= 1, '种子网关未写入 replay.jsonl');
  const base = JSON.parse(original[0]);
  assert(
    typeof base?.runId === 'string' && typeof base?.prev === 'string' && base.prev.length === 64
      && typeof base?.hash === 'string' && base.hash.length === 64,
    `种子回放帧缺少哈希链字段：${JSON.stringify({ runId: base?.runId, prev: base?.prev, hash: base?.hash })}`,
  );
  const flippedHash = base.hash.slice(0, -1) + (base.hash.endsWith('0') ? '1' : '0');
  const otherPrev = base.prev === 'f'.repeat(64) ? 'e'.repeat(64) : 'f'.repeat(64);
  const badHash = { ...base, runId: 'run-badhash', hash: flippedHash };
  const brokenLink = { ...base, runId: 'run-brokenlink', prev: otherPrev };
  const missingHash = { ...base, runId: 'run-missinghash', prev: base.prev };
  delete missingHash.hash;
  const lines = [badHash, brokenLink, missingHash].map((frame) => JSON.stringify(frame)).join('\n');
  writeFileSync(replayPath, `${lines}\n{"runId":"truncated`, 'utf8');

  services.replayChainHub = await startHub(port, dataDir, accountsPath, 'none');
  const verified = await bearerApi(port, '/api/replay/verify', 'owner-token');
  const runs = verified.json?.runs ?? [];
  const reasons = Object.fromEntries(runs.map((run) => [run.runId, run.reason]));
  assert(
    verified.status === 200 && verified.json?.ok === false && verified.json?.anchors?.valid === true
      && verified.json?.anchors?.count === 0 && verified.json?.ignoredLines === 1 && runs.length === 3
      && reasons['run-badhash'] === 'bad_hash' && reasons['run-brokenlink'] === 'broken_link'
      && reasons['run-missinghash'] === 'missing_hash',
    `三类回放链错误与截断行校验结果不符：${JSON.stringify(verified.json)}`,
  );

  const expected = '回放链校验失败：3 个回放链异常（run-badhash:哈希不符@第1帧、run-brokenlink:链断开@第1帧、run-missinghash:缺少哈希@第1帧）；无重写锚点；已忽略 1 行无法解析或不合法记录（可能为截断/损坏）。';
  await page.send('Page.navigate', { url: `http://127.0.0.1:${port}/?token=owner-token` });
  await waitForText(page, '网关在线', 30000);
  await waitForText(page, '回放');
  await waitForText(page, expected, 30000);
  const view = await waitFor(() => page.evaluate(`(() => {
    const target = ${JSON.stringify(expected)};
    const status = Array.from(document.querySelectorAll('span')).find((node) => (node.textContent || '').trim() === target);
    const button = Array.from(document.querySelectorAll('button')).find((node) => (node.textContent || '').trim() === '校验回放链');
    if (!status || !button || button.disabled) return undefined;
    return { bad: status.classList.contains('bad') };
  })()`), '三类失败文案 bad 样式与按钮可用', 15000);
  assert(view.bad, `三类失败状态未标记 bad：${JSON.stringify(view)}`);
  const errors = await page.evaluate('window.__hearthErrors || []');
  assert(errors.length === 0, `回放坏帧页面控制台有错误：${errors.join(' | ')}`);
}

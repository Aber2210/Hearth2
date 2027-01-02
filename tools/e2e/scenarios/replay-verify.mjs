// Replay verification failure browser E2E scenario (WU-096): starts a dedicated hub that records a drill run,
// corrupts replay-anchors.jsonl so GET /api/replay/verify fails (anchors.valid=false), checks the panel shows
// the bad-style failure message, then removes the corrupted anchors file, clicks re-verify and checks recovery.

import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { freePort } from '../cdp.mjs';
import { assert, bearerApi, clickEnabledButton, startNode, waitFor, waitForText } from '../smoke-helpers.mjs';
import { ensureE2eConsents } from '../consent-bootstrap.mjs';

const waitDownloadedVerifyReport = (dir, check, label) => waitFor(() => {
  const path = join(dir, 'replay-verify-report.json');
  if (!existsSync(path)) return '';
  const text = readFileSync(path, 'utf8');
  try {
    const parsed = JSON.parse(text);
    return check(parsed, text) ? parsed : '';
  } catch {
    return '';
  }
}, label, 20000);

const hubArgs = (port, dataDir, accountsPath) => [
  'apps/hub/src/main.ts', '--port', String(port), '--host', '127.0.0.1',
  '--accounts', accountsPath, '--data', dataDir, '--drill', 'fall-living-room',
];

const startHub = async (port, dataDir, accountsPath) => {
  const hub = startNode(hubArgs(port, dataDir, accountsPath), 'replay-verify-hub');
  await waitFor(
    () => hub.out.includes('Hearth 网关已启动') || hub.err.includes('网关启动失败'),
    '回放校验场景网关启动',
    120000,
  );
  assert(!hub.err.includes('网关启动失败'), `回放校验场景网关启动失败：${hub.err.trim().slice(-500)}`);
  await waitFor(async () => {
    const health = await bearerApi(port, '/api/health', 'owner-token');
    return health.status === 200;
  }, '回放校验场景网关 /api/health 就绪', 120000);
  await ensureE2eConsents(port, 'owner-token', { restartDrill: 'fall-living-room' });
  return hub;
};

export async function runReplayVerifyFailure({ page, tmp, accountsPath, setStep, services }) {
  setStep('回放校验失败/锚点损坏展示与重新校验');
  const port = await freePort();
  const dataDir = join(tmp, 'replay-verify-data');
  mkdirSync(dataDir, { recursive: true });
  services.replayVerifyHub = await startHub(port, dataDir, accountsPath);
  const downloadDir = mkdtempSync(join(tmpdir(), 'hearth-replay-verify-'));
  try {
    await page.send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: downloadDir });
  } catch {
    await page.send('Page.setDownloadBehavior', { behavior: 'allow', downloadPath: downloadDir });
  }

  const run = await waitFor(async () => {
    const response = await bearerApi(port, '/api/replay/runs', 'owner-token');
    return (response.json?.runs ?? []).find((item) => item.frames >= 3);
  }, '回放帧写入', 30000);
  assert(typeof run?.runId === 'string' && run.runId.startsWith('run-'), `回放 runId 不合法：${JSON.stringify(run)}`);

  const anchorPath = join(dataDir, 'replay-anchors.jsonl');
  writeFileSync(anchorPath, '{not-valid-json\n', 'utf8');
  const broken = await bearerApi(port, '/api/replay/verify', 'owner-token');
  assert(
    broken.status === 200 && broken.json?.ok === false && broken.json?.anchors?.valid === false
      && (broken.json?.runs ?? []).length === 0,
    `锚点损坏后 verify 应失败：${JSON.stringify(broken.json)}`,
  );

  await page.send('Page.navigate', { url: `http://127.0.0.1:${port}/?token=owner-token` });
  await waitForText(page, '网关在线', 30000);
  await waitForText(page, '回放');
  await waitForText(page, '回放链校验失败：重写锚点链损坏。', 30000);
  const brokenView = await waitFor(() => page.evaluate(`(() => {
    const status = Array.from(document.querySelectorAll('span')).find((node) => (node.textContent || '').trim() === '回放链校验失败：重写锚点链损坏。');
    const button = Array.from(document.querySelectorAll('button')).find((node) => (node.textContent || '').trim() === '校验回放链');
    if (!status || !button || button.disabled) return undefined;
    return { bad: status.classList.contains('bad'), buttonEnabled: !button.disabled };
  })()`), '失败状态文案样式与按钮可用', 15000);
  assert(brokenView.bad && brokenView.buttonEnabled, `失败状态展示不符：${JSON.stringify(brokenView)}`);

  setStep('回放校验失败报告下载落盘');
  assert(await clickEnabledButton(page, '导出校验报告 JSON'), '未找到导出校验报告 JSON 按钮');
  const failedReport = await waitDownloadedVerifyReport(
    downloadDir,
    (parsed, text) => parsed?.format === 'hearth-replay-verify' && parsed.version === 1
      && parsed.verify?.ok === false && parsed.verify?.anchors?.valid === false
      && Array.isArray(parsed.verify?.runs) && parsed.verify.runs.length === 0
      && !text.includes('owner-token'),
    '失败校验报告下载落盘',
  );
  assert(failedReport.verify.anchors.valid === false, '失败报告应保留 anchors.valid=false');

  rmSync(anchorPath, { force: true });
  assert(await clickEnabledButton(page, '校验回放链'), '未找到可用“校验回放链”按钮');
  const recovered = await waitFor(() => page.evaluate(`(() => {
    const status = Array.from(document.querySelectorAll('span')).find((node) => (node.textContent || '').trim().startsWith('回放链校验通过：'));
    if (!status) return undefined;
    const text = (status.textContent || '').trim();
    if (!text.includes('无重写锚点')) return undefined;
    return { bad: status.classList.contains('bad'), text };
  })()`), '恢复锚点文件后重新校验通过', 30000);
  assert(recovered.bad === false, `恢复后仍显示失败样式：${JSON.stringify(recovered)}`);
  const restored = await bearerApi(port, '/api/replay/verify', 'owner-token');
  assert(
    restored.status === 200 && restored.json?.ok === true && restored.json?.anchors?.valid === true
      && restored.json?.anchors?.count === 0,
    `恢复锚点文件后 API 校验未通过：${JSON.stringify(restored.json)}`,
  );

  setStep('回放校验恢复报告下载落盘');
  rmSync(join(downloadDir, 'replay-verify-report.json'), { force: true });
  assert(await clickEnabledButton(page, '导出校验报告 JSON'), '恢复后未找到导出校验报告 JSON 按钮');
  const recoveredReport = await waitDownloadedVerifyReport(
    downloadDir,
    (parsed, text) => parsed?.format === 'hearth-replay-verify' && parsed.version === 1
      && parsed.verify?.ok === true && parsed.verify?.anchors?.valid === true && parsed.verify?.anchors?.count === 0
      && Array.isArray(parsed.verify?.runs) && parsed.verify.runs.length >= 1
      && !text.includes('owner-token'),
    '恢复后的校验报告下载落盘',
  );
  assert(recoveredReport.verify.ok === true, '恢复后报告应保留 verify.ok=true');
  assert(
    Array.isArray(recoveredReport.verify.runs) && recoveredReport.verify.runs.length >= 1,
    '恢复后报告应包含回放列表',
  );
  rmSync(downloadDir, { recursive: true, force: true });
  const errors = await page.evaluate('window.__hearthErrors || []');
  assert(errors.length === 0, `回放校验失败/恢复页面控制台有错误：${errors.join(' | ')}`);
}

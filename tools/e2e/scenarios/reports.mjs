// Drill evaluation report panel browser E2E scenario (WU-186): a dedicated hub gets two rounds seeded through
// the owner API, then the page verifies history search/empty state, time-window and comparison selects, export
// buttons and the owner two-step clear with no console errors. WU-223 adds CDP download assertions for the local
// JSON/CSV/comparison exports; WU-235 adds the gateway filtered CSV export with search and disabled empty state;
// WU-247 adds the caregiver non-owner read-only view (no delete/clear buttons, pagination kept, writes 403).
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { delay, freePort } from '../cdp.mjs';
import { assert, bearerApi, clickEnabledButton, setField, startNode, waitFor, waitForText } from '../smoke-helpers.mjs';
import { ensureE2eConsents } from '../consent-bootstrap.mjs';

const startReportsHub = async (port, dataDir, accountsPath) => {
  const hub = startNode([
    'apps/hub/src/main.ts', '--port', String(port), '--host', '127.0.0.1',
    '--accounts', accountsPath, '--data', dataDir, '--drill', 'none',
  ], 'reports-hub');
  await waitFor(
    () => hub.out.includes('Hearth 网关已启动') || hub.err.includes('网关启动失败'),
    '报告面板场景网关启动',
    120000,
  );
  assert(!hub.err.includes('网关启动失败'), `报告面板场景网关启动失败：${hub.err.trim().slice(-500)}`);
  await waitFor(async () => {
    const health = await bearerApi(port, '/api/health', 'owner-token');
    return health.status === 200;
  }, '报告面板场景网关 /api/health 就绪', 120000);
  await ensureE2eConsents(port, 'owner-token');
  return hub;
};

const hasButton = (page, text) => page.evaluate(`Array.from(document.querySelectorAll('button')).some((node) => (node.textContent || '').trim() === ${JSON.stringify(text)})`);

const waitDownloadText = (dir, fileName, check, label) => waitFor(() => {
  const path = join(dir, fileName);
  if (!existsSync(path)) return '';
  const text = readFileSync(path, 'utf8');
  return check(text) ? text : '';
}, label, 20000);

const waitDownloadJson = (dir, fileName, check, label) => waitFor(() => {
  const path = join(dir, fileName);
  if (!existsSync(path)) return '';
  const text = readFileSync(path, 'utf8');
  try {
    const parsed = JSON.parse(text);
    return check(parsed, text) ? parsed : '';
  } catch {
    return '';
  }
}, label, 20000);

const setSelect = (page, label, value) => page.evaluate(`(() => {
  const select = Array.from(document.querySelectorAll('select')).find((node) => node.getAttribute('aria-label') === ${JSON.stringify(label)});
  if (!select) return false;
  const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set;
  setter.call(select, ${JSON.stringify(value)});
  select.dispatchEvent(new Event('change', { bubbles: true }));
  return true;
})()`);

const selectValue = (page, label) => page.evaluate(`(() => {
  const select = Array.from(document.querySelectorAll('select')).find((node) => node.getAttribute('aria-label') === ${JSON.stringify(label)});
  return select ? select.value : null;
})()`);

export async function runDrillReportPanel({ page, tmp, accountsPath, setStep, services }) {
  setStep('报告面板 E2E：启动独立网关并注入两轮演练');
  const port = await freePort();
  const dataDir = join(tmp, 'reports-data');
  mkdirSync(dataDir, { recursive: true });
  const hub = await startReportsHub(port, dataDir, accountsPath);
  services.reportsHub = hub;
  const downloadDir = mkdtempSync(join(tmpdir(), 'hearth-reports-download-'));
  try {
    await page.send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: downloadDir });
  } catch {
    await page.send('Page.setDownloadBehavior', { behavior: 'allow', downloadPath: downloadDir });
  }

  const drill = async (drillId, seed) => {
    const started = await bearerApi(port, '/api/drill', 'owner-token', 'POST', { drillId, seed });
    assert(started.status === 200 && started.json?.ok === true, `报告面板场景启动演练失败（${drillId}）：${started.status} ${JSON.stringify(started.json)}`);
    await delay(150);
    const stopped = await bearerApi(port, '/api/drill/stop', 'owner-token', 'POST', {});
    assert(stopped.status === 200, `报告面板场景停止演练失败：${stopped.status}`);
  };
  await drill('fall-living-room', 1);
  await drill('apnea-in-bed', 2);
  const seeded = await bearerApi(port, '/api/drills/reports', 'owner-token');
  assert(
    seeded.status === 200 && seeded.json?.reports?.length === 2,
    `报告面板场景应有 2 条历史，实际 ${JSON.stringify(seeded.json)}`,
  );
  assert(
    seeded.json.reports[0].drillId === 'apnea-in-bed' && seeded.json.reports[1].drillId === 'fall-living-room',
    '报告历史应最新在前',
  );

  setStep('报告面板 E2E：历史筛选、搜索、对比与清除');
  await page.send('Page.navigate', { url: `http://127.0.0.1:${port}/?token=owner-token` });
  await waitForText(page, '演练评测报告', 30000);
  await waitForText(page, '历史报告（最近 2 条', 30000);
  await waitForText(page, '轮次对比（所选轮次 vs 基准轮）', 30000);
  await waitForText(page, '显示 2 / 共 2 条', 30000);
  const controls = await page.evaluate(`(() => ({
    selects: ['结果筛选', '演练筛选', '时间范围', '对比轮次', '基准轮次'].every((label) => Array.from(document.querySelectorAll('select')).some((node) => node.getAttribute('aria-label') === label)),
    search: Boolean(document.querySelector('input[aria-label="搜索演练报告历史"]')),
  }))()`);
  assert(controls.selects, '报告面板缺少筛选/时间范围/对比下拉');
  assert(controls.search, '报告面板缺少历史搜索输入框');
  for (const text of ['导出演练报告 JSON', '导出报告历史 JSON', '导出报告历史 CSV', '导出轮次对比 JSON', '清除报告历史']) {
    assert(await hasButton(page, text), `报告面板缺少“${text}”按钮`);
  }

  setStep('报告面板 E2E：导出下载落盘校验');
  assert(await clickEnabledButton(page, '导出演练报告 JSON'), '未找到导出演练报告 JSON 按钮');
  const latestReport = await waitDownloadJson(
    downloadDir,
    'drill-report-apnea-in-bed.json',
    (parsed, text) => parsed?.schemaVersion === 1 && parsed?.report?.drillId === 'apnea-in-bed'
      && typeof parsed?.exportedAt === 'string' && !text.includes('owner-token'),
    '最新演练报告 JSON 落盘',
  );
  assert(latestReport.report.drillId === 'apnea-in-bed', '最新报告导出应为 apnea-in-bed');
  assert(await clickEnabledButton(page, '导出报告历史 JSON'), '未找到导出报告历史 JSON 按钮');
  const historyJson = await waitDownloadJson(
    downloadDir,
    'drill-report-history.json',
    (parsed, text) => parsed?.schemaVersion === 1 && parsed?.count === 2
      && Array.isArray(parsed?.reports) && parsed.reports.length === 2
      && parsed.reports[0]?.drillId === 'apnea-in-bed' && parsed.reports[1]?.drillId === 'fall-living-room'
      && !text.includes('owner-token'),
    '报告历史 JSON 落盘且最新在前',
  );
  assert(historyJson.count === 2 && historyJson.reports.length === 2, '历史 JSON 应含两条最新在前');
  assert(await clickEnabledButton(page, '导出报告历史 CSV'), '未找到导出报告历史 CSV 按钮');
  const historyCsv = await waitDownloadText(
    downloadDir,
    'drill-report-history.csv',
    (text) => text.startsWith('drillId,name,mode,expectAlert,startedAt,endedAt,reason,durationS,elapsedS,expectedRaises,falsePositives,falsePositiveTypes,recall,latencyS,pass,alerts\r\n')
      && text.split('\r\n').length === 4 && text.endsWith('\r\n') && !text.includes('owner-token'),
    '报告历史 CSV 落盘',
  );
  const csvRows = historyCsv.split('\r\n');
  assert(
    csvRows[1]?.startsWith('apnea-in-bed,') && csvRows[2]?.startsWith('fall-living-room,'),
    '历史 CSV 数据行应最新在前',
  );
  assert(await clickEnabledButton(page, '导出轮次对比 JSON'), '未找到导出轮次对比 JSON 按钮');
  const comparison = await waitDownloadJson(
    downloadDir,
    'drill-report-comparison.json',
    (parsed, text) => parsed?.schemaVersion === 1 && parsed?.candidate?.drillId === 'apnea-in-bed'
      && parsed?.baseline?.drillId === 'fall-living-room' && typeof parsed?.delta?.pass === 'string'
      && !text.includes('owner-token'),
    '轮次对比 JSON 落盘',
  );
  assert(
    ['improved', 'regressed', 'same'].includes(comparison.delta.pass),
    `对比 pass 增量应为枚举值，实际 ${comparison.delta.pass}`,
  );

  assert(await setField(page, '搜索演练报告历史', 'apnea'), '未能填写历史搜索框');
  await waitForText(page, '显示 1 / 共 2 条', 15000);

  setStep('报告面板 E2E：从网关导出筛选 CSV 下载落盘与空筛选禁用');
  assert(await clickEnabledButton(page, '从网关导出筛选 CSV'), '未找到从网关导出筛选 CSV 按钮');
  await waitDownloadText(
    downloadDir,
    'drill-report-history-search-apnea.csv',
    (text) => text.startsWith('drillId,name,mode,expectAlert,startedAt,endedAt,reason,durationS,elapsedS,expectedRaises,falsePositives,falsePositiveTypes,recall,latencyS,pass,alerts\r\n')
      && text.split('\r\n').length === 3 && text.endsWith('\r\n')
      && !text.includes('owner-token') && !text.includes('undefined'),
    '网关筛选 CSV 落盘',
  );
  const gatewayCsv = readFileSync(join(downloadDir, 'drill-report-history-search-apnea.csv'), 'utf8');
  assert(
    gatewayCsv.split('\r\n')[1]?.startsWith('apnea-in-bed,') && !gatewayCsv.includes('fall-living-room'),
    '网关筛选 CSV 应仅含搜索命中的 apnea-in-bed 行',
  );
  assert(await setField(page, '搜索演练报告历史', '不存在的关键词'), '未能改写历史搜索框');
  await waitForText(page, '当前筛选/搜索下没有历史报告。', 15000);
  const emptyDisabled = await page.evaluate(`(() => {
    const button = Array.from(document.querySelectorAll('button')).find((node) => (node.textContent || '').trim() === '从网关导出筛选 CSV');
    return Boolean(button && button.disabled);
  })()`);
  assert(emptyDisabled, '空筛选结果下“从网关导出筛选 CSV”按钮应禁用');
  assert(await setField(page, '搜索演练报告历史', ''), '未能清空历史搜索框');
  await waitForText(page, '显示 2 / 共 2 条', 15000);

  assert(await setSelect(page, '时间范围', '7d'), '未能选择时间范围');
  await waitForText(page, '显示 2 / 共 2 条', 15000);
  assert((await selectValue(page, '时间范围')) === '7d', '时间范围选择未生效');
  assert(await setSelect(page, '时间范围', 'all'), '未能恢复时间范围');
  assert(await setSelect(page, '对比轮次', '1'), '未能切换对比轮次');
  const pair = await waitFor(async () => {
    const candidate = await selectValue(page, '对比轮次');
    const baseline = await selectValue(page, '基准轮次');
    return candidate === '1' && baseline === '0' ? { candidate, baseline } : null;
  }, '对比轮次选择与基准回退', 15000);
  assert(pair.candidate === '1' && pair.baseline === '0', '对比轮次/基准轮次应为 1/0');
  await waitForText(page, '基准：', 15000);

  setStep('报告面板 E2E：owner 单条删除两步确认与取消');
  assert(await clickEnabledButton(page, '删除此条'), '未找到删除此条按钮');
  await waitForText(page, '确认删除此条', 15000);
  assert(await clickEnabledButton(page, '取消'), '未找到单条删除取消按钮');
  await waitFor(() => page.evaluate(`!document.body.innerText.includes('确认删除此条')`), '取消后单条删除确认收起', 15000);
  const reportsAfterCancel = await bearerApi(port, '/api/drills/reports', 'owner-token');
  assert(
    reportsAfterCancel.status === 200 && reportsAfterCancel.json?.reports?.length === 2
      && reportsAfterCancel.json.reports[0]?.drillId === 'apnea-in-bed',
    '取消单条删除后历史应保持两条且最新在前',
  );
  assert(await clickEnabledButton(page, '删除此条'), '未找到删除此条按钮');
  await waitForText(page, '确认删除此条', 15000);
  assert(await clickEnabledButton(page, '确认删除此条'), '未找到确认删除此条按钮');
  await waitForText(page, '剩余 1 条，进行中轮次不受影响。', 30000);
  await waitForText(page, '显示 1 / 共 1 条', 15000);
  await waitFor(() => page.evaluate(`document.body.innerText.includes('已删除演练评测报告历史「') && document.body.innerText.includes('（apnea-in-bed，')`), '单条删除提示显示 apnea-in-bed', 15000);
  const afterDelete = await bearerApi(port, '/api/drills/reports', 'owner-token');
  assert(
    afterDelete.status === 200 && afterDelete.json?.reports?.length === 1
      && afterDelete.json.reports[0]?.drillId === 'fall-living-room',
    `单条删除后历史应仅剩 fall-living-room，实际 ${JSON.stringify(afterDelete.json)}`,
  );
  const auditAfterDelete = await bearerApi(port, '/api/audit/verify', 'owner-token');
  assert(auditAfterDelete.status === 200, '单条删除后审计校验接口应可访问');

  setStep('报告面板 E2E：owner 两步确认清除历史');
  assert(await clickEnabledButton(page, '清除报告历史'), '未找到清除报告历史按钮');
  assert(await clickEnabledButton(page, '确认清除报告历史'), '未找到确认清除报告历史按钮');
  await waitForText(page, '已清除 1 条演练评测报告历史；进行中轮次不受影响。', 30000);
  await waitForText(page, '尚未完成任何演练轮次', 30000);
  const cleared = await bearerApi(port, '/api/drills/reports', 'care-token');
  assert(cleared.status === 200 && cleared.json?.reports?.length === 0, `清除后历史应为空，实际 ${JSON.stringify(cleared.json)}`);
  const audit = await bearerApi(port, '/api/audit/verify', 'owner-token');
  assert(audit.status === 200, '清除后审计校验接口应可访问');

  setStep('报告面板 E2E：11 条历史两页分页与翻页按钮');
  for (let i = 0; i < 11; i += 1) await drill(i % 2 === 0 ? 'fall-living-room' : 'apnea-in-bed', i + 3);
  const paginated = await bearerApi(port, '/api/drills/reports', 'owner-token');
  assert(paginated.status === 200 && paginated.json?.reports?.length === 11, `分页场景应有 11 条历史，实际 ${JSON.stringify(paginated.json)}`);
  assert(await clickEnabledButton(page, '刷新演练报告'), '未找到“刷新演练报告”按钮');
  await waitForText(page, '显示 11 / 共 11 条', 30000);
  await waitForText(page, '第 1 / 2 页（每页 10 条，第 1–10 条）', 15000);
  const readPagination = () => page.evaluate(`(() => {
    const section = Array.from(document.querySelectorAll('section.card')).find((node) => (node.querySelector('h2')?.textContent || '').includes('演练评测报告'));
    if (!section) return null;
    const historyList = Array.from(section.querySelectorAll('ul.family-reasons')).find((list) => Array.from(list.children).some((item) => (item.querySelector('button')?.textContent || '').trim() === '删除此条'));
    const rows = historyList ? Array.from(historyList.children) : [];
    const prev = section.querySelector('button[aria-label="上一页"]');
    const next = section.querySelector('button[aria-label="下一页"]');
    return {
      rows: rows.length,
      prevDisabled: prev ? prev.disabled : null,
      nextDisabled: next ? next.disabled : null,
      firstText: rows[0] ? (rows[0].textContent || '').trim() : '',
    };
  })()`);
  const firstPage = await waitFor(async () => {
    const state = await readPagination();
    return state && state.rows === 10 && state.prevDisabled === true && state.nextDisabled === false ? state : null;
  }, '分页第 1 页渲染 10 行且上一页禁用/下一页可用', 15000);
  assert(firstPage.rows === 10, '第 1 页应有 10 条历史行');
  assert(await clickEnabledButton(page, '下一页'), '未找到可用的下一页按钮');
  await waitForText(page, '第 2 / 2 页（每页 10 条，第 11–11 条）', 15000);
  const secondPage = await waitFor(async () => {
    const state = await readPagination();
    return state && state.rows === 1 && state.prevDisabled === false && state.nextDisabled === true ? state : null;
  }, '分页第 2 页渲染 1 行且上一页可用/下一页禁用', 15000);
  assert(secondPage.firstText.includes(paginated.json.reports[10].name), `第 2 页应显示最旧一条报告 ${paginated.json.reports[10].name}`);
  assert(await clickEnabledButton(page, '上一页'), '未找到可用的上一页按钮');
  await waitForText(page, '第 1 / 2 页（每页 10 条，第 1–10 条）', 15000);
  await waitFor(async () => {
    const state = await readPagination();
    return state && state.rows === 10 && state.prevDisabled === true && state.nextDisabled === false ? state : null;
  }, '返回分页第 1 页恢复 10 行与按钮态', 15000);

  setStep('报告面板 E2E：caregiver 只读、无删除/清除按钮与写接口 403');
  await page.evaluate(`(() => { window.__hearthCareNav = 'care-247'; })()`);
  await page.send('Page.navigate', { url: `http://127.0.0.1:${port}/?token=care-token` });
  await waitFor(
    () => page.evaluate(`document.readyState === 'complete' && window.__hearthCareNav !== 'care-247'`),
    'caregiver 页面导航完成',
    30000,
  );
  await waitForText(page, '显示 11 / 共 11 条', 30000);
  const readCarePanel = () => page.evaluate(`(() => {
    const section = Array.from(document.querySelectorAll('section.card')).find((node) => (node.querySelector('h2')?.textContent || '').includes('演练评测报告'));
    if (!section) return null;
    const historyList = Array.from(section.querySelectorAll('ul.family-reasons')).find((list) => Array.from(list.children).some((item) => (item.textContent || '').includes('预期触发')));
    const rows = historyList ? Array.from(historyList.children) : [];
    const prev = section.querySelector('button[aria-label="上一页"]');
    const next = section.querySelector('button[aria-label="下一页"]');
    return {
      rows: rows.length,
      firstText: rows[0] ? (rows[0].textContent || '').trim() : '',
      prevDisabled: prev ? prev.disabled : null,
      nextDisabled: next ? next.disabled : null,
      buttons: Array.from(section.querySelectorAll('button')).map((node) => ({ text: (node.textContent || '').trim(), disabled: node.disabled })),
    };
  })()`);
  const careFirst = await waitFor(async () => {
    const view = await readCarePanel();
    return view && view.rows === 10 && view.prevDisabled === true && view.nextDisabled === false ? view : null;
  }, 'caregiver 第 1 页渲染 10 行且上一页禁用/下一页可用', 30000);
  const careButtonTexts = careFirst.buttons.map((button) => button.text);
  for (const text of ['刷新演练报告', '导出演练报告 JSON', '导出报告历史 JSON', '导出报告历史 CSV', '从网关导出筛选 CSV', '导出轮次对比 JSON']) {
    assert(careButtonTexts.includes(text), `caregiver 应保留只读/导出按钮“${text}”：${JSON.stringify(careButtonTexts)}`);
  }
  assert(
    !careButtonTexts.some((text) => text.includes('删除') || text.includes('清除')),
    `caregiver 不应看到删除/清除按钮：${JSON.stringify(careButtonTexts)}`,
  );
  const careReadButtons = ['导出演练报告 JSON', '导出报告历史 JSON', '导出报告历史 CSV', '从网关导出筛选 CSV', '导出轮次对比 JSON'];
  assert(
    careReadButtons.every((text) => careFirst.buttons.some((button) => button.text === text && !button.disabled)),
    `caregiver 的只读/导出按钮应可用：${JSON.stringify(careFirst.buttons)}`,
  );
  assert(await clickEnabledButton(page, '下一页'), 'caregiver 未找到可用的下一页按钮');
  await waitForText(page, '第 2 / 2 页（每页 10 条，第 11–11 条）', 15000);
  const careSecond = await waitFor(async () => {
    const view = await readCarePanel();
    return view && view.rows === 1 && view.prevDisabled === false && view.nextDisabled === true ? view : null;
  }, 'caregiver 第 2 页渲染 1 行且上一页可用/下一页禁用', 15000);
  assert(
    !careSecond.buttons.some((button) => button.text.includes('删除') || button.text.includes('清除')),
    `caregiver 第 2 页也不应出现删除/清除按钮：${JSON.stringify(careSecond.buttons.map((button) => button.text))}`,
  );
  assert(await clickEnabledButton(page, '上一页'), 'caregiver 未找到可用的上一页按钮');
  await waitForText(page, '第 1 / 2 页（每页 10 条，第 1–10 条）', 15000);
  const forbiddenClear = await bearerApi(port, '/api/drills/reports/clear', 'care-token', 'POST', {});
  const forbiddenDelete = await bearerApi(port, '/api/drills/reports/delete', 'care-token', 'POST', { index: 0 });
  assert(
    forbiddenClear.status === 403 && forbiddenDelete.status === 403,
    `caregiver 直接调用清除/删除应 403：clear=${forbiddenClear.status} delete=${forbiddenDelete.status}`,
  );
  const afterDenied = await bearerApi(port, '/api/drills/reports', 'care-token');
  assert(
    afterDenied.status === 200 && afterDenied.json?.reports?.length === 11,
    `caregiver 被拒后历史应保持 11 条：${JSON.stringify(afterDenied.json?.reports?.length)}`,
  );

  rmSync(downloadDir, { recursive: true, force: true });
  const errors = await page.evaluate('window.__hearthErrors || []');
  assert(errors.length === 0, `报告面板页面控制台有错误：${errors.join(' | ')}`);
}

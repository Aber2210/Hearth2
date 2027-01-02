// Runtime adaptation panel browser E2E scenario (WU-236): a dedicated hub starts idle so every zone is still
// learning; the owner page verifies zone summaries, the static suggestion map, empty history states, range
// validation and the map/suggestions JSON download, then a caregiver page verifies owner-only controls stay hidden.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { freePort } from '../cdp.mjs';
import { assert, bearerApi, clickEnabledButton, setField, startNode, waitFor, waitForText } from '../smoke-helpers.mjs';
import { ensureE2eConsents } from '../consent-bootstrap.mjs';

const startRuntimeHub = async (port, dataDir, accountsPath) => {
  const hub = startNode([
    'apps/hub/src/main.ts', '--port', String(port), '--host', '127.0.0.1',
    '--accounts', accountsPath, '--data', dataDir, '--drill', 'none',
  ], 'runtime-hub');
  await waitFor(
    () => hub.out.includes('Hearth 网关已启动') || hub.err.includes('网关启动失败'),
    '运行期面板场景网关启动',
    120000,
  );
  assert(!hub.err.includes('网关启动失败'), `运行期面板场景网关启动失败：${hub.err.trim().slice(-500)}`);
  await waitFor(async () => {
    const health = await bearerApi(port, '/api/health', 'owner-token');
    return health.status === 200;
  }, '运行期面板场景网关 /api/health 就绪', 120000);
  await ensureE2eConsents(port, 'owner-token');
  return hub;
};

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

const readPanel = (page) => page.evaluate(`(() => {
  const section = Array.from(document.querySelectorAll('section.card')).find((node) => (node.querySelector('h2')?.textContent || '').includes('运行期自适配'));
  if (!section) return null;
  const svg = section.querySelector('svg[aria-label="运行期自建议点位地图"]');
  const buttons = Array.from(section.querySelectorAll('button')).map((node) => ({ text: (node.textContent || '').trim(), disabled: node.disabled }));
  return {
    buttons,
    text: section.textContent || '',
    zones: Array.from(section.querySelectorAll('ul.family-reasons > li')).map((node) => (node.textContent || '').trim()),
    hasMap: Boolean(svg),
    rooms: svg ? svg.querySelectorAll('polygon').length : 0,
    circles: svg ? svg.querySelectorAll('circle').length : 0,
    errors: window.__hearthErrors || [],
  };
})()`);

const buttonOf = (panel, text) => panel.buttons.find((button) => button.text === text);
const hasButtonText = (buttons, text) => buttons.some((button) => button.text === text);

export async function runRuntimePanel({ page, tmp, accountsPath, setStep, services }) {
  setStep('运行期面板 E2E：启动空闲网关并核对学习态 API');
  const port = await freePort();
  const dataDir = join(tmp, 'runtime-data');
  mkdirSync(dataDir, { recursive: true });
  const hub = await startRuntimeHub(port, dataDir, accountsPath);
  services.runtimeHub = hub;
  const downloadDir = mkdtempSync(join(tmpdir(), 'hearth-runtime-download-'));
  try {
    await page.send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: downloadDir });
  } catch {
    await page.send('Page.setDownloadBehavior', { behavior: 'allow', downloadPath: downloadDir });
  }

  const api = await bearerApi(port, '/api/runtime/adaptation', 'owner-token');
  assert(api.status === 200, `运行期自适配 API 应为 200，实际 ${api.status}`);
  const zones = api.json?.zones;
  const map = api.json?.map;
  assert(Array.isArray(zones) && zones.length > 0, `运行期自适配应有分区，实际 ${JSON.stringify(api.json)}`);
  assert(zones.every((zone) => zone.status === 'learning' && zone.baselineProgress === 0), '空闲网关各分区应处于学习中且基线进度 0 窗');
  assert(Array.isArray(api.json.history) && api.json.history.length === 0, '空闲网关建议历史应为空数组');
  assert(Array.isArray(api.json.advisories) && api.json.advisories.length === 0, '空闲网关不应有未清除建议');
  assert(map && Array.isArray(map.rooms) && map.rooms.length > 0 && Array.isArray(map.entries), '运行期自适配响应应携带场景房间/出入口地图');

  setStep('运行期面板 E2E：owner 学习态渲染、地图与空历史按钮态');
  await page.send('Page.navigate', { url: `http://127.0.0.1:${port}/?token=owner-token` });
  await waitForText(page, '运行期自适配', 30000);
  await waitForText(page, '当前没有未清除的退化建议。', 30000);
  await waitForText(page, '尚无历史建议记录。', 30000);
  await waitForText(page, `${zones.length} 个区域，退化 0，当前未清除建议 0 条。`, 30000);
  const panel = await waitFor(async () => {
    const snapshot = await readPanel(page);
    if (!snapshot || snapshot.zones.length !== zones.length) return '';
    if (buttonOf(snapshot, '导出地图与建议 JSON')?.disabled !== false) return '';
    return snapshot;
  }, '运行期自适配面板渲染完成', 20000);
  assert(panel.hasMap, '运行期面板应渲染建议点位地图 SVG');
  assert(panel.rooms === map.rooms.length, `地图房间多边形数应为 ${map.rooms.length}，实际 ${panel.rooms}`);
  assert(panel.circles === map.entries.length, `无建议时地图圆点应仅为出入口 ${map.entries.length} 个，实际 ${panel.circles}`);
  for (const zone of zones) {
    const expected = `${zone.zoneName}（学习中），基线进度 0 窗`;
    assert(panel.zones.includes(expected), `分区摘要不符：缺少 ${expected}`);
  }
  assert(panel.text.includes('平面示意：房间按状态着色') && panel.text.includes('当前没有带坐标的建议点位。'), '地图图例应提示房间着色与无坐标建议');
  assert(panel.text.includes('显示 0 / 共 0 条') && panel.text.includes('当前没有未清除的退化建议。'), '建议历史筛选计数与空建议提示不符');
  for (const visible of ['刷新运行期视图', '导出建议历史 CSV', '导出建议应用草案 JSON', '导出地图与建议 JSON', '清除建议历史']) {
    assert(buttonOf(panel, visible), `运行期面板缺少“${visible}”按钮`);
  }
  assert(!buttonOf(panel, '导出建议历史 JSON'), '空历史时不应渲染“导出建议历史 JSON”按钮');
  assert(!buttonOf(panel, '确认清除建议历史'), '空历史未点清除时不应出现两步确认按钮');
  assert(buttonOf(panel, '刷新运行期视图').disabled === false, '刷新运行期视图按钮应可用');
  assert(buttonOf(panel, '导出建议历史 CSV').disabled === true, '空历史时导出建议历史 CSV 应禁用');
  assert(buttonOf(panel, '导出建议应用草案 JSON').disabled === true, '无未清除建议时导出建议应用草案应禁用');
  assert(buttonOf(panel, '导出地图与建议 JSON').disabled === false, '有地图时导出地图与建议 JSON 应可用');
  assert(buttonOf(panel, '清除建议历史').disabled === true, '空历史时清除建议历史应禁用');
  assert(panel.errors.length === 0, `运行期面板页面控制台有错误：${panel.errors.join(' | ')}`);

  setStep('运行期面板 E2E：触发秒范围校验与地图/建议 JSON 下载');
  assert(await setField(page, '触发起始秒', '-5'), '未能填写触发起始秒');
  await waitForText(page, '触发起始秒不能小于 0', 15000);
  assert(await setField(page, '触发起始秒', '20'), '未能改写触发起始秒');
  assert(await setField(page, '触发结束秒', '10'), '未能填写触发结束秒');
  await waitForText(page, '触发起始秒不能大于结束秒', 15000);
  assert(await setField(page, '触发起始秒', ''), '未能清空触发起始秒');
  assert(await setField(page, '触发结束秒', ''), '未能清空触发结束秒');
  await waitFor(() => page.evaluate(`!document.body.innerText.includes('触发起始秒不能大于结束秒') && !document.body.innerText.includes('触发起始秒不能小于 0')`), '触发秒范围错误提示消失', 15000);

  assert(await clickEnabledButton(page, '导出地图与建议 JSON'), '未找到导出地图与建议 JSON 按钮');
  const exported = await waitDownloadJson(
    downloadDir,
    'runtime-map.json',
    (parsed, text) => parsed?.schemaVersion === 1 && typeof parsed?.exportedAt === 'string' && parsed.exportedAt.length > 0
      && Array.isArray(parsed?.map?.rooms) && parsed.map.rooms.length === map.rooms.length
      && Array.isArray(parsed?.zones) && parsed.zones.length === zones.length
      && Array.isArray(parsed?.advisories) && parsed.advisories.length === 0
      && !Object.prototype.hasOwnProperty.call(parsed, 'history')
      && !text.includes('owner-token') && !text.includes('undefined'),
    '运行期地图与建议 JSON 落盘',
  );
  assert(exported.exportedAt.length > 0 && exported.map.entries.length === map.entries.length, '导出地图出入口数量应与 API 一致');
  assert(exported.zones.every((zone) => zone.status === 'learning' && zone.baselineProgress === 0), '导出分区应保持学习中状态');

  setStep('运行期面板 E2E：caregiver 只读面板隐藏 owner 专属清除');
  await page.send('Page.navigate', { url: `http://127.0.0.1:${port}/?token=care-token` });
  await waitForText(page, '运行期自适配', 30000);
  await waitForText(page, '当前没有未清除的退化建议。', 30000);
  const caregiver = await waitFor(async () => {
    const snapshot = await readPanel(page);
    if (!snapshot || snapshot.zones.length !== zones.length) return '';
    if (buttonOf(snapshot, '导出地图与建议 JSON')?.disabled !== false) return '';
    return snapshot;
  }, 'caregiver 运行期面板渲染完成', 20000);
  assert(caregiver.hasMap && caregiver.rooms === map.rooms.length, 'caregiver 面板应同样渲染地图');
  assert(hasButtonText(caregiver.buttons, '刷新运行期视图') && hasButtonText(caregiver.buttons, '导出建议历史 CSV') && hasButtonText(caregiver.buttons, '导出建议应用草案 JSON') && hasButtonText(caregiver.buttons, '导出地图与建议 JSON'), 'caregiver 面板应保留刷新与导出按钮');
  assert(!hasButtonText(caregiver.buttons, '清除建议历史') && !hasButtonText(caregiver.buttons, '确认清除建议历史'), 'caregiver 面板不应渲染 owner 专属清除按钮');
  assert(caregiver.errors.length === 0, `caregiver 运行期面板控制台有错误：${caregiver.errors.join(' | ')}`);
  rmSync(downloadDir, { recursive: true, force: true });
}

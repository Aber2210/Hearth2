// Reconnect browser E2E scenario (WU-087): starts a dedicated hub, loads it in the browser, kills the hub so the
// page falls back to its local offline demo, restarts the hub on the same port/data directory, and verifies the
// page reconnects automatically without reloading (the marker survives) or logging console errors.

import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { freePort } from '../cdp.mjs';
import { assert, startNode, waitFor, waitForText } from '../smoke-helpers.mjs';
import { ensureE2eConsents } from '../consent-bootstrap.mjs';

const startReconnectHub = (port, dataDir) => startNode([
  'apps/hub/src/main.ts', '--port', String(port), '--host', '127.0.0.1',
  '--token', 'reconnect-token', '--data', dataDir, '--drill', 'none',
], 'reconnect-hub');

const waitHubStarted = async (hub) => {
  await waitFor(
    () => hub.out.includes('Hearth 网关已启动') || hub.err.includes('网关启动失败'),
    '重连网关启动',
    120000,
  );
  assert(!hub.err.includes('网关启动失败'), `重连网关启动失败：${hub.err.trim().slice(-500)}`);
  await ensureE2eConsents(Number(new URL(hub.out.match(/https?:\/\/[^\s/]+/)?.[0] ?? 'http://127.0.0.1:0').port), 'reconnect-token');
};

const stopHub = async (hub) => {
  if (hub.child.exitCode === null && hub.child.signalCode === null) hub.child.kill();
  await waitFor(() => hub.child.exitCode !== null || hub.child.signalCode !== null, '重连网关退出', 15000);
};

export async function runReconnectMode({ page, tmp, setStep, services }) {
  setStep('断线离线回退与自动重连');
  const port = await freePort();
  const dataDir = join(tmp, 'reconnect-data');
  mkdirSync(dataDir, { recursive: true });
  const first = startReconnectHub(port, dataDir);
  services.reconnectHub = first;
  await waitHubStarted(first);
  assert(first.out.includes(`http://127.0.0.1:${port}`), `重连网关未输出预期地址：${first.out.slice(0, 300)}`);
  await page.send('Page.navigate', { url: `http://127.0.0.1:${port}/?token=reconnect-token` });
  await waitForText(page, '网关在线', 30000);
  await waitForText(page, '知情同意');
  await waitForText(page, '所有者');
  await waitForText(page, '未配置多账号（当前使用共享配对令牌）。');
  const originBefore = await page.evaluate('location.origin');
  assert(originBefore === `http://127.0.0.1:${port}`, `重连前 origin 不符：${originBefore}`);
  await page.evaluate(`window.__reconnectMarker = 'stay'`);

  await stopHub(first);
  await waitForText(page, '离线 · 本机演示', 30000);
  await waitForText(page, '连不上网关时页面自己运行仿真，并以逐步放慢的间隔自动重连网关（最长 10 秒）。', 15000);
  const markerOffline = await page.evaluate('window.__reconnectMarker');
  assert(markerOffline === 'stay', '离线回退不应刷新页面');

  const second = startReconnectHub(port, dataDir);
  services.reconnectHub = second;
  await waitHubStarted(second);
  await waitForText(page, '网关在线', 30000);
  await waitForText(page, '知情同意', 15000);
  await waitForText(page, '通知与升级', 15000);
  await waitForText(page, '未配置多账号（当前使用共享配对令牌）。', 15000);
  const after = await page.evaluate(`({ origin: location.origin, marker: window.__reconnectMarker })`);
  assert(after?.origin === originBefore, `重连后 origin 变化：${JSON.stringify(after)}`);
  assert(after?.marker === 'stay', '自动重连不应刷新页面');
  const errors = await page.evaluate('window.__hearthErrors || []');
  assert(errors.length === 0, `断线/重连页面控制台有错误：${errors.join(' | ')}`);
}

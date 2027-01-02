// TLS/WSS browser E2E scenario (WU-086): starts a local https/wss hub with the existing self-signed test
// certificate fixtures, drives the built web app over https (the test browser ignores certificate errors),
// and verifies the secure origin, same-origin API and clean console.

import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { freePort } from '../cdp.mjs';
import { assert, startNode, waitFor, waitForText } from '../smoke-helpers.mjs';
import { ensureE2eConsents } from '../consent-bootstrap.mjs';

export async function runTlsMode({ page, tmp, setStep, services }) {
  setStep('TLS/WSS 本地加密网关');
  const tlsPort = await freePort();
  const tlsData = join(tmp, 'tls-data');
  mkdirSync(tlsData, { recursive: true });
  services.tlsHub = startNode([
    'apps/hub/src/main.ts', '--port', String(tlsPort), '--host', '127.0.0.1',
    '--token', 'tls-token', '--tls-cert', 'apps/hub/test/fixtures/tls-cert.pem',
    '--tls-key', 'apps/hub/test/fixtures/tls-key.pem', '--data', tlsData, '--drill', 'none',
  ], 'tls-hub');
  await waitFor(
    () => services.tlsHub.out.includes('Hearth 网关已启动') || services.tlsHub.err.includes('网关启动失败'),
    'TLS 网关启动',
    120000,
  );
  assert(!services.tlsHub.err.includes('网关启动失败'), `TLS 网关启动失败：${services.tlsHub.err.trim().slice(-500)}`);
  assert(
    services.tlsHub.out.includes(`https://127.0.0.1:${tlsPort}`),
    `TLS 网关未输出 https 地址：${services.tlsHub.out.slice(0, 400)}`,
  );
  await ensureE2eConsents(`https://127.0.0.1:${tlsPort}`, 'tls-token');
  await page.send('Page.navigate', { url: `https://127.0.0.1:${tlsPort}/?token=tls-token` });
  await waitForText(page, '网关在线', 30000);
  await waitForText(page, '所有者');
  await waitForText(page, '知情同意');
  await waitForText(page, '通知与升级');
  await waitForText(page, '未配置多账号（当前使用共享配对令牌）。');
  const view = await page.evaluate(`({ protocol: location.protocol, origin: location.origin, secure: window.isSecureContext })`);
  assert(view?.protocol === 'https:', `TLS 页面协议应为 https：${JSON.stringify(view)}`);
  assert(view?.origin === `https://127.0.0.1:${tlsPort}`, `TLS 页面 origin 不符：${JSON.stringify(view)}`);
  assert(view?.secure === true, `TLS 页面应为安全上下文：${JSON.stringify(view)}`);
  const health = await page.evaluate(`fetch('/api/health', { headers: { authorization: 'Bearer tls-token' } }).then(async (response) => ({ status: response.status, json: await response.json() }))`);
  assert(health?.status === 200 && health?.json?.ok === true, `TLS 页面同源 API 健康检查失败：${JSON.stringify(health)}`);
  const errors = await page.evaluate('window.__hearthErrors || []');
  assert(errors.length === 0, `TLS 页面控制台有错误：${errors.join(' | ')}`);
}

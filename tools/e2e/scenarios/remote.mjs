// Remote relay browser E2E scenarios (WU-077): end-to-end encrypted relay mode, public-key mismatch rejection,
// remote TOTP login, and stop-drill / alert delivery / acknowledgement / drill restart checks.

import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { delay, freePort, httpCall } from '../cdp.mjs';
import {
  assert, bearerApi, clickButton, clickEnabledButton, seekReplayTo, selectFirstReplayRun, setField, startNode,
  totpCode, waitFor, waitForRelayHub, waitForText,
} from '../smoke-helpers.mjs';
import { ensureE2eConsents } from '../consent-bootstrap.mjs';

export async function runRemoteMode({ page, hubPort, relayPort, hubKey, setStep }) {
  setStep('远程中继模式（端到端加密隧道）');
  const query = new URLSearchParams({
    relay: `ws://127.0.0.1:${relayPort}/relay`, channel: 'home-smoke', hubKey, token: 'owner-token',
  });
  await page.send('Page.navigate', { url: `http://127.0.0.1:${hubPort}/?${query.toString()}` });
  await waitForText(page, '远程中继 · 端到端加密');
  await waitForText(page, '账号与访问');
  await waitForText(page, '已吊销 ·');
  await waitForText(page, '回放');
  await waitForText(page, '保存通知策略');
  // WU-279: the owner step recorded consent again after withdrawing it, so the ledger reads complete here.
  await waitForText(page, '当前方案需要同意的技术：microwave-doppler、rssi；均已有有效同意');
  const remoteQuiet = await page.evaluate(`(() => {
    const label = Array.from(document.querySelectorAll('label')).find((node) => (node.textContent || '').includes('免打扰（紧急不受限）'));
    const input = label ? label.querySelector('input[type="checkbox"]') : null;
    return Boolean(input && input.checked);
  })()`);
  assert(remoteQuiet, '远程模式未通过隧道读到已保存的免打扰策略');
  const remoteStart = await page.evaluate(`document.querySelector('input[aria-label="免打扰开始"]')?.value || ''`);
  assert(remoteStart === '23:30', `远程模式未通过隧道读到已保存的免打扰开始时间（实际 ${remoteStart}）`);
  const remoteRun = await selectFirstReplayRun(page);
  assert(/^run-\d+$/.test(remoteRun), '远程回放未选中 run');
  await seekReplayTo(page, 6);
  await waitForText(page, '回放中：以下为回放时刻的人员状态。');
  await waitForText(page, '回放中：以下为该时刻的告警记录，只读不可处置。');
  await waitForText(page, '回放中：以下为回放帧之前的通知策略与投递记录快照（只读）；如需修改策略或检查升级，请先回到实时。');
  await waitForText(page, '回放中：以下为回放帧之前的通知投递记录（只读）。');
  const remoteAck = await page.evaluate(`Array.from(document.querySelectorAll('button')).some((node) => (node.textContent || '').trim() === '确认处置')`);
  assert(!remoteAck, '远程回放时不应显示“确认处置”按钮');
  const remoteReplayNotify = await page.evaluate(`(() => {
    const buttons = Array.from(document.querySelectorAll('button')).map((node) => (node.textContent || '').trim());
    return { hasSave: buttons.includes('保存通知策略'), hasCheck: buttons.includes('立即检查升级') };
  })()`);
  assert(!remoteReplayNotify.hasSave && !remoteReplayNotify.hasCheck, '远程回放时不应显示保存通知策略或立即检查升级按钮');
  assert(await clickButton(page, '回到实时'), '未找到回到实时按钮');
  await waitFor(() => page.evaluate(`(() => {
    const button = Array.from(document.querySelectorAll('button')).find((node) => (node.textContent || '').trim() === '立即检查升级');
    return Boolean(button && !button.disabled);
  })()`), '远程回到实时后立即检查升级按钮恢复');
  assert(await clickEnabledButton(page, '立即检查升级'), '远程模式未找到立即检查升级按钮');
  await waitFor(
    () => page.evaluate(`/没有到期的升级|已触发 \\d+ 级升级通知/.test(document.body.innerText)`),
    '远程立即检查升级提示',
  );
  await delay(200);
  const remoteErrors = await page.evaluate('window.__hearthErrors || []');
  assert(remoteErrors.length === 0, `远程页面控制台有错误：${remoteErrors.join(' | ')}`);
}

export async function runRemoteMismatchAndTotp({ page, relayPort, tmp, accountsPath, setStep, services }) {
  setStep('远程公钥不匹配拒绝');
  const totpPort = await freePort();
  const totpData = join(tmp, 'totp-relay-data');
  mkdirSync(totpData, { recursive: true });
  services.totpHub = startNode([
    'apps/hub/src/main.ts', '--port', String(totpPort), '--host', '127.0.0.1',
    '--accounts', accountsPath, '--data', totpData,
    '--relay-url', `ws://127.0.0.1:${relayPort}/relay`, '--relay-channel', 'home-totp', '--drill', 'none',
  ], 'totp-hub');
  const totpHubKey = await waitForRelayHub(totpPort, services.totpHub, 'home-totp');
  await ensureE2eConsents(totpPort, 'owner-token');
  // Flip the FIRST character. A 43-character base64url key has only four significant bits in its last character,
  // and an X25519 public key always ends with an even one: changing a trailing A to B decodes to the same key,
  // the handshake then succeeds and this step waits for a mismatch that never comes (one start-up in eight).
  const wrongKey = (totpHubKey.startsWith('A') ? 'B' : 'A') + totpHubKey.slice(1);
  assert(wrongKey !== totpHubKey && wrongKey.length === totpHubKey.length, '夹具：错公钥应与真公钥等长且不同');
  const badQuery = new URLSearchParams({
    relay: `ws://127.0.0.1:${relayPort}/relay`, channel: 'home-totp', hubKey: wrongKey, token: 'owner-token',
  });
  await page.send('Page.navigate', { url: `http://127.0.0.1:${totpPort}/?${badQuery.toString()}` });
  await waitForText(page, '网关公钥不匹配，可能被中间人替换');
  await delay(300);
  const mismatchView = await page.evaluate(`(() => ({
    text: document.body.innerText,
    role: Array.from(document.querySelectorAll('dt')).find((node) => node.textContent === '角色')?.nextElementSibling?.textContent || '',
  }))()`);
  assert(!mismatchView.text.includes('账号与访问'), '公钥不匹配时不应显示账号面板');
  assert(mismatchView.role.trim() === '—', `公钥不匹配时角色应为“—”，实际 ${mismatchView.role}`);
  const mismatchErrors = await page.evaluate('window.__hearthErrors || []');
  assert(mismatchErrors.length === 0, `公钥不匹配页面控制台有错误：${mismatchErrors.join(' | ')}`);
  await delay(500);

  setStep('远程 TOTP 登录');
  const totpQuery = new URLSearchParams({
    relay: `ws://127.0.0.1:${relayPort}/relay`, channel: 'home-totp', hubKey: totpHubKey, token: 'totp-token',
  });
  await page.send('Page.navigate', { url: `http://127.0.0.1:${totpPort}/?${totpQuery.toString()}` });
  await waitFor(() => page.evaluate(`document.querySelector('input[aria-label="动态验证码"]') !== null`), '远程 TOTP 登录表单');
  await waitForText(page, '需要动态验证码');
  assert(await setField(page, '动态验证码', totpCode('JBSWY3DPEHPK3PXP', Date.now())), '未找到远程动态验证码输入框');
  assert(await clickButton(page, '重新连接'), '未找到远程重新连接按钮');
  await waitForText(page, '远程中继 · 端到端加密');
  await waitForText(page, '账号与访问');
  await waitForText(page, '双因素房主');
  await delay(200);
  const remoteTotpErrors = await page.evaluate('window.__hearthErrors || []');
  assert(remoteTotpErrors.length === 0, `远程 TOTP 页面控制台有错误：${remoteTotpErrors.join(' | ')}`);
}

export async function runDeliveryAndAck({ page, hubPort, setStep }) {
  setStep('停止演练与告警投递内容');
  await page.send('Page.navigate', { url: `http://127.0.0.1:${hubPort}/?token=owner-token` });
  await waitForText(page, '知情同意');
  await waitForText(page, '停止演练');
  assert(await clickButton(page, '停止演练'), '未找到停止演练按钮');
  await waitForText(page, '未在演练');
  const clearQuiet = await httpCall(`http://127.0.0.1:${hubPort}/api/notifications/policy`, {
    method: 'POST', headers: { authorization: 'Bearer owner-token' }, json: { quietHours: { enabled: false } },
  });
  assert(clearQuiet.status === 200, `关闭免打扰失败：${clearQuiet.status}`);
  const ingested = await httpCall(`http://127.0.0.1:${hubPort}/api/alerts/ingest`, {
    method: 'POST',
    headers: { authorization: 'Bearer owner-token' },
    json: {
      events: [{
        id: 'fall:e2e-delivery', type: 'fall', severity: 'severe', phase: 'raised', t: 10, trackId: 1,
        pos: [2, 2], roomId: 'living', message: '真实观察到的跌倒', evidence: ['外部传感器观察'], modalities: ['rf'],
      }],
    },
  });
  assert(ingested.status === 200, `注入告警失败：${ingested.status}`);
  const deliveryAlertId = ingested.json?.alerts?.[0]?.id ?? 'fall:e2e-delivery';
  const deliveryRows = await waitFor(async () => {
    const state = await bearerApi(hubPort, '/api/notifications', 'owner-token');
    const rows = (state.json?.deliveries ?? []).filter((item) => item.alertId === deliveryAlertId);
    const done = rows.some((item) => item.channelId === 'in-app' && item.outcome === 'delivered')
      && rows.some((item) => item.channelId === 'system-push' && item.outcome === 'failed');
    return done ? rows : undefined;
  }, '告警投递记录写入');
  const pushRow = deliveryRows.find((item) => item.channelId === 'system-push');
  assert(pushRow?.detail === '未配置通道适配器', `system-push 投递失败详情不符：${pushRow?.detail}`);
  assert(!deliveryRows.some((item) => item.outcome === 'suppressed'), '停止演练后告警不应被抑制');
  await waitForText(page, '真实观察到的跌倒', 15000);
  await waitForText(page, '未配置通道适配器', 30000);
  const ackInput = await page.evaluate(`(() => {
    const li = Array.from(document.querySelectorAll('li.alert')).find((node) => (node.textContent || '').includes('真实观察到的跌倒'));
    const input = li?.querySelector('input[aria-label="处置备注"]');
    if (!input) return false;
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
    setter.call(input, 'e2e 已核实');
    input.dispatchEvent(new Event('input', { bubbles: true }));
    return true;
  })()`);
  assert(ackInput, '未找到告警处置备注输入框');
  const ackClick = await page.evaluate(`(() => {
    const li = Array.from(document.querySelectorAll('li.alert')).find((node) => (node.textContent || '').includes('真实观察到的跌倒'));
    const button = Array.from(li?.querySelectorAll('button') || []).find((node) => (node.textContent || '').trim() === '确认处置');
    if (!button) return false;
    button.click();
    return true;
  })()`);
  assert(ackClick, '未找到告警确认处置按钮');
  await waitForText(page, 'e2e 已核实');
  const acked = await waitFor(async () => {
    const state = await bearerApi(hubPort, '/api/alerts', 'owner-token');
    const list = Array.isArray(state.json) ? state.json : (state.json?.alerts ?? []);
    const row = list.find((item) => item.id === deliveryAlertId);
    return row?.status === 'acknowledged' && row?.note === 'e2e 已核实' ? row : undefined;
  }, '告警卡片确认处置写入');
  assert(acked !== undefined, '告警确认处置后状态应为 acknowledged');
  const drills = await bearerApi(hubPort, '/api/drills', 'owner-token');
  const firstDrill = Array.isArray(drills.json) ? drills.json[0] : undefined;
  assert(typeof firstDrill?.name === 'string' && firstDrill.name !== '', '演练列表为空');
  const drillStart = await page.evaluate(`(() => {
    const button = Array.from(document.querySelectorAll('button.drill')).find((node) => !node.classList.contains('stop') && (node.textContent || '').includes(${JSON.stringify(firstDrill.name)}));
    if (!button) return false;
    button.click();
    return true;
  })()`);
  assert(drillStart, '未找到演练启动按钮');
  await waitFor(() => page.evaluate(`document.querySelector('button.drill.on') !== null`), '演练按钮启动并高亮');
  const drillFacts = await page.evaluate(`(() => {
    const dt = Array.from(document.querySelectorAll('dt')).find((node) => node.textContent === '演练');
    return dt?.nextElementSibling?.textContent || '';
  })()`);
  assert(drillFacts.trim() !== '未在演练' && drillFacts.trim() !== '—', `演练启动后状态未更新：${drillFacts}`);
  assert(await clickButton(page, '停止演练'), '未找到停止演练按钮（重启后）');
  await waitForText(page, '未在演练');
  const deliveryErrors = await page.evaluate('window.__hearthErrors || []');
  assert(deliveryErrors.length === 0, `告警投递页面控制台有错误：${deliveryErrors.join(' | ')}`);
}

export async function runRemoteSessionExpiry({ page, relayPort, tmp, accountsPath, setStep, services }) {
  setStep('远程中继会话过期提示（短 TTL 网关）');
  const port = await freePort();
  const dataDir = join(tmp, 'expiry-remote-data');
  mkdirSync(dataDir, { recursive: true });
  services.expiryRemoteHub = startNode([
    'apps/hub/src/main.ts', '--port', String(port), '--host', '127.0.0.1',
    '--accounts', accountsPath, '--data', dataDir, '--session-ttl-ms', '3000',
    '--relay-url', `ws://127.0.0.1:${relayPort}/relay`, '--relay-channel', 'home-expiry', '--drill', 'none',
  ], 'expiry-remote-hub');
  const hubKey = await waitForRelayHub(port, services.expiryRemoteHub, 'home-expiry');
  await ensureE2eConsents(port, 'owner-token');
  const query = new URLSearchParams({
    relay: `ws://127.0.0.1:${relayPort}/relay`, channel: 'home-expiry', hubKey, token: 'totp-token',
  });
  await page.send('Page.navigate', { url: `http://127.0.0.1:${port}/?${query.toString()}` });
  await waitFor(() => page.evaluate(`document.querySelector('input[aria-label="动态验证码"]') !== null`), '远程短 TTL 网关 TOTP 登录表单', 120000);
  await waitForText(page, '需要动态验证码', 30000);
  assert(await setField(page, '动态验证码', totpCode('JBSWY3DPEHPK3PXP', Date.now())), '未找到远程动态验证码输入框');
  assert(await clickButton(page, '重新连接'), '未找到远程重新连接按钮');
  await waitForText(page, '远程中继 · 端到端加密', 30000);
  await waitForText(page, '账号与访问');
  await waitForText(page, '双因素房主');
  await delay(3300);
  assert(await clickEnabledButton(page, '刷新'), '未找到远程刷新按钮');
  await waitForText(page, '会话已过期，请重新登录', 30000);
  const errors = await page.evaluate('window.__hearthErrors || []');
  assert(errors.length === 0, `远程会话过期页面控制台有错误：${errors.join(' | ')}`);
}

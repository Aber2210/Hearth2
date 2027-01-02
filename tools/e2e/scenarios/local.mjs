// Local browser E2E scenarios (WU-077): owner panels, replay/notification policy, account panel, caregiver read-only,
// TOTP lockout and TOTP login. Each function drives the page and advances the failure step label via `setStep`.

import { delay, httpCall } from '../cdp.mjs';
import {
  assert, bearerApi, clickButton, clickCheckboxByLabel, clickEnabledButton, openAccountDetails, seekReplayTo,
  selectFirstReplayRun, setField, totpCode, waitFor, waitForText,
} from '../smoke-helpers.mjs';

export async function runLocalOwner({ page, hubPort, setStep }) {
  setStep('本地 owner 面板与交互');
  await page.send('Page.navigate', { url: `http://127.0.0.1:${hubPort}/?token=owner-token` });
  await waitForText(page, '知情同意');
  await waitForText(page, '账号与访问');
  await waitForText(page, '回放');
  await waitForText(page, '通知与升级');
  const verified = await bearerApi(hubPort, '/api/replay/verify', 'owner-token');
  assert(
    verified.status === 200 && verified.json?.ok === true && verified.json?.anchors?.valid === true,
    `回放链校验 API 未通过：${JSON.stringify(verified.json)}`,
  );
  await waitForText(page, `回放链校验通过：${(verified.json?.runs ?? []).length} 个回放`, 30000);
  await waitForText(page, '无重写锚点');
  const verifyButton = await page.evaluate(`Array.from(document.querySelectorAll('button')).some((node) => (node.textContent || '').trim() === '校验回放链')`);
  assert(verifyButton, '回放面板未显示“校验回放链”按钮');
  await waitFor(() => page.evaluate(`document.querySelector('input[aria-label="授予人"]') !== null`), '授予人输入框');
  assert(await setField(page, '授予人', '李女士'), '未找到授予人输入框');
  assert(await clickButton(page, '登记同意'), '未找到登记同意按钮');
  await waitForText(page, '已登记同意 c-1');
  await waitForText(page, '均已有有效同意');
  const modeBeforeWithdrawal = (await bearerApi(hubPort, '/api/health', 'owner-token')).json?.mode;
  assert(await clickButton(page, '撤销 c-1'), '未找到撤销 c-1 按钮');
  await waitForText(page, '已撤销同意 c-1');
  await waitForText(page, '尚缺：microwave-doppler、rssi');
  // WU-279/D7: missing consent pauses monitoring; recording it again resumes where it paused.
  await waitForText(page, '方案所需的有效同意未齐备');
  const paused = await bearerApi(hubPort, '/api/health', 'owner-token');
  assert(paused.json?.mode === 'privacy', `撤销方案所需的同意后应进入隐私暂停，实际 ${paused.json?.mode}`);
  const refused = await bearerApi(hubPort, '/api/mode', 'owner-token', 'POST', { mode: 'care' });
  assert(refused.status === 409 && refused.json?.error === 'consent_required', `缺同意时切回模式应 409 consent_required，实际 ${refused.status} ${JSON.stringify(refused.json)}`);
  assert(await clickButton(page, '登记同意'), '未找到登记同意按钮（重新登记）');
  await waitForText(page, '已登记同意 c-2');
  await waitForText(page, '均已有有效同意');
  await waitFor(
    async () => (await bearerApi(hubPort, '/api/health', 'owner-token')).json?.mode === modeBeforeWithdrawal,
    '重新记录同意后恢复到暂停前的模式',
    15000,
  );
  // The pause stopped the running drill; start it again so the later delivery step has one to stop.
  const restarted = await bearerApi(hubPort, '/api/drill', 'owner-token', 'POST', { drillId: 'fall-living-room' });
  assert(restarted.status === 200, `恢复后重新开始演练失败：${restarted.status} ${JSON.stringify(restarted.json)}`);
  await waitFor(
    async () => (await bearerApi(hubPort, '/api/health', 'owner-token')).json?.drill?.id === 'fall-living-room',
    '演练重新开始',
    15000,
  );
  assert(await clickButton(page, '吊销 guest'), '未找到吊销 guest 按钮');
  await waitForText(page, '已吊销账号 guest，其令牌立即失效');
  await waitForText(page, '已吊销 ·');
  const guestStatus = await bearerApi(hubPort, '/api/consents', 'guest-token');
  assert(guestStatus.status === 401, `吊销后的 guest 令牌应返回 401，实际 ${guestStatus.status}`);

  setStep('回放选择与通知策略保存');
  await waitFor(async () => {
    const r = await bearerApi(hubPort, '/api/replay/runs', 'owner-token');
    return r.status === 200 && Array.isArray(r.json?.runs) && r.json.runs.length > 0 && (r.json.runs[0]?.durationS ?? 0) >= 6.5;
  }, '首条回放 run 时长达到 6.5s', 45000);
  await page.send('Page.navigate', { url: `http://127.0.0.1:${hubPort}/?token=owner-token` });
  await waitFor(() => page.evaluate(`(() => {
    const select = document.querySelector('select[aria-label="选择回放的演练"]');
    return Boolean(select && Array.from(select.options).some((o) => o.value.startsWith('run-')));
  })()`), '重新导航后回放面板直接列出 run', 30000);
  const selected = await selectFirstReplayRun(page);
  await seekReplayTo(page, 6);
  await waitForText(page, '回放中：以下为回放时刻的人员状态。');
  await waitForText(page, '回放中：以下为该时刻的告警记录，只读不可处置。');
  const localReplay = await page.evaluate(`(() => {
    const buttons = Array.from(document.querySelectorAll('button')).map((node) => (node.textContent || '').trim());
    const labels = Array.from(document.querySelectorAll('input')).map((node) => node.getAttribute('aria-label') || '');
    return { hasAckButton: buttons.includes('确认处置'), hasAckNote: labels.includes('处置备注') };
  })()`);
  assert(!localReplay.hasAckButton, '回放时不应显示“确认处置”按钮');
  assert(!localReplay.hasAckNote, '回放时不应显示处置备注输入框');
  await waitForText(page, '回放中：以下为回放帧之前的通知策略与投递记录快照（只读）；如需修改策略或检查升级，请先回到实时。');
  await waitForText(page, '回放中：以下为回放帧之前的通知投递记录（只读）。');
  const localReplayNotify = await page.evaluate(`(() => {
    const buttons = Array.from(document.querySelectorAll('button')).map((node) => (node.textContent || '').trim());
    return { hasSave: buttons.includes('保存通知策略'), hasCheck: buttons.includes('立即检查升级') };
  })()`);
  assert(!localReplayNotify.hasSave && !localReplayNotify.hasCheck, '回放时不应显示保存通知策略或立即检查升级按钮');
  assert(await clickButton(page, '回到实时'), '未找到回到实时按钮');
  await waitFor(() => page.evaluate(`Array.from(document.querySelectorAll('button')).some((node) => (node.textContent || '').trim() === '保存通知策略')`), '回到实时后保存通知策略按钮恢复');
  assert(await clickCheckboxByLabel(page, '免打扰（紧急不受限）'), '未找到免打扰复选框');
  assert(await clickButton(page, '保存通知策略'), '未找到保存通知策略按钮');
  await waitForText(page, '通知策略已保存');
  const notify = await bearerApi(hubPort, '/api/notifications', 'owner-token');
  assert(notify.json?.policy?.quietHours?.enabled === true, '通知免打扰策略未保存成功');

  setStep('通知高级 JSON 与立即检查升级');
  assert(await page.evaluate(`(() => {
    const summary = Array.from(document.querySelectorAll('summary')).find((node) => (node.textContent || '').includes('高级：完整策略 JSON'));
    if (!summary) return false;
    const details = summary.closest('details');
    if (details && !details.open) summary.click();
    return true;
  })()`), '未找到通知高级 JSON 折叠区');
  await waitFor(() => page.evaluate(`document.querySelector('details.remote[open] textarea[aria-label="通知策略 JSON"]') !== null`), '通知高级 JSON 展开');
  assert(await setField(page, '通知策略 JSON', '{bad'), '未找到通知策略 JSON 输入框');
  await delay(100);
  assert(await clickEnabledButton(page, '按 JSON 保存'), '未找到按 JSON 保存按钮');
  await waitForText(page, '策略 JSON 格式不正确');
  const draft = JSON.parse(JSON.stringify(notify.json.policy));
  draft.quietHours.start = '23:30';
  draft.quietHours.end = '06:30';
  assert(await setField(page, '通知策略 JSON', JSON.stringify(draft, null, 2)), '重填通知策略 JSON 失败');
  await delay(100);
  assert(await clickEnabledButton(page, '按 JSON 保存'), '未找到按 JSON 保存按钮');
  await waitFor(async () => {
    const state = await bearerApi(hubPort, '/api/notifications', 'owner-token');
    return state.json?.policy?.quietHours?.start === '23:30' && state.json?.policy?.quietHours?.end === '06:30';
  }, '高级 JSON 保存后 API 返回新免打扰时间');
  assert(await clickEnabledButton(page, '立即检查升级'), '未找到立即检查升级按钮');
  await waitFor(
    () => page.evaluate(`/没有到期的升级|已触发 \\d+ 级升级通知/.test(document.body.innerText)`),
    '立即检查升级提示',
  );

  setStep('账号面板在线新建与轮换令牌');
  await waitFor(() => page.evaluate(`document.querySelector('input[aria-label="新账号 id"]') !== null`), '新账号 id 输入框');
  assert(await setField(page, '新账号 id', 'aide'), '未找到新账号 id 输入框');
  assert(await setField(page, '新账号名称', '护理员'), '未找到新账号名称输入框');
  assert(await clickButton(page, '创建账号'), '未找到创建账号按钮');
  await waitForText(page, '已创建账号 aide');
  const firstToken = await page.evaluate(`document.querySelector('code[aria-label="一次性配对令牌"]')?.textContent || ''`);
  assert(/^[A-Za-z0-9_-]{43}$/.test(firstToken), '新建账号的一次性令牌未显示');
  assert((await httpCall(`http://127.0.0.1:${hubPort}/api/health`, { headers: { authorization: `Bearer ${firstToken}` } })).status === 200, '新账号令牌应可使用');
  assert(await clickButton(page, '我已保存'), '未找到“我已保存”按钮');
  assert(await clickButton(page, '轮换令牌 aide'), '未找到轮换令牌按钮');
  await waitForText(page, '已轮换账号 aide 的令牌');
  const secondToken = await waitFor(() => page.evaluate(`(() => {
    const code = document.querySelector('code[aria-label="一次性配对令牌"]');
    const text = code ? code.textContent || '' : '';
    return /^[A-Za-z0-9_-]{43}$/.test(text) && text !== ${JSON.stringify(firstToken)} ? text : '';
  })()`), '轮换后的新令牌');
  assert(secondToken !== firstToken, '轮换令牌后应显示新令牌');
  assert((await httpCall(`http://127.0.0.1:${hubPort}/api/health`, { headers: { authorization: `Bearer ${firstToken}` } })).status === 401, '旧令牌轮换后应失效');
  assert((await httpCall(`http://127.0.0.1:${hubPort}/api/health`, { headers: { authorization: `Bearer ${secondToken}` } })).status === 200, '新令牌应可使用');
  await waitForText(page, '护理员');
  await openAccountDetails(page, 'aide');
  assert(await clickButton(page, '启用动态验证码 aide'), '未找到启用动态验证码按钮');
  await waitForText(page, '已为 aide 启用动态验证码');
  const aideSecret = await waitFor(() => page.evaluate(`(() => {
    const code = document.querySelector('code[aria-label="一次性动态密钥"]');
    const text = code ? code.textContent || '' : '';
    return /^[A-Z2-7]{16,}$/.test(text) ? text : '';
  })()`), '一次性动态密钥');
  assert(aideSecret.length >= 16, '启用 TOTP 后应展示一次性动态密钥');
  assert(await clickButton(page, '我已保存'), '未找到“我已保存”按钮');
  assert((await bearerApi(hubPort, '/api/accounts', 'owner-token')).json?.accounts?.find((account) => account.id === 'aide')?.totpRequired === true, '启用 TOTP 后账号应要求动态验证码');
  assert((await httpCall(`http://127.0.0.1:${hubPort}/api/health`, { headers: { authorization: `Bearer ${secondToken}` } })).status === 401, '启用 TOTP 后令牌应需会话');
  await openAccountDetails(page, 'aide');
  assert(await clickButton(page, '关闭动态验证码 aide'), '未找到关闭动态验证码按钮');
  await waitForText(page, '已关闭 aide 的动态验证码');
  assert((await bearerApi(hubPort, '/api/accounts', 'owner-token')).json?.accounts?.find((account) => account.id === 'aide')?.totpRequired === false, '关闭 TOTP 后账号不应要求动态验证码');
  assert((await httpCall(`http://127.0.0.1:${hubPort}/api/health`, { headers: { authorization: `Bearer ${secondToken}` } })).status === 200, '关闭 TOTP 后令牌应恢复直接可用');
  const localErrors = await page.evaluate('window.__hearthErrors || []');
  assert(localErrors.length === 0, `本地页面控制台有错误：${localErrors.join(' | ')}`);
  return { selected };
}

export async function runCaregiver({ page, hubPort, setStep }) {
  setStep('caregiver 只读与无账号面板');
  await page.send('Page.navigate', { url: `http://127.0.0.1:${hubPort}/?token=care-token` });
  await waitForText(page, '知情同意');
  await waitForText(page, '只读：仅所有者可登记或撤销同意。');
  const caregiverView = await page.evaluate(`(() => {
    const buttons = Array.from(document.querySelectorAll('button')).map((node) => (node.textContent || '').trim());
    return {
      texts: document.body.innerText,
      hasGrant: buttons.includes('登记同意'),
      hasRevokeAccount: buttons.some((text) => text.startsWith('吊销 ')),
    };
  })()`);
  assert(!caregiverView.hasGrant, 'caregiver 不应看到登记同意按钮');
  assert(!caregiverView.hasRevokeAccount, 'caregiver 不应看到吊销账号按钮');
  assert(!caregiverView.texts.includes('账号与访问'), 'caregiver 不应看到账号与访问面板');
}

export async function runTotpLockout({ page, hubPort, setStep }) {
  setStep('TOTP 错误验证码与锁定提示');
  await page.send('Page.navigate', { url: `http://127.0.0.1:${hubPort}/?token=guard-token` });
  await waitFor(() => page.evaluate(`document.querySelector('input[aria-label="动态验证码"]') !== null`), 'TOTP 登录表单');
  const guardNow = Date.now();
  const validGuardCodes = new Set([-30_000, 0, 30_000].map((delta) => totpCode('JBSWY3DPEHPK3PXP', guardNow + delta)));
  const wrongGuardCode = ['000000', '111111', '222222'].find((code) => !validGuardCodes.has(code)) ?? '999999';
  assert(await setField(page, '动态验证码', wrongGuardCode), '未找到动态验证码输入框');
  assert(await clickButton(page, '重新连接'), '未找到重新连接按钮');
  await waitForText(page, '动态验证码不正确或已过期');
  for (let attempt = 0; attempt < 4; attempt++) {
    const bad = await httpCall(`http://127.0.0.1:${hubPort}/api/session`, {
      method: 'POST', json: { token: 'guard-token', code: wrongGuardCode },
    });
    assert(bad.status === 401, `第 ${attempt + 2} 次错误验证码应返回 401，实际 ${bad.status}`);
  }
  const lockedLogin = await httpCall(`http://127.0.0.1:${hubPort}/api/session`, {
    method: 'POST', json: { token: 'guard-token', code: totpCode('JBSWY3DPEHPK3PXP', Date.now()) },
  });
  assert(lockedLogin.status === 429 && lockedLogin.json?.error === 'locked', `锁定后登录应返回 429 locked，实际 ${lockedLogin.status}`);
  await page.send('Page.navigate', { url: `http://127.0.0.1:${hubPort}/?token=guard-token` });
  await waitForText(page, '尝试过于频繁');
  await waitForText(page, '秒后再试');
  const guardErrors = await page.evaluate('window.__hearthErrors || []');
  assert(guardErrors.length === 0, `TOTP 错误/锁定页面控制台有错误：${guardErrors.join(' | ')}`);
}

export async function runTotpLogin({ page, hubPort, setStep }) {
  setStep('TOTP 账号登录与会话令牌');
  await page.send('Page.navigate', { url: `http://127.0.0.1:${hubPort}/?token=totp-token` });
  await waitFor(() => page.evaluate(`document.querySelector('input[aria-label="动态验证码"]') !== null`), 'TOTP 登录表单');
  assert(await setField(page, '动态验证码', totpCode('JBSWY3DPEHPK3PXP', Date.now())), '未找到动态验证码输入框');
  assert(await clickButton(page, '重新连接'), '未找到重新连接按钮');
  await waitForText(page, '账号与访问');
  await waitForText(page, '知情同意');
  await waitForText(page, '双因素房主');
  await waitForText(page, '所有者');
  await delay(200);
  const totpErrors = await page.evaluate('window.__hearthErrors || []');
  assert(totpErrors.length === 0, `TOTP 登录页面控制台有错误：${totpErrors.join(' | ')}`);
}

export async function runWebhookKeyRotation({ page, hubPort, setStep }) {
  setStep('Webhook 签名密钥轮换界面与历史');
  await waitForText(page, 'Webhook 签名密钥：未配置');
  assert(await setField(page, '新的 Webhook 签名密钥', 'e2e-old-secret'), '未找到新的 Webhook 签名密钥输入框');
  assert(await setField(page, 'Webhook 密钥标识', 'e2e-k1'), '未找到 Webhook 密钥标识输入框');
  assert(await clickEnabledButton(page, '轮换 Webhook 密钥'), '未找到轮换 Webhook 密钥按钮');
  await waitForText(page, 'Webhook 签名密钥已轮换（标识 e2e-k1）');
  await waitForText(page, 'Webhook 签名密钥：已配置（标识 e2e-k1');
  await waitForText(page, '密钥轮换历史（1 条）');
  const firstKey = await bearerApi(hubPort, '/api/notifications/webhook-key', 'owner-token');
  assert(firstKey.json?.configured === true && firstKey.json?.keyId === 'e2e-k1', `首次轮换后密钥元数据不符：${JSON.stringify(firstKey.json)}`);
  assert(firstKey.json?.previousConfigured === undefined, '首次配置不应有上一代密钥');
  assert(!JSON.stringify(firstKey.json).includes('e2e-old-secret'), '密钥元数据不应返回密钥');

  assert(await setField(page, '新的 Webhook 签名密钥', 'e2e-new-secret'), '未找到新的 Webhook 签名密钥输入框');
  assert(await setField(page, 'Webhook 密钥标识', 'e2e-k2'), '未找到 Webhook 密钥标识输入框');
  assert(await clickEnabledButton(page, '轮换 Webhook 密钥'), '未找到轮换 Webhook 密钥按钮');
  await waitForText(page, 'Webhook 签名密钥已轮换（标识 e2e-k2）');
  await waitForText(page, 'Webhook 签名密钥：已配置（标识 e2e-k2');
  await waitForText(page, '过渡期双签中（旧标识 e2e-k1）');
  await waitForText(page, '密钥轮换历史（2 条）');
  const historyText = await page.evaluate(`(() => {
    const details = Array.from(document.querySelectorAll('details')).find((node) => (node.querySelector('summary')?.textContent || '').includes('密钥轮换历史'));
    if (!details) return '';
    details.open = true;
    return details.textContent || '';
  })()`);
  assert(historyText.includes('标识：e2e-k2') && historyText.includes('标识：e2e-k1'), '密钥轮换历史应列出两次密钥标识');
  const secondKey = await bearerApi(hubPort, '/api/notifications/webhook-key', 'owner-token');
  assert(secondKey.json?.keyId === 'e2e-k2' && secondKey.json?.previousConfigured === true && secondKey.json?.previousKeyId === 'e2e-k1', `二次轮换后密钥元数据不符：${JSON.stringify(secondKey.json)}`);
  assert(!JSON.stringify(secondKey.json).includes('e2e-new-secret') && !JSON.stringify(secondKey.json).includes('e2e-old-secret'), '密钥元数据不应返回密钥');

  assert(await clickEnabledButton(page, '轮换 Webhook 密钥'), '未找到轮换 Webhook 密钥按钮');
  await waitForText(page, 'Webhook 签名密钥不能为空');
  const keyErrors = await page.evaluate('window.__hearthErrors || []');
  assert(keyErrors.length === 0, `Webhook 密钥页面控制台有错误：${keyErrors.join(' | ')}`);
}

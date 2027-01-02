// Webhook policy allowlist, delivery receipt, dead-letter and policy history browser E2E scenarios (WU-079/WU-082):
// starts a tiny local webhook receiver, configures a webhook channel plus policy-level allowlist, edits the
// allowlist in the UI, asserts the delivered receipt, then exercises a failing target to cover the failure receipt,
// dead-letter replay cap, successful replay, deletion and folded policy history on the notification panel.

import { createServer } from 'node:http';
import { httpCall } from '../cdp.mjs';
import {
  assert, bearerApi, clickButton, setField, waitFor, waitForText,
} from '../smoke-helpers.mjs';

export async function runWebhookPolicyAndReceipt({ page, hubPort, setStep, services }) {
  setStep('Webhook 策略级白名单与回执面板');
  const receiverState = { fail: true };
  services.webhookState = receiverState;
  const receiver = createServer((req, res) => {
    req.resume();
    const isFailPath = (req.url ?? '').startsWith('/fail');
    if (isFailPath && receiverState.fail) {
      res.writeHead(500, { 'content-type': 'text/plain; charset=utf-8' });
      res.end('e2e-fail');
      return;
    }
    res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8' });
    res.end(isFailPath ? 'e2e-replayed-ok' : 'e2e-receipt-ok');
  });
  await new Promise((resolve, reject) => {
    receiver.once('error', reject);
    receiver.listen(0, '127.0.0.1', () => resolve());
  });
  services.webhookServer = receiver;
  const address = receiver.address();
  const webhookPort = typeof address === 'object' && address !== null ? address.port : 0;
  assert(webhookPort > 0, '本地 Webhook 接收器未获得端口');
  services.webhookPort = webhookPort;

  const auth = { authorization: 'Bearer owner-token' };
  const policy = await httpCall(`http://127.0.0.1:${hubPort}/api/notifications/policy`, {
    method: 'POST',
    headers: auth,
    json: {
      channels: [
        { id: 'in-app', kind: 'in_app', enabled: true, minSeverity: 'info' },
        { id: 'system-push', kind: 'system_push', enabled: true, minSeverity: 'severe' },
        { id: 'hook', kind: 'webhook', enabled: true, minSeverity: 'warning', target: `http://127.0.0.1:${webhookPort}/hook` },
      ],
      webhookAllowedHosts: ['127.0.0.1'],
      quietHours: { enabled: false },
    },
  });
  assert(policy.status === 200, `更新 Webhook 策略失败：${policy.status} ${JSON.stringify(policy.json)}`);

  await page.send('Page.navigate', { url: `http://127.0.0.1:${hubPort}/?token=owner-token` });
  await waitFor(
    async () => (await page.evaluate(`document.querySelector('input[aria-label="Webhook 允许主机"]')?.value || ''`)) === '127.0.0.1',
    'Webhook 允许主机输入框显示 127.0.0.1',
  );
  await waitForText(page, '保存通知策略');
  assert(await setField(page, 'Webhook 允许主机', '127.0.0.1, hooks.example.com'), '未找到 Webhook 允许主机输入框');
  assert(await clickButton(page, '保存通知策略'), '未找到保存通知策略按钮');
  await waitForText(page, '通知策略已保存');
  const saved = await bearerApi(hubPort, '/api/notifications', 'owner-token');
  assert(
    JSON.stringify(saved.json?.policy?.webhookAllowedHosts) === JSON.stringify(['127.0.0.1', 'hooks.example.com']),
    `策略级白名单保存不符：${JSON.stringify(saved.json?.policy?.webhookAllowedHosts)}`,
  );

  const ingested = await httpCall(`http://127.0.0.1:${hubPort}/api/alerts/ingest`, {
    method: 'POST',
    headers: auth,
    json: {
      events: [{
        id: 'intrusion:e2e-receipt', type: 'intrusion', severity: 'severe', phase: 'raised', t: 20, trackId: 2,
        pos: [5, 5], roomId: 'kitchen', message: '真实观察到的闯入', evidence: ['外部传感器观察'], modalities: ['rf'],
      }],
    },
  });
  assert(ingested.status === 200, `注入闯入告警失败：${ingested.status}`);
  const alertId = ingested.json?.alerts?.[0]?.id ?? 'intrusion:e2e-receipt';
  await waitForText(page, '真实观察到的闯入', 15000);
  await waitForText(page, '回执：e2e-receipt-ok', 30000);
  const state = await bearerApi(hubPort, '/api/notifications', 'owner-token');
  const receiptRow = (state.json?.deliveries ?? []).find((item) => item.alertId === alertId && item.channelId === 'hook');
  assert(
    receiptRow?.outcome === 'delivered' && receiptRow?.responseStatus === 200 && receiptRow?.responseBody === 'e2e-receipt-ok',
    `Webhook 回执记录不符：${JSON.stringify(receiptRow)}`,
  );
  const errors = await page.evaluate('window.__hearthErrors || []');
  assert(errors.length === 0, `Webhook 白名单/回执页面控制台有错误：${errors.join(' | ')}`);
}

const ingestAlert = async (hubPort, alertId, message, trackId, type, t, pos, roomId) => {
  const response = await httpCall(`http://127.0.0.1:${hubPort}/api/alerts/ingest`, {
    method: 'POST',
    headers: { authorization: 'Bearer owner-token' },
    json: {
      events: [{
        id: alertId, type, severity: 'severe', phase: 'raised', t, trackId, pos, roomId,
        message, evidence: ['外部传感器观察'], modalities: ['rf'],
      }],
    },
  });
  assert(response.status === 200, `注入告警失败（${alertId}）：${response.status}`);
  const changed = response.json?.alerts?.[0];
  assert(changed && changed.suppressed !== true, `注入告警被 twin 抑制（${alertId}）：${JSON.stringify(changed)}`);
  return changed.id ?? alertId;
};

const readDeadLetters = async (hubPort) => {
  const response = await bearerApi(hubPort, '/api/notifications/dead-letters', 'owner-token');
  assert(response.status === 200, `读取死信失败：${response.status}`);
  return response.json ?? { deadLetters: [] };
};

const findDeadLetter = (payload, alertId) => (payload.deadLetters ?? []).find((item) => item.alertId === alertId && item.channelId === 'hook');

const deadLetterLabel = (action, id) => `${action}死信 ${id}`;

const waitForDeadLetterButton = (page, label, timeoutMs = 30000) => waitFor(
  () => page.evaluate(`Array.from(document.querySelectorAll('button')).some((node) => node.getAttribute('aria-label') === ${JSON.stringify(label)})`),
  `死信按钮出现：${label}`,
  timeoutMs,
);

const waitForDeadLetterButtonGone = (page, label, timeoutMs = 30000) => waitFor(
  () => page.evaluate(`!Array.from(document.querySelectorAll('button')).some((node) => node.getAttribute('aria-label') === ${JSON.stringify(label)})`),
  `死信按钮消失：${label}`,
  timeoutMs,
);

const clickDeadLetterButton = async (page, label) => {
  await waitFor(
    () => page.evaluate(`(() => {
      const button = Array.from(document.querySelectorAll('button')).find((node) => node.getAttribute('aria-label') === ${JSON.stringify(label)});
      return Boolean(button && !button.disabled);
    })()`),
    `死信按钮可用：${label}`,
  );
  const clicked = await page.evaluate(`(() => {
    const button = Array.from(document.querySelectorAll('button')).find((node) => node.getAttribute('aria-label') === ${JSON.stringify(label)});
    if (!button) return false;
    button.click();
    return true;
  })()`);
  assert(clicked, `未找到死信按钮：${label}`);
};

export async function runWebhookDeadLetterAndHistory({ page, hubPort, setStep, services }) {
  setStep('通知策略历史与 Webhook 死信面板');
  const state = services.webhookState;
  const webhookPort = services.webhookPort;
  assert(state !== undefined && typeof webhookPort === 'number', 'Webhook 本地接收器未就绪');

  await waitFor(
    () => page.evaluate(`(() => {
      const details = Array.from(document.querySelectorAll('details'))
        .find((node) => (node.querySelector('summary')?.textContent || '').includes('策略修改历史'));
      if (!details) return false;
      details.open = true;
      return (details.textContent || '').includes('Webhook 白名单 127.0.0.1, hooks.example.com');
    })()`),
    '策略修改历史折叠显示最新白名单',
    30000,
  );

  const policy = await httpCall(`http://127.0.0.1:${hubPort}/api/notifications/policy`, {
    method: 'POST',
    headers: { authorization: 'Bearer owner-token' },
    json: {
      channels: [
        { id: 'in-app', kind: 'in_app', enabled: true, minSeverity: 'info' },
        { id: 'system-push', kind: 'system_push', enabled: true, minSeverity: 'severe' },
        { id: 'hook', kind: 'webhook', enabled: true, minSeverity: 'warning', target: `http://127.0.0.1:${webhookPort}/fail` },
      ],
      webhookAllowedHosts: ['127.0.0.1', 'hooks.example.com'],
      quietHours: { enabled: false },
    },
  });
  assert(policy.status === 200, `切换 Webhook 失败目标失败：${policy.status} ${JSON.stringify(policy.json)}`);

  const deadAlertId = await ingestAlert(hubPort, 'intrusion:e2e-dead', '真实观察到的闯入失败', 3, 'intrusion', 60, [8, 8], 'bedroom');
  await waitFor(async () => {
    const response = await bearerApi(hubPort, '/api/notifications', 'owner-token');
    return (response.json?.deliveries ?? []).some((item) => item.alertId === deadAlertId && item.channelId === 'hook'
      && item.outcome === 'failed' && item.responseStatus === 500 && item.responseBody === 'e2e-fail');
  }, 'Webhook 失败投递记录写入');
  await waitForText(page, '回执：e2e-fail', 30000);
  await waitForText(page, 'HTTP 500', 15000);
  const deadEntry = await waitFor(async () => {
    const payload = await readDeadLetters(hubPort);
    const entry = findDeadLetter(payload, deadAlertId);
    return entry && entry.attempts === 1 && entry.replayCount === 0 && entry.maxReplays === 3
      && entry.responseStatus === 500 && entry.responseBody === 'e2e-fail' ? entry : undefined;
  }, '死信队列记录写入');
  const deadId = deadEntry.id;
  assert(typeof deadId === 'string' && deadId.length > 0, `死信 id 不合法：${JSON.stringify(deadId)}`);
  const replayLabel = deadLetterLabel('重放', deadId);
  await waitForDeadLetterButton(page, replayLabel);

  for (let attempt = 1; attempt <= 3; attempt += 1) {
    await clickDeadLetterButton(page, replayLabel);
    await waitFor(async () => {
      const payload = await readDeadLetters(hubPort);
      const entry = (payload.deadLetters ?? []).find((item) => item.id === deadId);
      return entry && entry.replayCount === attempt;
    }, `死信重放次数达到 ${attempt}`);
    await waitForText(page, `已重放 ${attempt} 次`, 30000);
    await waitForText(page, '死信重放仍失败，已重新进入死信队列', 30000);
  }
  await waitForText(page, '已达重放上限（3 次）', 30000);
  const replayDisabled = await page.evaluate(`(() => {
    const button = Array.from(document.querySelectorAll('button')).find((node) => node.getAttribute('aria-label') === ${JSON.stringify(replayLabel)});
    return Boolean(button && button.disabled);
  })()`);
  assert(replayDisabled, '达到重放上限后死信重放按钮应禁用');

  const redeliverAlertId = await ingestAlert(hubPort, 'intrusion:e2e-redeliver', '真实观察到的闯入重放成功', 4, 'stranger', 80, [7, 7], 'living');
  const redeliverEntry = await waitFor(async () => {
    const payload = await readDeadLetters(hubPort);
    const entry = findDeadLetter(payload, redeliverAlertId);
    return entry && entry.responseStatus === 500 ? entry : undefined;
  }, '第二条死信记录写入');
  const redeliverId = redeliverEntry.id;
  const redeliverLabel = deadLetterLabel('重放', redeliverId);
  await waitForDeadLetterButton(page, redeliverLabel);
  state.fail = false;
  await clickDeadLetterButton(page, redeliverLabel);
  await waitForText(page, '死信已重放并送达', 30000);
  await waitFor(async () => {
    const response = await bearerApi(hubPort, '/api/notifications', 'owner-token');
    return (response.json?.deliveries ?? []).some((item) => item.alertId === redeliverAlertId && item.channelId === 'hook'
      && item.outcome === 'delivered' && item.responseStatus === 200 && item.responseBody === 'e2e-replayed-ok');
  }, 'Webhook 成功重放投递记录写入');
  await waitFor(async () => {
    const payload = await readDeadLetters(hubPort);
    return !(payload.deadLetters ?? []).some((item) => item.id === redeliverId);
  }, '成功重放后死信移除');
  await waitForDeadLetterButtonGone(page, redeliverLabel);

  state.fail = true;
  const deleteAlertId = await ingestAlert(hubPort, 'intrusion:e2e-delete', '真实观察到的闯入删除死信', 5, 'immobility', 100, [9, 9], 'kitchen');
  const deleteEntry = await waitFor(async () => {
    const payload = await readDeadLetters(hubPort);
    const entry = findDeadLetter(payload, deleteAlertId);
    return entry && entry.responseStatus === 500 ? entry : undefined;
  }, '第三条死信记录写入');
  const deleteId = deleteEntry.id;
  const deleteLabel = deadLetterLabel('删除', deleteId);
  await waitForDeadLetterButton(page, deleteLabel);
  await clickDeadLetterButton(page, deleteLabel);
  await waitForText(page, '死信已删除', 30000);
  await waitFor(async () => {
    const payload = await readDeadLetters(hubPort);
    return !(payload.deadLetters ?? []).some((item) => item.id === deleteId);
  }, '删除后死信移除');
  await waitForDeadLetterButtonGone(page, deleteLabel);
  const finalPayload = await readDeadLetters(hubPort);
  assert(
    (finalPayload.deadLetters ?? []).some((item) => item.id === deadId)
      && !(finalPayload.deadLetters ?? []).some((item) => item.id === redeliverId || item.id === deleteId),
    `最终死信列表不符：${JSON.stringify((finalPayload.deadLetters ?? []).map((item) => [item.alertId, item.replayCount]))}`,
  );
  const errors = await page.evaluate('window.__hearthErrors || []');
  assert(errors.length === 0, `通知策略历史/死信面板页面控制台有错误：${errors.join(' | ')}`);
}

export async function runWebhookRestrictions({ page, hubPort, setStep, services }) {
  setStep('Webhook 白名单拒绝与非 owner 只读');
  const webhookPort = services.webhookPort;
  assert(typeof webhookPort === 'number', 'Webhook 本地接收器未就绪');
  const deniedDetail = 'webhook 目标不在策略允许的域名列表中';
  const deniedAlertId = await ingestAlert(hubPort, 'fall:e2e-denied', '真实观察到的白名单拒绝', 6, 'fall', 140, [3, 3], 'living');
  const deniedDead = await waitFor(async () => {
    const payload = await readDeadLetters(hubPort);
    const entry = findDeadLetter(payload, deniedAlertId);
    return entry && entry.replayCount === 0 && entry.responseStatus === 500 && entry.responseBody === 'e2e-fail' ? entry : undefined;
  }, '白名单拒绝测试死信写入');
  const deniedDeadId = deniedDead.id;
  const deadBeforeReplay = (await readDeadLetters(hubPort)).deadLetters ?? [];
  assert(deadBeforeReplay.some((item) => item.id === deniedDeadId), '新死信应在列表中');

  const policy = await httpCall(`http://127.0.0.1:${hubPort}/api/notifications/policy`, {
    method: 'POST',
    headers: { authorization: 'Bearer owner-token' },
    json: {
      channels: [
        { id: 'in-app', kind: 'in_app', enabled: true, minSeverity: 'info' },
        { id: 'system-push', kind: 'system_push', enabled: true, minSeverity: 'severe' },
      ],
      webhookAllowedHosts: ['hooks.example.com'],
      quietHours: { enabled: false },
    },
  });
  assert(policy.status === 200, `收紧白名单策略失败：${policy.status} ${JSON.stringify(policy.json)}`);
  const replay = await httpCall(`http://127.0.0.1:${hubPort}/api/notifications/dead-letters/${encodeURIComponent(deniedDeadId)}/replay`, {
    method: 'POST',
    headers: { authorization: 'Bearer owner-token' },
    json: {},
  });
  assert(replay.status === 200 && replay.json?.delivered === false, `白名单拒绝重放应返回 delivered:false：${replay.status} ${JSON.stringify(replay.json)}`);
  await waitFor(async () => {
    const response = await bearerApi(hubPort, '/api/notifications', 'owner-token');
    const rows = (response.json?.deliveries ?? []).filter((item) => item.alertId === deniedAlertId && item.channelId === 'hook');
    const last = rows.at(-1);
    return rows.length >= 2 && last?.outcome === 'failed' && last?.detail === deniedDetail && last?.responseStatus === undefined;
  }, '白名单拒绝重放投递记录写入', 15000);
  const afterReplay = (await readDeadLetters(hubPort)).deadLetters ?? [];
  assert(afterReplay.length === deadBeforeReplay.length, `白名单拒绝重放不应移除死信：${deadBeforeReplay.length} → ${afterReplay.length}`);
  const requeued = afterReplay.find((item) => item.id === deniedDeadId);
  assert(
    requeued?.replayCount === 1 && requeued?.detail === deniedDetail && requeued?.responseStatus === undefined,
    `白名单拒绝重放后死信状态不符：${JSON.stringify(requeued)}`,
  );
  await waitForText(page, deniedDetail, 30000);

  const deniedWrite = await httpCall(`http://127.0.0.1:${hubPort}/api/notifications/policy`, {
    method: 'POST',
    headers: { authorization: 'Bearer care-token' },
    json: { quietHours: { enabled: true } },
  });
  assert(deniedWrite.status === 403, `caregiver 直接写入策略应 403，实际 ${deniedWrite.status}`);

  await page.send('Page.navigate', { url: `http://127.0.0.1:${hubPort}/?token=care-token` });
  await waitForText(page, '只读：仅所有者可修改通知策略或立即检查升级。');
  await waitForText(page, 'Webhook 签名密钥：已配置');
  await waitForText(page, '第 1 / 1 页（共 2 条，每页 10 条）');
  await waitForText(page, '已达重放上限（3 次）');
  await waitForText(page, '已重放 1 次');
  await waitForText(page, deniedDetail);
  // WU-282: the response snippet is the owner's to read; a caregiver sees the dead letter without its receipt.
  const caregiverText = await page.evaluate('document.body.innerText');
  assert(!String(caregiverText).includes('e2e-fail'), '非所有者不应看到 Webhook 回执片段');
  const view = await page.evaluate(`(() => {
    const byLabel = (label) => document.querySelector('[aria-label="' + label + '"]');
    const buttons = Array.from(document.querySelectorAll('button')).map((node) => ({
      text: (node.textContent || '').trim(),
      aria: node.getAttribute('aria-label') || '',
    }));
    const hostInput = byLabel('Webhook 允许主机');
    const severity = byLabel('in-app 最低级别');
    const summaries = Array.from(document.querySelectorAll('summary')).map((node) => (node.textContent || ''));
    return {
      hostDisabled: Boolean(hostInput && hostInput.disabled),
      hostValue: hostInput ? hostInput.value : '',
      severityDisabled: Boolean(severity && severity.disabled),
      keyInput: Boolean(byLabel('新的 Webhook 签名密钥')),
      jsonSave: buttons.some((button) => button.text === '按 JSON 保存'),
      savePolicy: buttons.some((button) => button.text === '保存通知策略'),
      checkEscalation: buttons.some((button) => button.text === '立即检查升级'),
      rotateKey: buttons.some((button) => button.text === '轮换 Webhook 密钥'),
      deadReplay: buttons.some((button) => button.aria.startsWith('重放死信 ')),
      deadRemove: buttons.some((button) => button.aria.startsWith('删除死信 ')),
      historySummary: summaries.some((text) => text.includes('策略修改历史')),
      keyHistorySummary: summaries.some((text) => text.includes('密钥轮换历史')),
    };
  })()`);
  assert(view.hostDisabled && view.hostValue === 'hooks.example.com', `非 owner 白名单输入应为禁用且显示当前策略：${JSON.stringify(view)}`);
  assert(view.severityDisabled, `非 owner 渠道级别选择应为禁用：${JSON.stringify(view)}`);
  assert(!view.keyInput && !view.jsonSave && !view.savePolicy && !view.checkEscalation && !view.rotateKey, `非 owner 不应看到策略/密钥写操作：${JSON.stringify(view)}`);
  assert(!view.deadReplay && !view.deadRemove, `非 owner 不应看到死信写操作按钮：${JSON.stringify(view)}`);
  assert(view.historySummary && view.keyHistorySummary, `非 owner 应仍可查看策略/密钥历史：${JSON.stringify(view)}`);
  const errors = await page.evaluate('window.__hearthErrors || []');
  assert(errors.length === 0, `白名单拒绝/非 owner 只读页面控制台有错误：${errors.join(' | ')}`);
}

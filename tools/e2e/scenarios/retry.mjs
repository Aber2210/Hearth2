// Webhook timeout retry browser E2E scenario (WU-092): starts a dedicated hub with one retry and a tiny local
// receiver whose first /hang request never answers (5 s fetch timeout, retry then 200) and whose /fail always
// returns 500; verifies timeout retry success, retry-exhausted dead letter attempts and the notification panel.

import { createServer } from 'node:http';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { freePort } from '../cdp.mjs';
import { assert, bearerApi, startNode, waitFor, waitForText } from '../smoke-helpers.mjs';
import { ensureE2eConsents } from '../consent-bootstrap.mjs';

const hubArgs = (port, dataDir, accountsPath) => [
  'apps/hub/src/main.ts', '--port', String(port), '--host', '127.0.0.1',
  '--accounts', accountsPath, '--data', dataDir, '--drill', 'none',
  '--notify-allow-private-webhooks', '--notify-webhook-retries', '1', '--notify-webhook-retry-delay-ms', '50',
];

const startHub = async (port, dataDir, accountsPath) => {
  const hub = startNode(hubArgs(port, dataDir, accountsPath), 'retry-hub');
  await waitFor(
    () => hub.out.includes('Hearth 网关已启动') || hub.err.includes('网关启动失败'),
    '重试场景网关启动',
    120000,
  );
  assert(!hub.err.includes('网关启动失败'), `重试场景网关启动失败：${hub.err.trim().slice(-500)}`);
  await waitFor(async () => {
    const health = await bearerApi(port, '/api/health', 'owner-token');
    return health.status === 200;
  }, '重试场景网关 /api/health 就绪', 120000);
  await ensureE2eConsents(port, 'owner-token');
  return hub;
};

const ingestAlert = async (port, alertId, message, trackId, type, t, pos, roomId) => {
  const response = await bearerApi(port, '/api/alerts/ingest', 'owner-token', 'POST', {
    events: [{
      id: alertId, type, severity: 'severe', phase: 'raised', t, trackId, pos, roomId,
      message, evidence: ['外部传感器观察'], modalities: ['rf'],
    }],
  });
  assert(response.status === 200, `重试场景注入告警失败（${alertId}）：${response.status}`);
  const changed = response.json?.alerts?.[0];
  assert(changed && changed.suppressed !== true, `重试场景注入告警被 twin 抑制（${alertId}）：${JSON.stringify(changed)}`);
  return changed.id ?? alertId;
};

export async function runWebhookRetry({ page, tmp, accountsPath, setStep, services }) {
  setStep('Webhook 网络超时重试与重试耗尽');
  const receiverState = { hangSeen: false, failHits: 0 };
  const receiver = createServer((req, res) => {
    req.resume();
    const path = req.url ?? '';
    if (path.startsWith('/hang')) {
      if (!receiverState.hangSeen) {
        receiverState.hangSeen = true;
        return;
      }
      res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8' });
      res.end('e2e-timeout-ok');
      return;
    }
    receiverState.failHits += 1;
    res.writeHead(500, { 'content-type': 'text/plain; charset=utf-8' });
    res.end('e2e-retry-fail');
  });
  await new Promise((resolve, reject) => {
    receiver.once('error', reject);
    receiver.listen(0, '127.0.0.1', () => resolve());
  });
  services.retryServer = receiver;
  const address = receiver.address();
  const receiverPort = typeof address === 'object' && address !== null ? address.port : 0;
  assert(receiverPort > 0, '重试场景接收器未获得端口');

  const port = await freePort();
  const dataDir = join(tmp, 'retry-data');
  mkdirSync(dataDir, { recursive: true });
  services.retryHub = await startHub(port, dataDir, accountsPath);

  const policy = (target) => bearerApi(port, '/api/notifications/policy', 'owner-token', 'POST', {
    channels: [
      { id: 'in-app', kind: 'in_app', enabled: true, minSeverity: 'info' },
      { id: 'system-push', kind: 'system_push', enabled: true, minSeverity: 'severe' },
      { id: 'hook', kind: 'webhook', enabled: true, minSeverity: 'warning', target },
    ],
    webhookAllowedHosts: ['127.0.0.1'],
    quietHours: { enabled: false },
  });
  const hookRows = async (alertId) => {
    const response = await bearerApi(port, '/api/notifications', 'owner-token');
    return (response.json?.deliveries ?? []).filter((item) => item.alertId === alertId && item.channelId === 'hook');
  };

  const hangPolicy = await policy(`http://127.0.0.1:${receiverPort}/hang`);
  assert(hangPolicy.status === 200, `设置超时目标策略失败：${hangPolicy.status} ${JSON.stringify(hangPolicy.json)}`);
  const timeoutAlertId = await ingestAlert(
    port, 'apnea:e2e-retry', '真实观察到的呼吸暂停重试', 8, 'apnea', 180, [1, 1], 'bedroom',
  );
  await waitFor(async () => {
    const rows = await hookRows(timeoutAlertId);
    const first = rows.filter((row) => row.attempt === 1);
    const second = rows.filter((row) => row.attempt === 2);
    return first.length === 1 && first[0].outcome === 'failed' && first[0].responseStatus === undefined
      && second.length === 1 && second[0].outcome === 'delivered' && second[0].responseStatus === 200
      && second[0].responseBody === 'e2e-timeout-ok' ? rows : undefined;
  }, '超时重试后投递记录写入', 30000);
  const deadAfterTimeout = await bearerApi(port, '/api/notifications/dead-letters', 'owner-token');
  assert(
    (deadAfterTimeout.json?.deadLetters ?? []).length === 0,
    `超时重试成功不应产生死信：${JSON.stringify(deadAfterTimeout.json?.deadLetters)}`,
  );

  await page.send('Page.navigate', { url: `http://127.0.0.1:${port}/?token=owner-token` });
  await waitForText(page, '网关在线', 30000);
  await waitForText(page, '通知与升级');
  await waitForText(page, '第 2 次尝试', 30000);
  await waitForText(page, '回执：e2e-timeout-ok', 30000);

  const failPolicy = await policy(`http://127.0.0.1:${receiverPort}/fail`);
  assert(failPolicy.status === 200, `设置失败目标策略失败：${failPolicy.status} ${JSON.stringify(failPolicy.json)}`);
  const failAlertId = await ingestAlert(
    port, 'bradypnea:e2e-retry-exhaust', '真实观察到的呼吸过缓重试耗尽', 9, 'bradypnea', 200, [4, 4], 'kitchen',
  );
  await waitFor(async () => {
    const rows = await hookRows(failAlertId);
    const attempts = rows.map((row) => row.attempt).sort((a, b) => a - b);
    return rows.length === 2 && attempts[0] === 1 && attempts[1] === 2
      && rows.every((row) => row.outcome === 'failed' && row.responseStatus === 500 && row.responseBody === 'e2e-retry-fail')
      ? rows : undefined;
  }, '重试耗尽写入两次失败投递', 20000);
  const deadEntry = await waitFor(async () => {
    const response = await bearerApi(port, '/api/notifications/dead-letters', 'owner-token');
    return (response.json?.deadLetters ?? []).find((item) => item.alertId === failAlertId && item.channelId === 'hook'
      && item.attempts === 2 && item.lastAttempt === 2 && item.replayCount === 0 && item.maxReplays === 3
      && item.responseStatus === 500 && item.responseBody === 'e2e-retry-fail');
  }, '重试耗尽死信写入', 15000);
  assert(typeof deadEntry.id === 'string' && deadEntry.id.length > 0, `重试耗尽死信 id 不合法：${JSON.stringify(deadEntry.id)}`);
  assert(receiverState.hangSeen && receiverState.failHits === 2, `接收器命中次数不符：${JSON.stringify(receiverState)}`);
  await waitForText(page, '回执：e2e-retry-fail', 30000);
  await waitForText(page, '共 2 次尝试', 30000);
  await waitForText(page, '第 1 / 1 页（共 1 条，每页 10 条）', 30000);
  const errors = await page.evaluate('window.__hearthErrors || []');
  assert(errors.length === 0, `超时重试场景页面控制台有错误：${errors.join(' | ')}`);
}

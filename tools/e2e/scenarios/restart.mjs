// Restart persistence browser E2E scenario (WU-090): starts a dedicated hub with a tiny local webhook receiver,
// configures policy/key/dead letter, stops the hub, starts it again on the same port and data directory, verifies
// policy, webhook key metadata/history, dead letter and audit chain survived, then replays the dead letter in the
// browser and checks the delivered receipt without console errors.

import { createServer } from 'node:http';
import { mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { freePort } from '../cdp.mjs';
import { assert, bearerApi, startNode, waitFor, waitForText } from '../smoke-helpers.mjs';
import { ensureE2eConsents } from '../consent-bootstrap.mjs';

const hubArgs = (port, dataDir, accountsPath) => [
  'apps/hub/src/main.ts', '--port', String(port), '--host', '127.0.0.1',
  '--accounts', accountsPath, '--data', dataDir, '--drill', 'none',
  '--notify-allow-private-webhooks',
];

const startHub = async (port, dataDir, accountsPath) => {
  const hub = startNode(hubArgs(port, dataDir, accountsPath), 'restart-hub');
  await waitFor(
    () => hub.out.includes('Hearth 网关已启动') || hub.err.includes('网关启动失败'),
    '重启网关启动',
    120000,
  );
  assert(!hub.err.includes('网关启动失败'), `重启网关启动失败：${hub.err.trim().slice(-500)}`);
  await waitFor(async () => {
    const health = await bearerApi(port, '/api/health', 'owner-token');
    return health.status === 200;
  }, '重启网关 /api/health 就绪', 120000);
  await ensureE2eConsents(port, 'owner-token');
  return hub;
};

const stopHub = async (hub) => {
  if (hub.child.exitCode === null && hub.child.signalCode === null) hub.child.kill();
  await waitFor(() => hub.child.exitCode !== null || hub.child.signalCode !== null, '重启网关退出', 15000);
};

export async function runRestartPersistence({ page, tmp, accountsPath, setStep, services }) {
  setStep('重启后策略/死信/密钥持久化与重放');
  const receiverState = { fail: true };
  const receiver = createServer((req, res) => {
    req.resume();
    if (receiverState.fail) {
      res.writeHead(500, { 'content-type': 'text/plain; charset=utf-8' });
      res.end('e2e-restart-fail');
      return;
    }
    res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8' });
    res.end('e2e-restart-ok');
  });
  await new Promise((resolve, reject) => {
    receiver.once('error', reject);
    receiver.listen(0, '127.0.0.1', () => resolve());
  });
  services.restartServer = receiver;
  services.restartState = receiverState;
  const address = receiver.address();
  const receiverPort = typeof address === 'object' && address !== null ? address.port : 0;
  assert(receiverPort > 0, '重启场景 Webhook 接收器未获得端口');

  const port = await freePort();
  const dataDir = join(tmp, 'restart-data');
  mkdirSync(dataDir, { recursive: true });
  services.restartHub = await startHub(port, dataDir, accountsPath);

  const policy = await bearerApi(port, '/api/notifications/policy', 'owner-token', 'POST', {
    channels: [
      { id: 'in-app', kind: 'in_app', enabled: true, minSeverity: 'info' },
      { id: 'system-push', kind: 'system_push', enabled: true, minSeverity: 'severe' },
      { id: 'hook', kind: 'webhook', enabled: true, minSeverity: 'warning', target: `http://127.0.0.1:${receiverPort}/hook` },
    ],
    webhookAllowedHosts: ['127.0.0.1', 'restart.example.com'],
    quietHours: { enabled: false },
  });
  assert(policy.status === 200, `重启场景更新策略失败：${policy.status} ${JSON.stringify(policy.json)}`);
  const rotate1 = await bearerApi(port, '/api/notifications/webhook-key/rotate', 'owner-token', 'POST', {
    secret: 'e2e-restart-secret-1', keyId: 'restart-k1',
  });
  assert(rotate1.status === 200 && rotate1.json?.configured === true && rotate1.json?.keyId === 'restart-k1', `首次轮换密钥失败：${JSON.stringify(rotate1.json)}`);
  const rotate2 = await bearerApi(port, '/api/notifications/webhook-key/rotate', 'owner-token', 'POST', {
    secret: 'e2e-restart-secret-2', keyId: 'restart-k2',
  });
  assert(
    rotate2.status === 200 && rotate2.json?.keyId === 'restart-k2'
      && rotate2.json?.previousConfigured === true && rotate2.json?.previousKeyId === 'restart-k1',
    `二次轮换密钥失败：${JSON.stringify(rotate2.json)}`,
  );
  const ingest = await bearerApi(port, '/api/alerts/ingest', 'owner-token', 'POST', {
    events: [{
      id: 'fall:e2e-restart', type: 'fall', severity: 'severe', phase: 'raised', t: 160, trackId: 7, pos: [2, 2],
      roomId: 'living', message: '重启前写入的死信', evidence: ['外部传感器观察'], modalities: ['rf'],
    }],
  });
  assert(ingest.status === 200, `重启场景注入告警失败：${ingest.status}`);
  const changed = ingest.json?.alerts?.[0];
  assert(changed && changed.suppressed !== true, `重启场景注入告警被 twin 抑制：${JSON.stringify(changed)}`);
  const alertId = changed.id ?? 'fall:e2e-restart';
  await waitFor(async () => {
    const response = await bearerApi(port, '/api/notifications', 'owner-token');
    return (response.json?.deliveries ?? []).some((item) => item.alertId === alertId && item.channelId === 'hook'
      && item.outcome === 'failed' && item.responseStatus === 500 && item.responseBody === 'e2e-restart-fail');
  }, '重启前 Webhook 失败投递记录写入', 15000);
  const deadEntry = await waitFor(async () => {
    const response = await bearerApi(port, '/api/notifications/dead-letters', 'owner-token');
    const list = response.json?.deadLetters ?? [];
    return list.find((item) => item.alertId === alertId && item.channelId === 'hook'
      && item.attempts === 1 && item.replayCount === 0 && item.maxReplays === 3
      && item.responseStatus === 500 && item.responseBody === 'e2e-restart-fail');
  }, '重启前死信写入');
  const deadId = deadEntry.id;
  assert(typeof deadId === 'string' && deadId.length > 0, `重启场景死信 id 不合法：${JSON.stringify(deadId)}`);

  await stopHub(services.restartHub);
  services.restartHub = await startHub(port, dataDir, accountsPath);

  const audit = await bearerApi(port, '/api/audit/verify', 'owner-token');
  assert(audit.status === 200 && audit.json?.ok === true && audit.json?.audit === true, `重启后审计链校验失败：${JSON.stringify(audit.json)}`);
  const notifyAfter = await bearerApi(port, '/api/notifications', 'owner-token');
  const policyAfter = notifyAfter.json?.policy;
  const hostsAfter = policyAfter?.webhookAllowedHosts ?? [];
  assert(
    hostsAfter.length === 2 && hostsAfter[0] === '127.0.0.1' && hostsAfter[1] === 'restart.example.com',
    `重启后策略白名单未持久化：${JSON.stringify(hostsAfter)}`,
  );
  assert(
    (policyAfter?.channels ?? []).some((channel) => channel.id === 'hook' && channel.kind === 'webhook'
      && channel.enabled === true && typeof channel.target === 'string' && channel.target.endsWith('/hook')),
    `重启后 hook 渠道未持久化：${JSON.stringify(policyAfter?.channels)}`,
  );
  assert(
    (notifyAfter.json?.deliveries ?? []).some((item) => item.alertId === alertId && item.channelId === 'hook'
      && item.outcome === 'failed' && item.responseStatus === 500 && item.responseBody === 'e2e-restart-fail'),
    '重启后失败投递记录未持久化',
  );
  const deadAfter = await bearerApi(port, '/api/notifications/dead-letters', 'owner-token');
  const persistedDead = deadAfter.json?.deadLetters ?? [];
  assert(
    persistedDead.length === 1 && persistedDead[0]?.id === deadId && persistedDead[0]?.alertId === alertId
      && persistedDead[0]?.replayCount === 0 && persistedDead[0]?.responseStatus === 500
      && persistedDead[0]?.responseBody === 'e2e-restart-fail',
    `重启后死信未持久化：${JSON.stringify(persistedDead)}`,
  );
  const keyInfo = await bearerApi(port, '/api/notifications/webhook-key', 'owner-token');
  assert(
    keyInfo.status === 200 && keyInfo.json?.configured === true && keyInfo.json?.keyId === 'restart-k2'
      && keyInfo.json?.previousConfigured === true && keyInfo.json?.previousKeyId === 'restart-k1',
    `重启后 Webhook 密钥元数据未持久化：${JSON.stringify(keyInfo.json)}`,
  );
  const keyHistory = await bearerApi(port, '/api/notifications/webhook-key/history', 'owner-token');
  const history = keyHistory.json?.history ?? [];
  assert(
    history.length === 2 && history[0]?.keyId === 'restart-k1' && history[1]?.keyId === 'restart-k2',
    `重启后密钥轮换历史不符：${JSON.stringify(history)}`,
  );
  const policyHistory = await bearerApi(port, '/api/notifications/policy/history', 'owner-token');
  assert(
    (policyHistory.json?.history ?? []).some((entry) => (entry.policy?.webhookAllowedHosts ?? []).includes('restart.example.com')),
    '重启后策略修改历史未保留',
  );
  const auditText = readFileSync(join(dataDir, 'audit.jsonl'), 'utf8');
  assert(
    !auditText.includes('e2e-restart-secret-1') && !auditText.includes('e2e-restart-secret-2'),
    '重启后审计日志不应包含 Webhook 签名密钥',
  );

  await page.send('Page.navigate', { url: `http://127.0.0.1:${port}/?token=owner-token` });
  await waitForText(page, '网关在线', 30000);
  await waitForText(page, '所有者');
  await waitForText(page, '通知与升级');
  await waitFor(
    async () => (await page.evaluate(`document.querySelector('input[aria-label="Webhook 允许主机"]')?.value || ''`)) === '127.0.0.1, restart.example.com',
    '重启后策略白名单输入框',
    30000,
  );
  await waitForText(page, 'Webhook 签名密钥：已配置（标识 restart-k2', 30000);
  await waitForText(page, '过渡期双签中（旧标识 restart-k1）');
  await waitForText(page, '密钥轮换历史（2 条）');
  await waitForText(page, '策略修改历史（1 条）');
  await waitForText(page, '第 1 / 1 页（共 1 条，每页 10 条）');
  await waitForText(page, 'e2e-restart-fail');
  const replayLabel = `重放死信 ${deadId}`;
  await waitFor(
    () => page.evaluate(`(() => {
      const button = Array.from(document.querySelectorAll('button')).find((node) => node.getAttribute('aria-label') === ${JSON.stringify(replayLabel)});
      return Boolean(button && !button.disabled);
    })()`),
    '重启后死信重放按钮可用',
    30000,
  );
  receiverState.fail = false;
  const clicked = await page.evaluate(`(() => {
    const button = Array.from(document.querySelectorAll('button')).find((node) => node.getAttribute('aria-label') === ${JSON.stringify(replayLabel)});
    if (!button) return false;
    button.click();
    return true;
  })()`);
  assert(clicked, `未找到重启后死信重放按钮：${replayLabel}`);
  await waitForText(page, '死信已重放并送达', 30000);
  await waitFor(async () => {
    const response = await bearerApi(port, '/api/notifications/dead-letters', 'owner-token');
    return (response.json?.deadLetters ?? []).length === 0;
  }, '重启后死信重放移除');
  await waitFor(async () => {
    const response = await bearerApi(port, '/api/notifications', 'owner-token');
    return (response.json?.deliveries ?? []).some((item) => item.alertId === alertId && item.channelId === 'hook'
      && item.outcome === 'delivered' && item.responseStatus === 200 && item.responseBody === 'e2e-restart-ok');
  }, '重启后重放成功投递记录', 15000);
  await waitForText(page, '没有死信。', 30000);
  const errors = await page.evaluate('window.__hearthErrors || []');
  assert(errors.length === 0, `重启持久化页面控制台有错误：${errors.join(' | ')}`);
}

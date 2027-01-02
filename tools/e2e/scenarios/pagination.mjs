// Dead-letter pagination browser E2E scenario (WU-094 / WU-244): starts a dedicated hub and a local webhook receiver
// that always returns 500, injects eleven distinct alerts in one ingest so eleven dead letters accumulate,
// checks two-page pagination and buttons, then fills the 100-entry store (evicting the oldest) and checks ten pages.

import { createServer } from 'node:http';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { freePort } from '../cdp.mjs';
import { assert, bearerApi, startNode, waitFor, waitForText } from '../smoke-helpers.mjs';
import { ensureE2eConsents } from '../consent-bootstrap.mjs';

const TYPES = [
  'fall', 'apnea', 'bradypnea', 'tachypnea', 'intrusion', 'stranger',
  'night-out-of-bed', 'immobility', 'in-bed-too-long', 'toilet-timeout', 'no-activity',
];

const hubArgs = (port, dataDir, accountsPath) => [
  'apps/hub/src/main.ts', '--port', String(port), '--host', '127.0.0.1',
  '--accounts', accountsPath, '--data', dataDir, '--drill', 'none',
  '--notify-allow-private-webhooks',
];

const startHub = async (port, dataDir, accountsPath) => {
  const hub = startNode(hubArgs(port, dataDir, accountsPath), 'pagination-hub');
  await waitFor(
    () => hub.out.includes('Hearth 网关已启动') || hub.err.includes('网关启动失败'),
    '分页场景网关启动',
    120000,
  );
  assert(!hub.err.includes('网关启动失败'), `分页场景网关启动失败：${hub.err.trim().slice(-500)}`);
  await waitFor(async () => {
    const health = await bearerApi(port, '/api/health', 'owner-token');
    return health.status === 200;
  }, '分页场景网关 /api/health 就绪', 120000);
  await ensureE2eConsents(port, 'owner-token');
  return hub;
};

const deadRows = (page) => page.evaluate(`(() => {
  const rows = Array.from(document.querySelectorAll('li')).filter((li) => Array.from(li.querySelectorAll('button'))
    .some((button) => (button.getAttribute('aria-label') || '').startsWith('重放死信 ')));
  const prev = document.querySelector('button[aria-label="上一页死信"]');
  const next = document.querySelector('button[aria-label="下一页死信"]');
  return {
    count: rows.length,
    texts: rows.map((li) => (li.textContent || '').replace(/\\s+/g, ' ').trim()),
    prev: Boolean(prev && !prev.disabled),
    next: Boolean(next && !next.disabled),
  };
})()`);

const clickDeadPage = async (page, label) => {
  await waitFor(
    () => page.evaluate(`(() => {
      const button = document.querySelector('button[aria-label=${JSON.stringify(label)}]');
      if (!button || button.disabled) return false;
      button.click();
      return true;
    })()`),
    `点击死信翻页按钮 ${label}`,
    15000,
  );
};

export async function runDeadLetterPagination({ page, tmp, accountsPath, setStep, services }) {
  setStep('Webhook 死信分页（>10 条）与翻页按钮');
  const receiver = createServer((req, res) => {
    req.resume();
    res.writeHead(500, { 'content-type': 'text/plain; charset=utf-8' });
    res.end('e2e-page-fail');
  });
  await new Promise((resolve, reject) => {
    receiver.once('error', reject);
    receiver.listen(0, '127.0.0.1', () => resolve());
  });
  services.paginationServer = receiver;
  const address = receiver.address();
  const receiverPort = typeof address === 'object' && address !== null ? address.port : 0;
  assert(receiverPort > 0, '分页场景接收器未获得端口');

  const port = await freePort();
  const dataDir = join(tmp, 'pagination-data');
  mkdirSync(dataDir, { recursive: true });
  services.paginationHub = await startHub(port, dataDir, accountsPath);

  const policy = await bearerApi(port, '/api/notifications/policy', 'owner-token', 'POST', {
    channels: [
      { id: 'in-app', kind: 'in_app', enabled: true, minSeverity: 'info' },
      { id: 'hook', kind: 'webhook', enabled: true, minSeverity: 'warning', target: `http://127.0.0.1:${receiverPort}/fail` },
    ],
    webhookAllowedHosts: ['127.0.0.1'],
    quietHours: { enabled: false },
  });
  assert(policy.status === 200, `分页场景更新策略失败：${policy.status} ${JSON.stringify(policy.json)}`);

  const events = TYPES.map((type, index) => ({
    id: `page:e2e-${index}`, type, severity: 'severe', phase: 'raised', t: 300 + index * 10, trackId: 20 + index,
    pos: [index + 1, (index % 5) + 1], roomId: ['living', 'bedroom', 'kitchen'][index % 3],
    message: `分页测试告警 ${index + 1}`, evidence: ['外部传感器观察'], modalities: ['rf'],
  }));
  const ingested = await bearerApi(port, '/api/alerts/ingest', 'owner-token', 'POST', { events });
  assert(ingested.status === 200, `分页场景注入 11 条告警失败：${ingested.status} ${JSON.stringify(ingested.json)}`);
  const changed = ingested.json?.alerts ?? [];
  assert(
    changed.length === 11 && changed.every((item) => item.suppressed !== true),
    `分页场景应注入 11 条未抑制告警：${JSON.stringify(changed.map((item) => [item.id, item.type, item.suppressed]))}`,
  );
  const alertIds = new Set(changed.map((item) => item.id));

  const payload = await waitFor(async () => {
    const response = await bearerApi(port, '/api/notifications/dead-letters', 'owner-token');
    const list = response.json?.deadLetters ?? [];
    const ok = response.json?.total === 11 && list.length === 11
      && list.every((item) => item.channelId === 'hook' && item.attempts === 1 && item.replayCount === 0
        && item.maxReplays === 3 && item.responseStatus === 500 && item.responseBody === 'e2e-page-fail'
        && alertIds.has(item.alertId));
    return ok ? list : undefined;
  }, '11 条死信全部写入', 30000);
  const serverPage = await bearerApi(port, '/api/notifications/dead-letters?limit=4&offset=3', 'owner-token');
  assert(
    serverPage.status === 200 && serverPage.json?.total === 11 && serverPage.json?.offset === 3
      && serverPage.json?.limit === 4 && (serverPage.json?.deadLetters ?? []).length === 4,
    `API 死信分页元数据不符：${JSON.stringify(serverPage.json)}`,
  );
  const oldest = payload[0];
  const newest = payload[10];
  assert(oldest !== undefined && newest !== undefined, '死信顺序数据缺失');

  await page.send('Page.navigate', { url: `http://127.0.0.1:${port}/?token=owner-token` });
  await waitForText(page, '网关在线', 30000);
  await waitForText(page, '通知与升级');
  await waitForText(page, '第 1 / 2 页（共 11 条，每页 10 条）', 30000);
  const first = await waitFor(async () => {
    const view = await deadRows(page);
    return view.count === 10 && view.texts.some((text) => text.includes(newest.type)) && !view.prev && view.next ? view : undefined;
  }, '死信第 1 页 10 条与按钮态', 30000);
  assert(first.count === 10 && !first.prev && first.next, `死信第 1 页状态不符：${JSON.stringify(first)}`);

  await clickDeadPage(page, '下一页死信');
  await waitForText(page, '第 2 / 2 页（共 11 条，每页 10 条）', 15000);
  const second = await waitFor(async () => {
    const view = await deadRows(page);
    return view.count === 1 && view.texts[0].includes(oldest.type) && view.prev && !view.next ? view : undefined;
  }, '死信第 2 页 1 条与按钮态', 15000);
  assert(second.count === 1 && second.prev && !second.next, `死信第 2 页状态不符：${JSON.stringify(second)}`);

  await clickDeadPage(page, '上一页死信');
  await waitForText(page, '第 1 / 2 页（共 11 条，每页 10 条）', 15000);
  const back = await waitFor(async () => {
    const view = await deadRows(page);
    return view.count === 10 && !view.prev && view.next ? view : undefined;
  }, '死信返回第 1 页恢复 10 条与按钮态', 15000);
  assert(back.count === 10 && !back.prev && back.next, `死信返回第 1 页状态不符：${JSON.stringify(back)}`);

  setStep('Webhook 死信满容量 100 与十页分页');
  const extra = [];
  for (let i = 0; i < 90; i += 1) {
    const n = i + 11;
    extra.push({
      id: `cap:e2e-${n}`, type: TYPES[n % TYPES.length], severity: 'severe', phase: 'raised', t: 500 + i * 10, trackId: 200 + n,
      pos: [2 + (n % 20) * 2, 2 + Math.floor(n / 20) * 2], roomId: ['living', 'bedroom', 'kitchen'][n % 3],
      message: `容量测试告警 ${n + 1}`, evidence: ['外部传感器观察'], modalities: ['rf'],
    });
  }
  for (const batch of [extra.slice(0, 50), extra.slice(50)]) {
    const ingestedMore = await bearerApi(port, '/api/alerts/ingest', 'owner-token', 'POST', { events: batch });
    assert(ingestedMore.status === 200, `死信满容量注入 ${batch.length} 条告警失败：${ingestedMore.status} ${JSON.stringify(ingestedMore.json)}`);
    const changedMore = ingestedMore.json?.alerts ?? [];
    assert(
      changedMore.length === batch.length && changedMore.every((item) => item.suppressed !== true),
      `死信满容量场景应注入 ${batch.length} 条未抑制告警，实际 ${JSON.stringify(changedMore.map((item) => [item.id, item.suppressed]))}`,
    );
  }
  const full = await waitFor(async () => {
    const response = await bearerApi(port, '/api/notifications/dead-letters', 'owner-token');
    const list = response.json?.deadLetters ?? [];
    const ok = response.json?.total === 100 && list.length === 100
      && !list.some((item) => item.alertId === oldest.alertId)
      && list.some((item) => item.alertId === extra[89].id)
      && list.every((item) => item.channelId === 'hook' && item.attempts === 1 && item.responseStatus === 500);
    return ok ? list : undefined;
  }, '死信达到 100 条容量并淘汰最旧条目', 60000);
  const expectedFront = payload.slice(1).map((item) => item.alertId);
  const tailIds = new Set(full.slice(10).map((item) => item.alertId));
  assert(
    full.length === 100 && tailIds.size === 90
      && full.slice(0, 10).every((item, index) => item.alertId === expectedFront[index])
      && extra.every((event) => tailIds.has(event.id)),
    '满容量后死信应保留 100 条且按旧→新排列（首批未淘汰的 10 条在前、90 条新增在后）',
  );

  assert(await page.evaluate(`(() => {
    const section = Array.from(document.querySelectorAll('section.card')).find((node) => (node.querySelector('h2')?.textContent || '').includes('通知与升级'));
    const button = section ? Array.from(section.querySelectorAll('button')).find((node) => (node.textContent || '').trim() === '刷新') : null;
    if (!button || button.disabled) return false;
    button.click();
    return true;
  })()`), '未找到通知面板刷新按钮');
  await waitForText(page, '第 1 / 10 页（共 100 条，每页 10 条）', 30000);
  const capFirst = await waitFor(async () => {
    const view = await deadRows(page);
    return view.count === 10 && !view.prev && view.next ? view : undefined;
  }, '满容量死信第 1 页 10 条与按钮态', 30000);
  assert(capFirst.count === 10 && !capFirst.prev && capFirst.next, `满容量死信第 1 页状态不符：${JSON.stringify(capFirst)}`);
  for (let target = 2; target <= 10; target += 1) {
    await clickDeadPage(page, '下一页死信');
    await waitForText(page, `第 ${target} / 10 页（共 100 条，每页 10 条）`, 15000);
  }
  const capLast = await waitFor(async () => {
    const view = await deadRows(page);
    return view.count === 10 && view.prev && !view.next ? view : undefined;
  }, '满容量死信第 10 页 10 条与按钮态', 15000);
  assert(capLast.count === 10 && capLast.prev && !capLast.next, `满容量死信第 10 页状态不符：${JSON.stringify(capLast)}`);
  await clickDeadPage(page, '上一页死信');
  await waitForText(page, '第 9 / 10 页（共 100 条，每页 10 条）', 15000);
  const capBack = await waitFor(async () => {
    const view = await deadRows(page);
    return view.count === 10 && view.prev && view.next ? view : undefined;
  }, '满容量死信返回第 9 页 10 条与按钮态', 15000);
  assert(capBack.count === 10 && capBack.prev && capBack.next, `满容量死信第 9 页状态不符：${JSON.stringify(capBack)}`);

  const errors = await page.evaluate('window.__hearthErrors || []');
  assert(errors.length === 0, `死信分页页面控制台有错误：${errors.join(' | ')}`);
}

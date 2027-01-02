// Mode and audit browser E2E scenarios (WU-077): shared-token legacy hub, offline local demo, short-TTL session
// expiry, and the final audit chain/record verification with the success summary line.

import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { delay, freePort } from '../cdp.mjs';
import {
  assert, bearerApi, clickButton, clickEnabledButton, setField, startNode, totpCode, waitFor, waitForText,
} from '../smoke-helpers.mjs';
import { ensureE2eConsents } from '../consent-bootstrap.mjs';

export async function runLegacyTokenMode({ page, tmp, setStep, services }) {
  setStep('共享令牌模式（旧单令牌网关）');
  const legacyPort = await freePort();
  const legacyData = join(tmp, 'legacy-data');
  mkdirSync(legacyData, { recursive: true });
  services.legacyHub = startNode([
    'apps/hub/src/main.ts', '--port', String(legacyPort), '--host', '127.0.0.1',
    '--token', 'solo-token', '--data', legacyData, '--drill', 'none',
  ], 'legacy-hub');
  await waitFor(async () => {
    const health = await bearerApi(legacyPort, '/api/health', 'solo-token');
    return health.status === 200;
  }, '共享令牌网关 /api/health 就绪', 120000);
  await ensureE2eConsents(legacyPort, 'solo-token');
  await page.send('Page.navigate', { url: `http://127.0.0.1:${legacyPort}/?token=solo-token` });
  await waitForText(page, '网关在线');
  await waitForText(page, '未配置多账号（当前使用共享配对令牌）。');
  await waitForText(page, '通知与升级');
  await waitForText(page, '知情同意');
  await waitForText(page, '所有者');
  const legacyErrors = await page.evaluate('window.__hearthErrors || []');
  assert(legacyErrors.length === 0, `共享令牌页面控制台有错误：${legacyErrors.join(' | ')}`);
}

export async function runOfflineMode({ page, hubPort, setStep }) {
  setStep('离线本机演示模式与交互');
  await page.send('Page.navigate', { url: `http://127.0.0.1:${hubPort}/?offline=1` });
  await waitForText(page, '本机演示 · 离线');
  await waitForText(page, '按地址里的 offline=1 打开：页面自己运行仿真，不找网关。');
  await waitForText(page, '导出快照');
  await waitFor(() => page.evaluate(`document.body.innerText.includes('值守模式与演练')`), '离线状态栏');
  await delay(500);
  const offlineText = await page.evaluate('document.body.innerText');
  for (const panel of ['账号与访问', '知情同意', '通知与升级', '回放']) {
    assert(!offlineText.includes(panel), `离线模式不应显示${panel}面板`);
  }
  const facts = () => page.evaluate(`(() => {
    const out = {};
    for (const dt of Array.from(document.querySelectorAll('dl.facts dt'))) {
      const dd = dt.nextElementSibling;
      out[(dt.textContent || '').trim()] = dd ? (dd.textContent || '').trim() : '';
    }
    return out;
  })()`);
  const clickTextButton = async (text) => {
    const clicked = await page.evaluate(`(() => {
      const button = Array.from(document.querySelectorAll('button')).find((node) => (node.textContent || '').trim() === ${JSON.stringify(text)});
      if (!button || button.disabled) return false;
      button.click();
      return true;
    })()`);
    assert(clicked, `离线模式未找到可用按钮「${text}」`);
  };
  await waitFor(() => page.evaluate(`document.querySelectorAll('.drills button.drill').length > 0`), '离线演练按钮加载', 30000);
  await clickTextButton('外出布防');
  await waitFor(() => page.evaluate(`(() => {
    const active = Array.from(document.querySelectorAll('button.chip.big')).find((node) => node.classList.contains('on'));
    return Boolean(active && (active.textContent || '').trim() === '外出布防');
  })()`), '离线模式切换到外出布防', 15000);
  const modeFacts = await facts();
  assert(modeFacts['模式'] === '外出布防', `离线模式 facts 未更新：${JSON.stringify(modeFacts)}`);

  const drillName = await page.evaluate(`(document.querySelector('.drills button.drill:not(.stop) b')?.textContent || '').trim()`);
  assert(drillName.length > 0, '离线演练按钮缺少名称');
  const started = await page.evaluate(`(() => {
    const button = document.querySelector('.drills button.drill:not(.stop)');
    if (!button || button.disabled) return false;
    button.click();
    return true;
  })()`);
  assert(started, '离线演练按钮不可点击');
  await waitFor(() => page.evaluate(`Boolean(document.querySelector('.drills button.drill.on:not(.stop)'))`), '离线演练进入运行态', 30000);
  await waitFor(async () => {
    const view = await facts();
    return view['演练'] === drillName && view['已进行'] !== '—' && /\d{2}:\d{2}/.test(view['已进行']);
  }, '离线演练 facts 更新', 15000);
  await waitFor(() => page.evaluate(`Array.from(document.querySelectorAll('button')).some((node) => (node.textContent || '').trim() === '4×')`), '离线演练速度按钮出现', 15000);
  await clickTextButton('4×');
  await waitFor(() => page.evaluate(`Array.from(document.querySelectorAll('button')).some((node) => node.classList.contains('on') && (node.textContent || '').trim() === '4×')`), '离线演练速度切到 4×', 15000);
  const elapsedBefore = (await facts())['已进行'];
  await waitFor(async () => (await facts())['已进行'] !== elapsedBefore, '离线演练计时推进', 10000);
  await clickTextButton('停止演练');
  await waitFor(async () => {
    const view = await facts();
    const stopDisabled = await page.evaluate(`(() => { const button = document.querySelector('.drills button.drill.stop'); return Boolean(button && button.disabled); })()`);
    const speedGone = await page.evaluate(`!Array.from(document.querySelectorAll('button')).some((node) => (node.textContent || '').trim() === '8×')`);
    return view['演练'] === '未在演练' && view['已进行'] === '—' && stopDisabled && speedGone;
  }, '离线演练停止后状态恢复', 15000);

  // WU-109: privacy pause mutes the offline home and is shown explicitly; switching back resumes controls.
  await clickTextButton('隐私暂停');
  await waitFor(() => page.evaluate(`(() => {
    const active = Array.from(document.querySelectorAll('button.chip.big')).find((node) => node.classList.contains('on'));
    return Boolean(active && (active.textContent || '').trim() === '隐私暂停');
  })()`), '离线模式切换到隐私暂停', 15000);
  await waitForText(page, '隐私暂停中：所有传感器已静音，不生成轨迹、告警或回放');
  const pausedFacts = await facts();
  assert(pausedFacts['模式'] === '隐私暂停', `隐私暂停 facts 未更新：${JSON.stringify(pausedFacts)}`);
  const drillsDisabled = await page.evaluate(`Array.from(document.querySelectorAll('.drills button.drill')).every((node) => node.disabled)`);
  assert(drillsDisabled, '隐私暂停期间演练按钮应禁用');
  await clickTextButton('居家照护');
  await waitFor(async () => (await facts())['模式'] === '居家照护', '离线模式切回居家照护', 15000);
  const drillsEnabled = await page.evaluate(`Array.from(document.querySelectorAll('.drills button.drill')).some((node) => !node.disabled)`);
  assert(drillsEnabled, '恢复居家照护后演练按钮应可用');

  const truthToggle = await page.evaluate(`(() => {
    const label = Array.from(document.querySelectorAll('label')).find((node) => (node.textContent || '').includes('真实位置'));
    const input = label ? label.querySelector('input[type="checkbox"]') : null;
    if (!input) return null;
    const before = input.checked;
    input.click();
    return { before, after: input.checked };
  })()`);
  assert(truthToggle && truthToggle.before === false && truthToggle.after === true, `离线真实位置开关未切换：${JSON.stringify(truthToggle)}`);
  const offlineErrors = await page.evaluate('window.__hearthErrors || []');
  assert(offlineErrors.length === 0, `离线演示页面控制台有错误：${offlineErrors.join(' | ')}`);
}

export async function runSessionExpiry({ page, tmp, accountsPath, setStep, services }) {
  setStep('会话过期提示（短 TTL 网关）');
  const expiryPort = await freePort();
  const expiryData = join(tmp, 'expiry-data');
  mkdirSync(expiryData, { recursive: true });
  services.expiryHub = startNode([
    'apps/hub/src/main.ts', '--port', String(expiryPort), '--host', '127.0.0.1',
    '--accounts', accountsPath, '--data', expiryData, '--session-ttl-ms', '1500', '--drill', 'none',
  ], 'expiry-hub');
  await waitFor(async () => {
    const health = await bearerApi(expiryPort, '/api/health', 'owner-token');
    return health.status === 200;
  }, '短 TTL 网关 /api/health 就绪', 120000);
  await ensureE2eConsents(expiryPort, 'owner-token');
  await page.send('Page.navigate', { url: `http://127.0.0.1:${expiryPort}/?token=totp-token` });
  await waitFor(() => page.evaluate(`document.querySelector('input[aria-label="动态验证码"]') !== null`), '短 TTL 网关 TOTP 登录表单', 120000);
  assert(await setField(page, '动态验证码', totpCode('JBSWY3DPEHPK3PXP', Date.now())), '未找到动态验证码输入框');
  assert(await clickButton(page, '重新连接'), '未找到重新连接按钮');
  await waitForText(page, '账号与访问');
  await waitForText(page, '双因素房主');
  await delay(1800);
  const refreshClicked = await page.evaluate(`(() => {
    const buttons = Array.from(document.querySelectorAll('button'))
      .filter((node) => (node.textContent || '').trim() === '刷新' && !node.disabled);
    for (const button of buttons) button.click();
    return buttons.length;
  })()`);
  assert(refreshClicked > 0, '未找到可用的刷新按钮');
  try {
    await waitForText(page, '会话已过期，请重新登录', 30000);
  } catch (error) {
    const diagnostic = await page.evaluate(`(() => ({
      errors: window.__hearthErrors || [],
      notice: Array.from(document.querySelectorAll('p')).map((node) => (node.textContent || '').trim())
        .filter((text) => text.length > 0).slice(-12),
      link: Array.from(document.querySelectorAll('.link')).map((node) => (node.textContent || '').trim()),
    }))()`);
    console.error('EXPIRY_DIAGNOSTIC', JSON.stringify(diagnostic));
    throw error;
  }
  const expiryErrors = await page.evaluate('window.__hearthErrors || []');
  assert(expiryErrors.length === 0, `会话过期页面控制台有错误：${expiryErrors.join(' | ')}`);
}

export async function runAuditVerification({ hubPort, dataDir, selected, setStep }) {
  setStep('审计链与审计记录');
  const verify = await bearerApi(hubPort, '/api/audit/verify', 'owner-token');
  assert(verify.status === 200 && verify.json?.ok === true && verify.json?.audit === true, '审计链校验未通过');
  const auditPath = join(dataDir, 'audit.jsonl');
  assert(existsSync(auditPath), '未生成 audit.jsonl');
  const auditText = readFileSync(auditPath, 'utf8');
  const auditLines = auditText.trim().split('\n').filter(Boolean);
  const entries = auditLines.map((line) => JSON.parse(line));
  const kinds = new Set(entries.map((entry) => entry.kind));
  for (const kind of ['consent.granted', 'consent.revoked', 'token.revoked', 'replay.viewed', 'notify.policy_updated', 'notify.webhook_key_rotated', 'notify.dead_letter_replay', 'notify.dead_letter_removed', 'ops.backup_exported', 'ops.backup_restored']) {
    assert(kinds.has(kind), `审计缺少 ${kind}`);
  }
  const opsExported = entries.find((entry) => entry.kind === 'ops.backup_exported');
  assert(typeof opsExported?.data?.checksum === 'string' && /^[0-9a-f]{12}$/.test(opsExported.data.checksum), '运维配置备份导出审计应只记校验和前 12 位');
  const opsRestored = entries.find((entry) => entry.kind === 'ops.backup_restored');
  assert(opsRestored?.data?.consentsAdded === 0 && opsRestored?.data?.format === 1, '运维配置备份恢复审计应记录恢复摘要');
  assert(!auditText.includes('e2e-old-secret') && !auditText.includes('e2e-new-secret'), '审计文件不应记录 Webhook 签名密钥');
  const rotations = entries.filter((entry) => entry.kind === 'notify.webhook_key_rotated');
  assert(rotations.length === 2, `Webhook 密钥轮换审计应为 2 条，实际 ${rotations.length}`);
  assert(rotations[1]?.data?.keyId === 'e2e-k2' && !('secret' in (rotations[1]?.data ?? {})), 'Webhook 密钥轮换审计应仅含元数据');
  const deadReplays = entries.filter((entry) => entry.kind === 'notify.dead_letter_replay');
  assert(deadReplays.length === 5, `死信重放审计应为 5 条，实际 ${deadReplays.length}`);
  assert(
    deadReplays.filter((entry) => entry.data?.delivered === false).length === 4
      && deadReplays.filter((entry) => entry.data?.delivered === true).length === 1,
    '死信重放审计应为 4 条失败 + 1 条成功',
  );
  const whitelistDenied = deadReplays.find((entry) => entry.data?.detail === 'webhook 目标不在策略允许的域名列表中');
  assert(
    typeof whitelistDenied?.data?.alertId === 'string' && whitelistDenied.data.alertId.includes('e2e-denied')
      && whitelistDenied.data?.delivered === false && whitelistDenied.data?.blocked === true && whitelistDenied.data?.replayCount === 1,
    `白名单拒绝重放审计不符：${JSON.stringify(whitelistDenied?.data)}`,
  );
  const redelivered = deadReplays.find((entry) => entry.data?.delivered === true);
  assert(
    typeof redelivered?.data?.alertId === 'string' && redelivered.data.alertId.includes('e2e-redeliver'),
    `死信成功重放审计 alertId 不符：${JSON.stringify(redelivered?.data?.alertId)}`,
  );
  const removedDead = entries.filter((entry) => entry.kind === 'notify.dead_letter_removed');
  assert(removedDead.length === 1, `死信删除审计应为 1 条，实际 ${removedDead.length}`);
  const removedAlertId = removedDead[0]?.data?.alertId;
  assert(
    typeof removedAlertId === 'string' && removedAlertId.includes('e2e-delete'),
    `死信删除审计 alertId 不符：${JSON.stringify(removedAlertId)}`,
  );
  console.log(`✓ 浏览器自动化冒烟通过：本地 owner 同意/账号（TOTP 启停与令牌轮换）/运维面板（诊断/日志/备份导出恢复）/回放（只读）/通知（高级 JSON+检查升级）/Webhook 密钥轮换（轮换/历史/双签）、Webhook 策略级白名单/回执面板、通知策略历史折叠、Webhook 失败回执/死信面板（重放上限/成功重放/删除）、Webhook 白名单拒绝/非 owner 只读、重启后策略/死信/密钥持久化与重放、Webhook 超时重试/耗尽死信、Webhook 死信分页（>10 条）、TOTP 错误/锁定与登录、caregiver 只读、共享令牌模式、TLS/WSS 加密网关、断线离线回退/自动重连、离线演示与交互、短 TTL 会话过期提示、远程中继会话过期提示、回放校验失败/锚点损坏与重试、回放坏帧/断链/缺哈希展示、远程中继经隧道回放/检查升级（${selected}）、远程 TOTP 登录、公钥不匹配拒绝、停止演练与告警投递内容、告警卡片确认处置、演练按钮重启、审计链与 ${auditLines.length} 条审计记录`);
}

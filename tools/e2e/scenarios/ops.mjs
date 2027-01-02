// Owner operations panel browser scenario (WU-115 / WU-214): diagnostics/checks, audit log tail, config backup
// export/tamper/restore, metrics/traces, export download files captured through CDP, and no ops panel for a
// caregiver (read-only role). WU-243/WU-248 add backup file picker checks (bad extension, empty, oversized, bad JSON).
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  assert, bearerApi, clickEnabledButton, setField, waitFor, waitForText,
} from '../smoke-helpers.mjs';

const hasButton = (page, text) => page.evaluate(`Array.from(document.querySelectorAll('button')).some((node) => (node.textContent || '').trim() === ${JSON.stringify(text)})`);

const setFilterInput = (page, ariaLabel, value) => page.evaluate(`(() => {
  const input = Array.from(document.querySelectorAll('input')).find((node) => node.getAttribute('aria-label') === ${JSON.stringify(ariaLabel)});
  if (!input) return false;
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
  if (!setter) return false;
  setter.call(input, ${JSON.stringify(value)});
  input.dispatchEvent(new Event('input', { bubbles: true }));
  return input.value === ${JSON.stringify(value)};
})()`);

const waitDownloadText = (dir, fileName, check, label) => waitFor(() => {
  const path = join(dir, fileName);
  if (!existsSync(path)) return '';
  const text = readFileSync(path, 'utf8');
  return check(text) ? text : '';
}, label, 20000);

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

const setOpsFile = async (page, files) => {
  await page.send('DOM.enable');
  const document = await page.send('DOM.getDocument', { depth: 0 });
  const index = await page.evaluate(`(() => {
    const inputs = Array.from(document.querySelectorAll('input[type="file"]'));
    const section = Array.from(document.querySelectorAll('section.card')).find((node) => (node.querySelector('h2')?.textContent || '').includes('运维与诊断'));
    const target = section ? section.querySelector('input[type="file"]') : null;
    return target ? inputs.indexOf(target) : -1;
  })()`);
  if (index < 0) return false;
  const found = await page.send('DOM.querySelectorAll', { nodeId: document.root.nodeId, selector: 'input[type="file"]' });
  if (!found.nodeIds || found.nodeIds.length <= index) return false;
  await page.send('DOM.setFileInputFiles', { nodeId: found.nodeIds[index], files });
  return true;
};

export async function runOpsPanel({ page, hubPort, tmp, setStep }) {
  const downloadDir = mkdtempSync(join(tmpdir(), 'hearth-ops-download-'));
  try {
    await page.send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: downloadDir });
  } catch {
    await page.send('Page.setDownloadBehavior', { behavior: 'allow', downloadPath: downloadDir });
  }

  setStep('运维面板诊断与指标');
  await page.send('Page.navigate', { url: `http://127.0.0.1:${hubPort}/?token=owner-token` });
  await waitForText(page, '运维与诊断', 30000);
  await waitForText(page, '诊断正常', 30000);
  await waitForText(page, '审计链：通过');
  await waitForText(page, '回放链：通过');
  assert(await hasButton(page, '刷新诊断'), '运维面板未显示“刷新诊断”按钮');
  assert(await hasButton(page, '下载备份 JSON'), '运维面板未显示“下载备份 JSON”按钮');
  assert(await hasButton(page, '下载诊断 JSON'), '运维面板未显示“下载诊断 JSON”按钮');
  assert(await hasButton(page, '下载指标文本'), '运维面板未显示“下载指标文本”按钮');
  assert(await hasButton(page, '选择备份文件'), '运维面板未显示“选择备份文件”按钮');
  const metricsDownloadDisabled = await page.evaluate(`(() => {
    const button = Array.from(document.querySelectorAll('button')).find((node) => (node.textContent || '').trim() === '下载指标文本');
    return Boolean(button && button.disabled);
  })()`);
  assert(metricsDownloadDisabled, '未读取指标前“下载指标文本”按钮应禁用');

  setStep('运维面板诊断 JSON 下载落盘');
  assert(await clickEnabledButton(page, '下载诊断 JSON'), '未找到下载诊断 JSON 按钮');
  const diagnosticsDownload = await waitDownloadJson(
    downloadDir,
    'ops-diagnostics.json',
    (parsed, text) => parsed?.ok === true && parsed.status === 'ok'
      && Array.isArray(parsed.checks) && parsed.checks.some((check) => check.name === 'audit_chain' && check.ok === true)
      && typeof parsed.at === 'string' && parsed.at.length > 0
      && text.endsWith('\n') && !text.endsWith('\n\n') && !text.includes('owner-token'),
    '下载的诊断 JSON 落盘且内容合法',
  );
  assert(diagnosticsDownload.status === 'ok', '下载的诊断 JSON status 应为 ok');

  setStep('运维面板配置备份导出');
  assert(await clickEnabledButton(page, '导出配置备份'), '未找到导出配置备份按钮');
  await waitForText(page, '已导出配置备份（format 1，校验和 ', 30000);
  const exportedText = await waitFor(
    () => page.evaluate(`document.querySelector('textarea[aria-label="配置备份 JSON"]')?.value || ''`),
    '配置备份 JSON 文本框内容',
    20000,
  );
  const backup = JSON.parse(exportedText);
  assert(backup.format === 1 && /^[0-9a-f]{64}$/.test(backup.checksum || ''), '导出的备份应含 format 1 与 SHA-256 校验和');
  assert(!exportedText.includes('owner-token'), '配置备份不应包含 owner 令牌');
  const backupApi = await bearerApi(hubPort, '/api/ops/backup', 'owner-token');
  assert(
    backupApi.status === 200 && backupApi.json?.ok === true && backupApi.json?.backup?.format === 1
      && /^[0-9a-f]{64}$/.test(backupApi.json?.backup?.checksum || '')
      && JSON.stringify(backupApi.json?.backup?.consents) === JSON.stringify(backup.consents),
    'API 导出的备份应同样带 format 1、校验和与相同同意记录（两次导出时间不同故校验和不同）',
  );
  assert(backupApi.json?.backup?.checksum !== backup.checksum, '每次导出的 exportedAt 不同，校验和应随内容时间变化');

  setStep('运维面板配置备份下载落盘');
  assert(await clickEnabledButton(page, '下载备份 JSON'), '未找到下载备份 JSON 按钮');
  const backupDownloadName = await waitFor(() => {
    const name = readdirSync(downloadDir).find((entry) => /^hearth-backup-.*\.json$/.test(entry));
    if (name === undefined) return '';
    return readFileSync(join(downloadDir, name), 'utf8') === exportedText ? name : '';
  }, '下载的备份 JSON 落盘且与文本框一致', 20000);
  assert(/^hearth-backup-.*\.json$/.test(backupDownloadName), '备份下载文件名应匹配 hearth-backup-*.json');

  setStep('运维面板从备份文件载入与文件校验');
  const badBackupFile = join(tmp, 'ops-backup-bad.txt');
  writeFileSync(badBackupFile, '{}', 'utf8');
  const emptyBackupFile = join(tmp, 'ops-backup-empty.json');
  writeFileSync(emptyBackupFile, '', 'utf8');
  assert(await setOpsFile(page, [badBackupFile]), '未找到运维备份文件选择框');
  await waitForText(page, '恢复失败：请选择 .json 格式的备份文件', 15000);
  assert(await setOpsFile(page, [emptyBackupFile]), '未找到运维备份文件选择框');
  await waitForText(page, '恢复失败：备份文件为空', 15000);
  assert(await setField(page, '配置备份 JSON', ''), '未能清空配置备份 JSON');
  assert(await setOpsFile(page, [join(downloadDir, backupDownloadName)]), '未找到运维备份文件选择框');
  await waitFor(async () => {
    const value = await page.evaluate(`document.querySelector('textarea[aria-label="配置备份 JSON"]')?.value || ''`);
    return value === exportedText ? value : null;
  }, '下载的备份文件载入文本框且内容一致', 20000);
  assert(await page.evaluate(`!document.body.innerText.includes('恢复失败：')`), '合法备份文件载入后恢复错误提示应清除');

  setStep('运维面板超大备份文件拒绝与坏 JSON 文件恢复错误');
  const oversizedBackupFile = join(tmp, 'ops-backup-oversized.json');
  writeFileSync(oversizedBackupFile, JSON.stringify({ padding: 'x'.repeat(512 * 1024) }), 'utf8');
  assert(await setOpsFile(page, [oversizedBackupFile]), '未找到运维备份文件选择框');
  await waitForText(page, '恢复失败：备份文件过大（最多 512 KiB）', 15000);
  const textAfterOversized = await page.evaluate(`document.querySelector('textarea[aria-label="配置备份 JSON"]')?.value || ''`);
  assert(textAfterOversized === exportedText, '超大备份文件被拒后应保留原备份文本');
  const malformedBackupFile = join(tmp, 'ops-backup-malformed.json');
  writeFileSync(malformedBackupFile, '{bad', 'utf8');
  assert(await setOpsFile(page, [malformedBackupFile]), '未找到运维备份文件选择框');
  await waitFor(async () => {
    const value = await page.evaluate(`document.querySelector('textarea[aria-label="配置备份 JSON"]')?.value || ''`);
    return value === '{bad' ? value : null;
  }, '坏 JSON 备份文件按原文载入文本框', 20000);
  assert(await page.evaluate(`!document.body.innerText.includes('恢复失败：')`), '坏 JSON 备份文件仅载入时应清除旧恢复错误');
  assert(await clickEnabledButton(page, '恢复此备份'), '未找到恢复此备份按钮');
  await waitForText(page, '恢复失败：备份 JSON 格式不正确', 15000);
  assert(await setOpsFile(page, [join(downloadDir, backupDownloadName)]), '未找到运维备份文件选择框');
  await waitFor(async () => {
    const value = await page.evaluate(`document.querySelector('textarea[aria-label="配置备份 JSON"]')?.value || ''`);
    return value === exportedText ? value : null;
  }, '坏 JSON 错误后重新载入合法备份文本', 20000);
  assert(await page.evaluate(`!document.body.innerText.includes('恢复失败：')`), '重新载入合法备份后恢复错误提示应清除');

  setStep('运维面板日志尾部');
  assert(await clickEnabledButton(page, '读取日志尾部'), '未找到读取日志尾部按钮');
  await waitFor(() => page.evaluate(`(() => {
    const pre = document.querySelector('pre[aria-label="运维日志"]');
    return Boolean(pre && (pre.textContent || '').includes('ops.backup_exported'));
  })()`), '运维日志包含配置备份导出审计', 30000);
  const logText = await page.evaluate(`document.querySelector('pre[aria-label="运维日志"]')?.textContent || ''`);
  assert(!logText.includes('owner-token'), '运维日志不应包含 owner 令牌');

  setStep('运维面板日志条数与文本下载落盘');
  const logLimits = await page.evaluate(`Array.from(document.querySelector('select[aria-label="日志条数"]')?.options || []).map((option) => option.value)`);
  assert(logLimits.join(',') === '20,50,100,200,500', `日志条数下拉选项应为 20/50/100/200/500，实际 ${logLimits.join(',')}`);
  assert(await clickEnabledButton(page, '下载日志文本'), '未找到下载日志文本按钮');
  const logDownload = await waitDownloadText(
    downloadDir,
    'ops-audit-tail.txt',
    (text) => text.includes('ops.backup_exported') && text.includes(' · ')
      && text.endsWith('\n') && !text.endsWith('\n\n') && !text.includes('owner-token'),
    '下载的审计日志文本落盘',
  );
  assert(logDownload.split('\n').filter((line) => line !== '').length >= 1, '下载的日志文本应至少包含一行');

  setStep('运维面板日志 offset 分页 API 校验');
  const newestAudit = await bearerApi(hubPort, '/api/ops/logs?kind=audit&limit=1', 'owner-token');
  const olderAudit = await bearerApi(hubPort, '/api/ops/logs?kind=audit&limit=1&offset=1', 'owner-token');
  assert(
    newestAudit.status === 200 && newestAudit.json?.offset === 0 && newestAudit.json?.limit === 1
      && Array.isArray(newestAudit.json?.lines) && newestAudit.json.lines.length === 1
      && newestAudit.json.total >= 2
      && olderAudit.status === 200 && olderAudit.json?.offset === 1 && olderAudit.json?.limit === 1
      && olderAudit.json.total === newestAudit.json.total
      && Array.isArray(olderAudit.json.lines) && olderAudit.json.lines.length === 1
      && olderAudit.json.lines[0].hash !== newestAudit.json.lines[0].hash,
    `日志 offset 分页不符：${JSON.stringify({ newest: newestAudit.json, older: olderAudit.json })}`,
  );
  const badOffsetLogs = await bearerApi(hubPort, '/api/ops/logs?kind=audit&offset=-1', 'owner-token');
  const badOffsetTraces = await bearerApi(hubPort, '/api/ops/traces?offset=abc', 'owner-token');
  assert(
    badOffsetLogs.status === 400 && badOffsetTraces.status === 400,
    `非法 offset 应 400：logs=${badOffsetLogs.status} traces=${badOffsetTraces.status}`,
  );

  setStep('运维面板日志/链路服务端关键词筛选 API 校验');
  const logQuery = await bearerApi(hubPort, '/api/ops/logs?kind=audit&limit=5&q=ops.backup_exported', 'owner-token');
  const logMiss = await bearerApi(hubPort, '/api/ops/logs?kind=audit&limit=5&q=no-such-log-key', 'owner-token');
  const logTooLong = await bearerApi(hubPort, `/api/ops/logs?kind=audit&q=${'x'.repeat(201)}`, 'owner-token');
  assert(
    logQuery.status === 200 && logQuery.json?.matched >= 1 && logQuery.json.matched <= logQuery.json.total
      && Array.isArray(logQuery.json.lines) && logQuery.json.lines.length === Math.min(logQuery.json.matched, 5)
      && logQuery.json.lines.every((line) => line.kind === 'ops.backup_exported')
      && logMiss.status === 200 && logMiss.json?.matched === 0 && Array.isArray(logMiss.json.lines) && logMiss.json.lines.length === 0
      && logMiss.json.total === logQuery.json.total
      && logTooLong.status === 400,
    `日志关键词筛选不符：${JSON.stringify({ logQuery: logQuery.json, logMiss: logMiss.json, tooLong: logTooLong.status })}`,
  );
  const traceQuery = await bearerApi(hubPort, `/api/ops/traces?limit=100&q=${encodeURIComponent('/api/ops/')}`, 'owner-token');
  const traceMiss = await bearerApi(hubPort, '/api/ops/traces?q=no-such-trace-key', 'owner-token');
  const traceTooLong = await bearerApi(hubPort, `/api/ops/traces?q=${'x'.repeat(201)}`, 'owner-token');
  assert(
    traceQuery.status === 200 && traceQuery.json?.matched >= 1 && traceQuery.json.matched <= traceQuery.json.stored
      && Array.isArray(traceQuery.json.spans) && traceQuery.json.spans.length === Math.min(traceQuery.json.matched, 100)
      && traceQuery.json.spans.every((span) => span.path.includes('/api/ops/'))
      && traceMiss.status === 200 && traceMiss.json?.matched === 0 && Array.isArray(traceMiss.json.spans) && traceMiss.json.spans.length === 0
      && traceMiss.json.stored >= traceQuery.json.stored
      && traceTooLong.status === 400,
    `链路关键词筛选不符：${JSON.stringify({ traceQuery: traceQuery.json, traceMiss: traceMiss.json, tooLong: traceTooLong.status })}`,
  );

  setStep('运维面板日志筛选与筛后下载');
  assert(await setFilterInput(page, '筛选日志', 'no-such-log-key'), '未找到筛选日志输入框');
  await waitForText(page, '没有匹配“no-such-log-key”的日志。', 10000);
  const logFilterHint = await page.evaluate(`(() => {
    const select = document.querySelector('select[aria-label="日志条数"]');
    const row = select ? select.closest('.row') : null;
    return row ? (row.innerText || '') : '';
  })()`);
  assert(logFilterHint.includes('命中 0 / 共'), `日志无匹配应由服务端返回并显示命中 0，实际：${logFilterHint}`);
  const noMatchLogDisabled = await page.evaluate(`(() => {
    const button = Array.from(document.querySelectorAll('button')).find((node) => (node.textContent || '').trim() === '下载日志文本');
    return Boolean(button && button.disabled);
  })()`);
  assert(noMatchLogDisabled, '日志筛选无匹配时“下载日志文本”应禁用');
  assert(await setFilterInput(page, '筛选日志', 'ops.backup_exported'), '未能设置日志筛选词');
  await waitFor(() => page.evaluate(`(() => {
    const pre = document.querySelector('pre[aria-label="运维日志"]');
    const lines = (pre?.textContent || '').split('\\n').filter((line) => line !== '');
    return lines.length > 0 && lines.every((line) => line.includes('ops.backup_exported'));
  })()`), '日志筛选仅显示匹配 ops.backup_exported 的行', 10000);
  rmSync(join(downloadDir, 'ops-audit-tail.txt'), { force: true });
  assert(await clickEnabledButton(page, '下载日志文本'), '筛选后未找到可用的下载日志文本按钮');
  const filteredLogDownload = await waitDownloadText(
    downloadDir,
    'ops-audit-tail.txt',
    (text) => text.includes('ops.backup_exported') && text.endsWith('\n') && !text.includes('owner-token'),
    '筛选后的日志文本落盘',
  );
  assert(
    filteredLogDownload.trim().split('\n').every((line) => line.includes('ops.backup_exported')),
    '筛后下载日志每行都应包含筛选词',
  );

  setStep('运维面板 Prometheus 指标与请求链路');
  assert(await clickEnabledButton(page, '读取 Prometheus 指标'), '未找到读取 Prometheus 指标按钮');
  await waitFor(() => page.evaluate(`(() => {
    const pre = document.querySelector('pre[aria-label="Prometheus 指标"]');
    return Boolean(pre && (pre.textContent || '').includes('hearth_up 1'));
  })()`), 'Prometheus 指标包含 hearth_up 1', 30000);
  const metricsText = await page.evaluate(`document.querySelector('pre[aria-label="Prometheus 指标"]')?.textContent || ''`);
  assert(metricsText.includes('hearth_diagnostics_degraded'), 'Prometheus 指标应包含诊断降级计数');
  assert(!metricsText.includes('owner-token'), 'Prometheus 指标不应包含 owner 令牌');

  setStep('运维面板指标文本下载落盘');
  assert(await clickEnabledButton(page, '下载指标文本'), '未找到下载指标文本按钮');
  const metricsDownload = await waitDownloadText(
    downloadDir,
    'ops-metrics.txt',
    (text) => text.includes('hearth_up 1') && text.includes('hearth_diagnostics_degraded')
      && text.includes('# ') && text.endsWith('\n') && !text.endsWith('\n\n') && !text.includes('owner-token'),
    '下载的 Prometheus 指标文本落盘',
  );
  assert(metricsDownload.length > 0, '下载的指标文本不应为空');
  rmSync(join(downloadDir, 'ops-metrics.csv'), { force: true });
  assert(await clickEnabledButton(page, '下载指标 CSV'), '未找到下载指标 CSV 按钮');
  const metricsCsv = await waitDownloadText(
    downloadDir,
    'ops-metrics.csv',
    (text) => text.startsWith('name,labels,value\r\n') && text.includes('hearth_up,{},1\r\n')
      && text.includes('hearth_mode_info,"{""mode""') && text.endsWith('\r\n') && !text.includes('owner-token'),
    '下载的指标 CSV 落盘',
  );
  assert(metricsCsv.split('\r\n').length > 2, '指标 CSV 应包含表头与至少一条样本');

  const traceLimits = await page.evaluate(`Array.from(document.querySelector('select[aria-label="链路条数"]')?.options || []).map((option) => option.value)`);
  assert(traceLimits.join(',') === '20,50,100', `链路条数下拉选项应为 20/50/100，实际 ${traceLimits.join(',')}`);
  assert(await clickEnabledButton(page, '读取链路追踪'), '未找到读取链路追踪按钮');
  await waitFor(() => page.evaluate(`(() => {
    const pre = document.querySelector('pre[aria-label="运维链路"]');
    const text = pre ? (pre.textContent || '') : '';
    return text.includes('/api/ops/') && text.includes('→ 200') && text.includes(' trace ');
  })()`), '运维链路包含 /api/ops 请求与 200 状态', 30000);
  const traceText = await page.evaluate(`document.querySelector('pre[aria-label="运维链路"]')?.textContent || ''`);
  assert(!traceText.includes('owner-token'), '运维链路不应包含 owner 令牌');

  setStep('运维面板链路 JSON 下载落盘');
  assert(await clickEnabledButton(page, '下载链路 JSON'), '未找到下载链路 JSON 按钮');
  const tracesDownload = await waitDownloadJson(
    downloadDir,
    'ops-traces.json',
    (parsed, text) => parsed?.ok === true && Array.isArray(parsed.spans) && parsed.spans.length > 0
      && parsed.spans.length <= 20
      && parsed.spans.every((span) => typeof span.path === 'string' && span.path.startsWith('/api/'))
      && parsed.spans.some((span) => span.path.includes('/api/ops/'))
      && parsed.maxEntries === 200
      && text.endsWith('\n') && !text.endsWith('\n\n') && !text.includes('owner-token'),
    '下载的链路 JSON 落盘且含 /api/ops 请求',
  );
  assert(tracesDownload.spans.length <= 20, '默认链路下载不应超过 20 条');

  setStep('运维面板链路筛选与筛后下载');
  assert(await setFilterInput(page, '筛选链路', 'no-such-trace-key'), '未找到筛选链路输入框');
  await waitForText(page, '没有匹配“no-such-trace-key”的请求链路。', 10000);
  const traceFilterHint = await page.evaluate(`(() => {
    const select = document.querySelector('select[aria-label="链路条数"]');
    const row = select ? select.closest('.row') : null;
    return row ? (row.innerText || '') : '';
  })()`);
  assert(traceFilterHint.includes('命中 0 条'), `链路无匹配应由服务端返回并显示命中 0 条，实际：${traceFilterHint}`);
  const noMatchTraceDisabled = await page.evaluate(`(() => {
    const button = Array.from(document.querySelectorAll('button')).find((node) => (node.textContent || '').trim() === '下载链路 JSON');
    return Boolean(button && button.disabled);
  })()`);
  assert(noMatchTraceDisabled, '链路筛选无匹配时“下载链路 JSON”应禁用');
  assert(await setFilterInput(page, '筛选链路', '/api/ops/backup'), '未能设置链路筛选词');
  await waitFor(() => page.evaluate(`(() => {
    const pre = document.querySelector('pre[aria-label="运维链路"]');
    const lines = (pre?.textContent || '').split('\\n').filter((line) => line !== '');
    return lines.length > 0 && lines.every((line) => line.includes('/api/ops/backup'));
  })()`), '链路筛选仅显示匹配 /api/ops/backup 的行', 10000);
  rmSync(join(downloadDir, 'ops-traces.json'), { force: true });
  assert(await clickEnabledButton(page, '下载链路 JSON'), '筛选后未找到可用的下载链路 JSON 按钮');
  const filteredTracesDownload = await waitDownloadJson(
    downloadDir,
    'ops-traces.json',
    (parsed, text) => parsed?.ok === true && Array.isArray(parsed.spans) && parsed.spans.length > 0
      && parsed.spans.every((span) => typeof span.path === 'string' && span.path.includes('/api/ops/backup'))
      && text.endsWith('\n') && !text.includes('owner-token'),
    '筛选后的链路 JSON 落盘',
  );
  assert(
    filteredTracesDownload.spans.length <= tracesDownload.spans.length,
    '筛后链路条数不应超过全量已读取条数',
  );

  setStep('运维面板校验和拒绝与恢复');
  const tampered = { ...backup, checksum: `${backup.checksum.slice(0, 63)}${backup.checksum.endsWith('0') ? '1' : '0'}` };
  assert(await setField(page, '配置备份 JSON', JSON.stringify(tampered)), '未能修改配置备份 JSON');
  assert(await clickEnabledButton(page, '恢复此备份'), '未找到恢复此备份按钮');
  await waitForText(page, '恢复失败：备份校验和不匹配', 30000);
  assert(await setField(page, '配置备份 JSON', exportedText), '未能恢复原始备份 JSON');
  assert(await clickEnabledButton(page, '恢复此备份'), '未找到恢复此备份按钮');
  await waitForText(page, '已恢复配置备份：新增同意 0 条', 30000);
  assert(await setField(page, '配置备份 JSON', '{bad'), '未找到配置备份 JSON 输入框');
  assert(await clickEnabledButton(page, '恢复此备份'), '未找到恢复此备份按钮');
  await waitForText(page, '恢复失败：备份 JSON 格式不正确');

  rmSync(downloadDir, { recursive: true, force: true });
  setStep('运维面板非 owner 不可见');
  await page.send('Page.navigate', { url: `http://127.0.0.1:${hubPort}/?token=care-token` });
  await waitForText(page, '知情同意', 30000);
  await waitFor(() => page.evaluate(`document.querySelector('.side') !== null`), 'caregiver 侧栏加载');
  const caregiverOps = await page.evaluate(`(() => ({
    panel: document.body.innerText.includes('运维与诊断'),
    exportButton: Array.from(document.querySelectorAll('button')).some((node) => (node.textContent || '').trim() === '导出配置备份'),
  }))()`);
  assert(!caregiverOps.panel && !caregiverOps.exportButton, 'caregiver 不应看到运维与诊断面板或导出按钮');
  const opsErrors = await page.evaluate('window.__hearthErrors || []');
  assert(opsErrors.length === 0, `运维面板页面控制台有错误：${opsErrors.join(' | ')}`);
}

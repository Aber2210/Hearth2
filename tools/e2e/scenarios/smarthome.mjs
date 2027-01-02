// Smart-home rule form browser E2E scenario (WU-187 / WU-199 / WU-230 / WU-231 / WU-232 / WU-238 / WU-249): a dedicated hub runs with
// two virtual devices and no rules; the owner sends manual commands, creates/edits a rule through the field form
// (with a validation error first), toggles it, edits rule JSON, triggers it with an ingested alert, downloads the
// rules and snapshot JSON, resets with two-step confirmation, imports rules from files, checks the 8-action form
// cap, bad JSON/empty/oversized/schema-invalid files, and deletes the rule after two-step confirmation, checking page text and the API.
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { freePort } from '../cdp.mjs';
import { assert, bearerApi, clickEnabledButton, setField, startNode, waitFor, waitForText } from '../smoke-helpers.mjs';
import { ensureE2eConsents } from '../consent-bootstrap.mjs';
import {
  setSelect, selectValue, selectAt, selectValueAt, selectCount, clickAriaButton, waitDownloadText, setFileInput,
} from '../form-helpers.mjs';

const startSmartHomeHub = async (port, dataDir, accountsPath, configPath) => {
  const hub = startNode([
    'apps/hub/src/main.ts', '--port', String(port), '--host', '127.0.0.1',
    '--accounts', accountsPath, '--data', dataDir, '--drill', 'none', '--smart-home', configPath,
  ], 'smart-home-hub');
  await waitFor(
    () => hub.out.includes('Hearth 网关已启动') || hub.err.includes('网关启动失败'),
    '智能家居场景网关启动',
    120000,
  );
  assert(!hub.err.includes('网关启动失败'), `智能家居场景网关启动失败：${hub.err.trim().slice(-500)}`);
  await waitFor(async () => {
    const health = await bearerApi(port, '/api/health', 'owner-token');
    return health.status === 200;
  }, '智能家居场景网关 /api/health 就绪', 120000);
  await ensureE2eConsents(port, 'owner-token');
  return hub;
};

export async function runSmartHomeForm({ page, tmp, accountsPath, setStep, services }) {
  setStep('智能家居 E2E：启动独立网关（两设备、无规则）');
  const configPath = join(tmp, 'smart-home.json');
  writeFileSync(configPath, JSON.stringify({
    devices: [
      { id: 'living-light', name: '客厅灯', kind: 'light', roomId: 'living' },
      { id: 'kitchen-valve', name: '厨房燃气阀', kind: 'gas-valve', roomId: 'kitchen' },
    ],
    rules: [],
  }), 'utf8');
  const port = await freePort();
  const dataDir = join(tmp, 'smart-home-data');
  mkdirSync(dataDir, { recursive: true });
  const hub = await startSmartHomeHub(port, dataDir, accountsPath, configPath);
  services.smartHomeHub = hub;
  const snapshot = async () => {
    const response = await bearerApi(port, '/api/smarthome', 'owner-token');
    assert(response.status === 200, `智能家居快照读取失败：${response.status}`);
    return response.json;
  };
  const initial = await snapshot();
  assert(initial.devices.length === 2 && initial.rules.length === 0, `初始智能家居快照不符：${JSON.stringify(initial)}`);
  const downloadDir = join(tmp, 'smart-home-download');
  mkdirSync(downloadDir, { recursive: true });
  try {
    await page.send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: downloadDir });
  } catch {
    await page.send('Page.setDownloadBehavior', { behavior: 'allow', downloadPath: downloadDir });
  }

  setStep('智能家居 E2E：owner 手动指令与设备状态联动');
  await page.send('Page.navigate', { url: `http://127.0.0.1:${port}/?token=owner-token` });
  await waitForText(page, '智能家居联动', 30000);
  await waitForText(page, '尚未配置联动规则。', 30000);
  assert(await clickEnabledButton(page, '开灯'), '未找到客厅灯“开灯”按钮');
  await waitForText(page, '客厅灯（灯）：已开 · 房间 living · 最近指令 开灯', 15000);
  const lit = await snapshot();
  const litDevice = lit.devices.find((device) => device.id === 'living-light');
  assert(
    litDevice?.level === 100 && litDevice?.lastCommand === 'on'
      && typeof litDevice?.updatedAt === 'string' && litDevice.updatedAt.length > 0,
    `开灯后设备状态不符：${JSON.stringify(litDevice)}`,
  );
  assert(await clickEnabledButton(page, '关灯'), '未找到客厅灯“关灯”按钮');
  await waitForText(page, '客厅灯（灯）：已关 · 房间 living · 最近指令 关灯', 15000);
  const unlit = await snapshot();
  const unlitDevice = unlit.devices.find((device) => device.id === 'living-light');
  assert(unlitDevice?.level === 0 && unlitDevice?.lastCommand === 'off', `关灯后设备状态不符：${JSON.stringify(unlitDevice)}`);

  setStep('智能家居 E2E：表单新建规则（校验与字段联动）');
  assert(await clickEnabledButton(page, '表单新建规则'), '未找到表单新建规则按钮');
  await waitForText(page, '规则表单（逐字段新建）', 15000);
  assert(await clickEnabledButton(page, '添加规则并保存'), '未找到添加规则并保存按钮');
  await waitForText(page, '规则名称不能为空', 15000);

  assert(await setField(page, '规则名称', '跌倒开灯'), '未能填写规则名称');
  assert(await setSelect(page, '触发类型', 'fall'), '未能选择触发类型');
  assert(await setSelect(page, '最低等级', 'severe'), '未能选择最低等级');
  assert(await setField(page, '房间 ID', 'living'), '未能填写房间 ID');
  assert(await setSelect(page, '设备', 'kitchen-valve'), '未能选择设备');
  const switched = await waitFor(async () => {
    const command = await selectValue(page, '指令');
    return command === 'close' ? command : null;
  }, '切换设备后指令自动改为关气', 15000);
  assert(switched === 'close', '切换设备后指令应为 close');
  assert(await setSelect(page, '指令', 'open'), '未能选择指令');
  assert(await setField(page, '冷却秒', '60'), '未能填写冷却秒');
  const singleRemoveDisabled = await page.evaluate(`(() => {
    const button = Array.from(document.querySelectorAll('button')).find((node) => node.getAttribute('aria-label') === '移除动作 1');
    return Boolean(button && button.disabled);
  })()`);
  assert(singleRemoveDisabled, '仅 1 个动作时“移除动作 1”应禁用');
  assert(await clickEnabledButton(page, '添加动作（1/8）'), '未找到添加动作按钮');
  const twoActions = await waitFor(async () => {
    const counts = await Promise.all([selectCount(page, '设备'), selectCount(page, '指令')]);
    return counts[0] === 2 && counts[1] === 2 ? counts : null;
  }, '添加第二个动作后出现两组设备/指令下拉', 15000);
  assert(twoActions && twoActions[0] === 2, '多动作表单应有 2 组设备/指令下拉');
  const secondDefaults = await waitFor(async () => {
    const device = await selectValueAt(page, '设备', 1);
    const command = await selectValueAt(page, '指令', 1);
    return device === 'living-light' && command === 'on' ? { device, command } : null;
  }, '第二个动作默认选中首设备与首指令', 15000);
  assert(secondDefaults.device === 'living-light' && secondDefaults.command === 'on', '第二个动作默认值不符');
  assert(await selectAt(page, '指令', 1, 'off'), '未能修改第二个动作指令');
  assert(await selectAt(page, '设备', 1, 'kitchen-valve'), '未能修改第二个动作设备');
  const secondSwitched = await waitFor(async () => {
    const device = await selectValueAt(page, '设备', 1);
    const command = await selectValueAt(page, '指令', 1);
    return device === 'kitchen-valve' && command === 'close' ? { device, command } : null;
  }, '第二个动作切换设备后指令自动改为关气', 15000);
  assert(secondSwitched.command === 'close', '第二个动作切换设备后指令应为 close');
  assert(await selectAt(page, '指令', 1, 'close'), '未能设置第二个动作指令 close');
  assert(await clickEnabledButton(page, '添加规则并保存'), '未找到添加规则并保存按钮');
  await waitForText(page, '跌倒开灯（rule-1）：fall ≥severe @living → kitchen-valve:open, kitchen-valve:close，冷却 60 s', 30000);
  const created = await snapshot();
  assert(
    created.rules.length === 1 && created.rules[0].id === 'rule-1' && created.rules[0].name === '跌倒开灯'
      && created.rules[0].trigger.type === 'fall' && created.rules[0].trigger.minSeverity === 'severe'
      && created.rules[0].trigger.roomId === 'living' && created.rules[0].actions.length === 2
      && created.rules[0].actions[0].deviceId === 'kitchen-valve' && created.rules[0].actions[0].command === 'open'
      && created.rules[0].actions[1].deviceId === 'kitchen-valve' && created.rules[0].actions[1].command === 'close'
      && created.rules[0].cooldownS === 60 && created.rules[0].enabled === true,
    `新建规则 API 字段不符：${JSON.stringify(created.rules)}`,
  );

  setStep('智能家居 E2E：启停规则与规则 JSON 编辑保存');
  assert(await clickEnabledButton(page, '停用'), '未找到规则停用按钮');
  await waitForText(page, '跌倒开灯（rule-1，已停用）：fall ≥severe @living → kitchen-valve:open, kitchen-valve:close，冷却 60 s', 15000);
  const disabledRule = await snapshot();
  assert(disabledRule.rules.length === 1 && disabledRule.rules[0].enabled === false, `停用后规则 enabled 应为 false：${JSON.stringify(disabledRule.rules[0])}`);
  assert(await clickEnabledButton(page, '启用'), '未找到规则启用按钮');
  await waitForText(page, '跌倒开灯（rule-1）：fall ≥severe @living → kitchen-valve:open, kitchen-valve:close，冷却 60 s', 15000);
  const enabledRule = await snapshot();
  assert(enabledRule.rules.length === 1 && enabledRule.rules[0].enabled === true, `启用后规则 enabled 应为 true：${JSON.stringify(enabledRule.rules[0])}`);

  assert(await clickEnabledButton(page, '编辑规则 JSON'), '未找到编辑规则 JSON 按钮');
  await waitFor(
    () => page.evaluate(`document.querySelector('textarea[aria-label="联动规则 JSON"]') !== null`),
    '规则 JSON 编辑框出现',
    15000,
  );
  assert(await setField(page, '联动规则 JSON', '{bad'), '未能填写非法规则 JSON');
  assert(await clickEnabledButton(page, '保存规则 JSON'), '未找到保存规则 JSON 按钮');
  await waitForText(page, '规则 JSON 不是合法 JSON', 15000);
  const editedJson = JSON.stringify({ rules: [{ ...created.rules[0], cooldownS: 30 }] }, null, 2);
  assert(await setField(page, '联动规则 JSON', editedJson), '未能填写合法规则 JSON');
  assert(await clickEnabledButton(page, '保存规则 JSON'), '未找到可用的保存规则 JSON 按钮');
  const savedJson = await waitFor(async () => {
    const current = await snapshot();
    return current.rules.length === 1 && current.rules[0].id === 'rule-1' && current.rules[0].name === '跌倒开灯'
      && current.rules[0].cooldownS === 30 && current.rules[0].actions.length === 2
      && current.rules[0].actions[0].command === 'open' && current.rules[0].actions[1].command === 'close'
      ? current : null;
  }, '规则 JSON 保存后冷却改为 30 s', 15000);
  assert(savedJson.rules[0].enabled === true, '规则 JSON 保存后应保持启用');
  await waitForText(page, '跌倒开灯（rule-1）：fall ≥severe @living → kitchen-valve:open, kitchen-valve:close，冷却 30 s', 15000);
  assert(
    await page.evaluate(`document.querySelector('textarea[aria-label="联动规则 JSON"]') === null`),
    '保存规则 JSON 后编辑框应关闭',
  );

  setStep('智能家居 E2E：表单编辑现有规则');
  assert(await clickEnabledButton(page, '编辑'), '未找到规则编辑按钮');
  await waitForText(page, '规则表单（编辑 rule-1）', 15000);
  const editCounts = await waitFor(async () => {
    const counts = await Promise.all([selectCount(page, '设备'), selectCount(page, '指令')]);
    return counts[0] === 2 && counts[1] === 2 ? counts : null;
  }, '编辑态载入两个动作', 15000);
  assert(editCounts && editCounts[0] === 2, '编辑多动作规则应载入 2 组设备/指令下拉');
  const removedSecond = await waitFor(async () => (await clickAriaButton(page, '移除动作 2')) ? true : null, '移除动作 2 可点击', 15000);
  assert(removedSecond, '未找到可用的移除动作 2 按钮');
  const afterRemove = await waitFor(async () => {
    const counts = await Promise.all([selectCount(page, '设备'), selectCount(page, '指令')]);
    return counts[0] === 1 && counts[1] === 1 ? counts : null;
  }, '移除第二个动作后仅剩 1 组下拉', 15000);
  assert(afterRemove && afterRemove[0] === 1, '移除动作后应仅剩 1 组下拉');
  assert(await setField(page, '规则名称', '跌倒关阀'), '未能修改规则名称');
  assert(await setSelect(page, '触发类型', 'any'), '未能改为任意告警');
  assert(await setSelect(page, '最低等级', ''), '未能清空最低等级');
  assert(await setField(page, '房间 ID', ''), '未能清空房间 ID');
  assert(await setSelect(page, '指令', 'close'), '未能修改指令');
  assert(await setField(page, '冷却秒', '0'), '未能修改冷却秒');
  assert(await clickEnabledButton(page, '保存规则修改'), '未找到保存规则修改按钮');
  await waitForText(page, '跌倒关阀（rule-1）：任意告警 → kitchen-valve:close', 30000);
  const edited = await snapshot();
  assert(
    edited.rules.length === 1 && edited.rules[0].name === '跌倒关阀' && edited.rules[0].trigger.type === 'any'
      && edited.rules[0].trigger.minSeverity === undefined && edited.rules[0].trigger.roomId === undefined
      && edited.rules[0].actions.length === 1 && edited.rules[0].actions[0].deviceId === 'kitchen-valve'
      && edited.rules[0].actions[0].command === 'close' && edited.rules[0].cooldownS === 0,
    `编辑后规则 API 字段不符：${JSON.stringify(edited.rules)}`,
  );

  setStep('智能家居 E2E：非 owner 只读面板与直接写拒绝');
  await page.send('Page.navigate', { url: `http://127.0.0.1:${port}/?token=care-token` });
  await waitForText(page, '智能家居联动', 30000);
  await waitForText(page, '跌倒关阀（rule-1）：任意告警 → kitchen-valve:close', 30000);
  await waitForText(page, '仅 owner 可手动控制设备、启停规则或重置状态。', 15000);
  const readOnly = await page.evaluate(`(() => {
    const card = Array.from(document.querySelectorAll('section.card')).find((node) => (node.querySelector('h2 span')?.textContent || '').trim() === '智能家居联动');
    const labels = card ? Array.from(card.querySelectorAll('button')).map((node) => (node.textContent || '').trim()) : [];
    return {
      hasCard: Boolean(card),
      forbidden: ['开灯', '关灯', '开阀', '停用', '启用', '编辑', '删除', '表单新建规则', '编辑规则 JSON', '重置状态', '确认重置状态', '取消重置'].filter((label) => labels.includes(label)),
      hasExport: labels.includes('导出规则 JSON') && labels.includes('导出状态快照 JSON') && labels.includes('刷新智能家居状态'),
    };
  })()`);
  assert(readOnly.hasCard, 'caregiver 页面缺少智能家居联动面板');
  assert(readOnly.forbidden.length === 0, `非 owner 不应看到 owner 专属按钮：${readOnly.forbidden.join('、')}`);
  assert(readOnly.hasExport, '非 owner 仍应可刷新与导出规则/状态快照');
  const deniedCommand = await bearerApi(port, '/api/smarthome/command', 'care-token', 'POST', { deviceId: 'living-light', command: 'on' });
  assert(deniedCommand.status === 403, `caregiver 手动指令应 403，实际 ${deniedCommand.status}`);
  await page.send('Page.navigate', { url: `http://127.0.0.1:${port}/?token=owner-token` });
  await waitForText(page, '智能家居联动', 30000);
  await waitForText(page, '跌倒关阀（rule-1）：任意告警 → kitchen-valve:close', 30000);

  setStep('智能家居 E2E：告警触发规则执行与导出下载落盘');
  assert(await clickEnabledButton(page, '开阀'), '未找到厨房燃气阀“开阀”按钮');
  await waitForText(page, '厨房燃气阀（燃气阀）：已开启 · 房间 kitchen · 最近指令 打开', 15000);
  const opened = await snapshot();
  const openedValve = opened.devices.find((device) => device.id === 'kitchen-valve');
  assert(openedValve?.level === 100 && openedValve?.lastCommand === 'open', `开阀后设备状态不符：${JSON.stringify(openedValve)}`);
  const ingested = await bearerApi(port, '/api/alerts/ingest', 'owner-token', 'POST', {
    events: [{
      id: 'smarthome-e2e-fall', type: 'fall', severity: 'severe', phase: 'raised', t: 10,
      pos: [1, 1], roomId: 'living', message: '智能家居 E2E 触发跌倒', evidence: ['E2E 注入'], modalities: ['rf'],
    }],
  });
  assert(ingested.status === 200, `智能家居场景注入告警失败：${ingested.status} ${JSON.stringify(ingested.json)}`);
  const fired = await waitFor(async () => {
    const current = await snapshot();
    return current.executions.length === 1 && current.executions[0].ruleId === 'rule-1'
      && current.executions[0].deviceId === 'kitchen-valve' && current.executions[0].command === 'close'
      && current.executions[0].ok === true
      && current.devices.find((device) => device.id === 'kitchen-valve')?.level === 0
      ? current : null;
  }, '告警触发规则关气并生成执行记录', 15000);
  assert(fired.executions[0].id === 'exec-1' && fired.executions[0].ruleName === '跌倒关阀', `执行记录字段不符：${JSON.stringify(fired.executions[0])}`);
  assert(fired.executions[0].detail.includes('level 100 → 0'), `执行记录 detail 应含 level 100 → 0：${fired.executions[0].detail}`);
  assert(await clickEnabledButton(page, '刷新智能家居状态'), '未找到刷新智能家居状态按钮');
  await waitForText(page, '规则「跌倒关阀」因告警', 15000);
  await waitForText(page, '厨房燃气阀（燃气阀）：已关闭（关气） · 房间 kitchen · 最近指令 关闭', 15000);

  assert(await clickEnabledButton(page, '导出规则 JSON'), '未找到导出规则 JSON 按钮');
  const rulesText = await waitDownloadText(
    downloadDir,
    'smart-home-rules.json',
    (text) => text.includes('"rules"') && !text.includes('owner-token') && !text.includes('undefined'),
    '规则 JSON 落盘',
  );
  const rulesDoc = JSON.parse(rulesText);
  assert(Object.keys(rulesDoc).join(',') === 'rules', `规则 JSON 顶层应仅含 rules：${rulesText}`);
  assert(
    Array.isArray(rulesDoc.rules) && rulesDoc.rules.length === 1 && rulesDoc.rules[0].id === 'rule-1'
      && rulesDoc.rules[0].name === '跌倒关阀' && rulesDoc.rules[0].trigger.type === 'any'
      && rulesDoc.rules[0].actions.length === 1 && rulesDoc.rules[0].actions[0].deviceId === 'kitchen-valve'
      && rulesDoc.rules[0].actions[0].command === 'close' && rulesDoc.rules[0].cooldownS === 0,
    `规则 JSON 内容不符：${rulesText}`,
  );

  assert(await clickEnabledButton(page, '导出状态快照 JSON'), '未找到导出状态快照 JSON 按钮');
  const snapshotText = await waitDownloadText(
    downloadDir,
    'smart-home-snapshot.json',
    (text) => text.includes('"schemaVersion": 1') && text.includes('"driver": "virtual"')
      && !text.includes('owner-token') && !text.includes('undefined'),
    '状态快照 JSON 落盘',
  );
  const snapshotDoc = JSON.parse(snapshotText);
  assert(
    Object.keys(snapshotDoc).sort().join(',') === 'exportedAt,schemaVersion,snapshot'
      && snapshotDoc.schemaVersion === 1 && typeof snapshotDoc.exportedAt === 'string' && snapshotDoc.exportedAt.length > 0
      && snapshotDoc.exportedAt === snapshotDoc.snapshot?.at,
    `状态快照信封不符：${snapshotText.slice(0, 160)}`,
  );
  const docSnap = snapshotDoc.snapshot;
  assert(
    docSnap.driver === 'virtual' && docSnap.devices.length === 2 && docSnap.rules.length === 1 && docSnap.executions.length === 1,
    `状态快照内容不符：${JSON.stringify({ devices: docSnap.devices?.length, rules: docSnap.rules?.length, executions: docSnap.executions?.length })}`,
  );
  assert(
    docSnap.executions[0].id === 'exec-1' && docSnap.executions[0].ruleId === 'rule-1' && docSnap.executions[0].detail.includes('level 100 → 0'),
    `状态快照执行记录不符：${JSON.stringify(docSnap.executions[0])}`,
  );
  const exportedValve = docSnap.devices.find((device) => device.id === 'kitchen-valve');
  const exportedLight = docSnap.devices.find((device) => device.id === 'living-light');
  assert(
    exportedValve?.kind === 'gas-valve' && exportedValve?.level === 0 && exportedValve?.lastCommand === 'close',
    `状态快照燃气阀不符：${JSON.stringify(exportedValve)}`,
  );
  assert(
    exportedLight?.kind === 'light' && exportedLight?.level === 0 && exportedLight?.lastCommand === 'off',
    `状态快照客厅灯不符：${JSON.stringify(exportedLight)}`,
  );
  rmSync(downloadDir, { recursive: true, force: true });

  setStep('智能家居 E2E：owner 两步确认重置与取消');
  assert(await clickEnabledButton(page, '重置状态'), '未找到重置状态按钮');
  assert(await clickEnabledButton(page, '取消重置'), '未找到取消重置按钮');
  const afterCancel = await snapshot();
  assert(afterCancel.executions.length === 1, `取消重置后执行记录应保留：${JSON.stringify(afterCancel.executions)}`);
  assert(await clickEnabledButton(page, '重置状态'), '未找到可用的重置状态按钮');
  assert(await clickEnabledButton(page, '确认重置状态'), '未找到确认重置状态按钮');
  await waitForText(page, '尚无规则执行记录。', 15000);
  await waitForText(page, '跌倒关阀（rule-1）：任意告警 → kitchen-valve:close', 15000);
  const reset = await snapshot();
  assert(reset.rules.length === 1 && reset.executions.length === 0, `重置后应保留规则并清空执行：${JSON.stringify({ rules: reset.rules.length, executions: reset.executions.length })}`);
  assert(
    reset.devices.every((device) => device.level === 0 && device.lastCommand === undefined && device.updatedAt === undefined),
    `重置后设备应归零且无指令记录：${JSON.stringify(reset.devices)}`,
  );

  setStep('智能家居 E2E：从文件载入规则（坏扩展名与合法 JSON）');
  const badFile = join(tmp, 'smart-home-import-bad.txt');
  writeFileSync(badFile, '{"rules":[]}', 'utf8');
  const importFile = join(tmp, 'smart-home-import.json');
  writeFileSync(importFile, JSON.stringify({
    rules: [{
      id: 'rule-import', name: '导入规则', enabled: true, trigger: { type: 'any' },
      actions: [{ deviceId: 'living-light', command: 'on' }],
    }],
  }, null, 2), 'utf8');
  assert(await setFileInput(page, [badFile]), '未找到智能家居规则文件输入框');
  await waitForText(page, '请选择 .json 格式的规则文件', 15000);
  const afterBadFile = await snapshot();
  assert(afterBadFile.rules.length === 1 && afterBadFile.rules[0].id === 'rule-1', '坏扩展名规则文件不应改动已有规则');
  const editorStillClosed = await page.evaluate(`document.querySelector('textarea[aria-label="联动规则 JSON"]') === null`);
  assert(editorStillClosed, '坏扩展名规则文件不应打开规则 JSON 编辑框');
  assert(await setFileInput(page, [importFile]), '未找到智能家居规则文件输入框');
  const draft = await waitFor(async () => {
    const value = await page.evaluate(`(() => {
      const element = document.querySelector('textarea[aria-label="联动规则 JSON"]');
      return element ? element.value : null;
    })()`);
    return typeof value === 'string' && value.includes('"rule-import"') && value.includes('"导入规则"') ? value : null;
  }, '合法规则文件载入编辑框', 15000);
  assert(draft.includes('"living-light"') && draft.includes('"on"'), `规则文件草稿内容不符：${draft}`);
  const beforeImportSave = await snapshot();
  assert(
    beforeImportSave.rules.length === 1 && beforeImportSave.rules[0].id === 'rule-1',
    '从文件载入规则后不应自动保存',
  );
  assert(await clickEnabledButton(page, '保存规则 JSON'), '未找到保存规则 JSON 按钮');
  await waitFor(async () => {
    const current = await snapshot();
    return current.rules.length === 1 && current.rules[0].id === 'rule-import' && current.rules[0].name === '导入规则'
      && current.rules[0].trigger.type === 'any' && current.rules[0].actions.length === 1
      && current.rules[0].actions[0].deviceId === 'living-light' && current.rules[0].actions[0].command === 'on'
      ? current : null;
  }, '规则文件保存后整表替换为导入规则', 15000);
  await waitForText(page, '导入规则（rule-import）：任意告警 → living-light:on', 15000);
  assert(
    await page.evaluate(`document.querySelector('textarea[aria-label="联动规则 JSON"]') === null`),
    '保存导入规则后编辑框应关闭',
  );

  setStep('智能家居 E2E：两步确认删除规则');
  assert(await clickEnabledButton(page, '删除'), '未找到规则删除按钮');
  assert(await clickEnabledButton(page, '确认删除'), '未找到确认删除按钮');
  await waitForText(page, '尚未配置联动规则。', 30000);
  const cleared = await snapshot();
  assert(cleared.rules.length === 0, `删除后规则应为空：${JSON.stringify(cleared.rules)}`);

  setStep('智能家居 E2E：表单 8 动作上限与坏 JSON 文件');
  assert(await clickEnabledButton(page, '表单新建规则'), '未找到表单新建规则按钮');
  await waitForText(page, '规则表单（逐字段新建）', 15000);
  assert(await setField(page, '规则名称', '上限测试'), '未能填写规则名称');
  for (let count = 1; count < 8; count += 1) {
    assert(await clickEnabledButton(page, `添加动作（${count}/8）`), `未找到添加动作按钮（${count}/8）`);
    await waitFor(async () => {
      const counts = await Promise.all([selectCount(page, '设备'), selectCount(page, '指令')]);
      return counts[0] === count + 1 && counts[1] === count + 1;
    }, `添加第 ${count + 1} 个动作后出现 ${count + 1} 组下拉`, 15000);
  }
  const capped = await page.evaluate(`(() => {
    const add = Array.from(document.querySelectorAll('button')).find((node) => node.getAttribute('aria-label') === '添加动作');
    const removes = Array.from(document.querySelectorAll('button')).filter((node) => (node.getAttribute('aria-label') || '').startsWith('移除动作 '));
    return { text: add ? (add.textContent || '').trim() : null, disabled: add ? add.disabled : null, removes: removes.length };
  })()`);
  assert(capped.text === '添加动作（8/8）' && capped.disabled === true && capped.removes === 8, `8 动作上限状态不符：${JSON.stringify(capped)}`);
  await page.evaluate(`new Promise((resolve) => {
    const add = Array.from(document.querySelectorAll('button')).find((node) => node.getAttribute('aria-label') === '添加动作');
    add.click();
    setTimeout(resolve, 150);
  })`);
  assert((await selectCount(page, '设备')) === 8 && (await selectCount(page, '指令')) === 8, '禁用状态下点击添加动作不应再增加动作');
  assert(await clickAriaButton(page, '移除动作 8'), '未找到移除动作 8 按钮');
  const afterActionRemove = await waitFor(() => page.evaluate(`(() => {
    const add = Array.from(document.querySelectorAll('button')).find((node) => node.getAttribute('aria-label') === '添加动作');
    const removes = Array.from(document.querySelectorAll('button')).filter((node) => (node.getAttribute('aria-label') || '').startsWith('移除动作 '));
    return add && (add.textContent || '').trim() === '添加动作（7/8）' && !add.disabled && removes.length === 7
      ? { text: (add.textContent || '').trim(), removes: removes.length } : null;
  })()`), '移除第 8 个动作后上限按钮恢复为 7/8 可用', 15000);
  assert(afterActionRemove.removes === 7, '移除动作后应剩 7 组动作');
  assert(await clickEnabledButton(page, '取消'), '未找到规则表单取消按钮');
  await waitFor(() => page.evaluate(`document.querySelector('input[aria-label="规则名称"]') === null`), '取消后规则表单字段关闭', 15000);
  assert((await snapshot()).rules.length === 0, '取消表单不应保存规则');

  const badJsonFile = join(tmp, 'smart-home-import-bad-json.json');
  writeFileSync(badJsonFile, '{bad', 'utf8');
  const emptyFile = join(tmp, 'smart-home-empty.json');
  writeFileSync(emptyFile, '', 'utf8');
  assert(await setFileInput(page, [badJsonFile]), '未找到智能家居规则文件输入框');
  await waitForText(page, '规则 JSON 不是合法 JSON', 15000);
  const badDraft = await page.evaluate(`(() => {
    const element = document.querySelector('textarea[aria-label="联动规则 JSON"]');
    return element ? element.value : null;
  })()`);
  assert(badDraft === '{bad', `坏 JSON 文件应原样载入编辑框供修正：${JSON.stringify(badDraft)}`);
  assert((await snapshot()).rules.length === 0, '坏 JSON 文件不应改动规则');
  assert(await clickEnabledButton(page, '取消'), '未找到坏 JSON 编辑框取消按钮');
  await waitFor(() => page.evaluate(`document.querySelector('textarea[aria-label="联动规则 JSON"]') === null`), '取消后坏 JSON 编辑框关闭', 15000);
  assert(await setFileInput(page, [emptyFile]), '未找到智能家居规则文件输入框');
  await waitForText(page, '规则文件为空', 15000);
  assert(await page.evaluate(`document.querySelector('textarea[aria-label="联动规则 JSON"]') === null`), '空规则文件不应打开编辑框');
  assert((await snapshot()).rules.length === 0, '空规则文件不应改动规则');

  setStep('智能家居 E2E：规则文件超大与合法 JSON 结构错误');
  const oversizedFile = join(tmp, 'smart-home-import-oversized.json');
  writeFileSync(oversizedFile, JSON.stringify({ rules: [], padding: 'x'.repeat(64 * 1024) }), 'utf8');
  assert(await setFileInput(page, [oversizedFile]), '未找到智能家居规则文件输入框');
  await waitForText(page, '规则文件过大（最多 64 KiB）', 15000);
  assert(await page.evaluate(`document.querySelector('textarea[aria-label="联动规则 JSON"]') === null`), '超大规则文件不应打开规则 JSON 编辑框');
  assert((await snapshot()).rules.length === 0, '超大规则文件不应改动规则');
  const schemaBadFile = join(tmp, 'smart-home-import-schema-bad.json');
  writeFileSync(schemaBadFile, JSON.stringify({ rules: [{ id: 'bad id', name: '坏规则', actions: [] }] }), 'utf8');
  assert(await setFileInput(page, [schemaBadFile]), '未找到智能家居规则文件输入框');
  const schemaBadDraft = await waitFor(async () => {
    const value = await page.evaluate(`(() => {
      const element = document.querySelector('textarea[aria-label="联动规则 JSON"]');
      return element ? element.value : null;
    })()`);
    return typeof value === 'string' && value.includes('bad id') ? value : null;
  }, '结构不合法的规则 JSON 文件原文载入编辑框', 15000);
  assert(schemaBadDraft.includes('"坏规则"'), `结构不合法草稿应保留原文：${schemaBadDraft}`);
  await waitForText(page, '规则不合法：', 15000);
  assert(await clickEnabledButton(page, '保存规则 JSON'), '未找到保存规则 JSON 按钮');
  await waitFor(async () => {
    const current = await snapshot();
    const stillOpen = await page.evaluate(`document.querySelector('textarea[aria-label="联动规则 JSON"]') !== null`);
    return current.rules.length === 0 && stillOpen;
  }, '结构不合法规则保存应被拒且编辑框保持打开', 15000);
  await waitForText(page, '规则不合法：', 15000);
  assert(await clickEnabledButton(page, '取消'), '未找到结构不合法草稿的取消按钮');
  await waitFor(() => page.evaluate(`document.querySelector('textarea[aria-label="联动规则 JSON"]') === null`), '取消后结构不合法草稿编辑框关闭', 15000);
  assert((await snapshot()).rules.length === 0, '取消结构不合法草稿不应改动规则');

  const errors = await page.evaluate('window.__hearthErrors || []');
  assert(errors.length === 0, `智能家居面板页面控制台有错误：${errors.join(' | ')}`);
}

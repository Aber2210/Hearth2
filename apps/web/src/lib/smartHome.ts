// Smart-home presentation helpers (F15-01 / WU-152): Chinese summaries for simulated devices, rules, rule
// executions and manual command buttons. Pure functions, shared by the panel and its unit tests.

import { SmartRuleSchema, SmartRulesReplaceInputSchema } from '@hearth/protocol';
import type { SmartCommand, SmartDevice, SmartExecution, SmartHomeSnapshot, SmartRule, SmartTriggerType } from '@hearth/protocol';
import type { Severity } from '@hearth/fusion';
import { ALERT_LABEL, SEVERITY_LABEL } from './text.ts';

export const SMART_KIND_LABEL: Record<SmartDevice['kind'], string> = {
  light: '灯', 'gas-valve': '燃气阀', curtain: '窗帘',
};

export const SMART_COMMAND_LABEL: Record<SmartCommand, string> = {
  on: '开灯', off: '关灯', open: '打开', close: '关闭',
};

export const SMART_DEVICE_COMMANDS: Record<SmartDevice['kind'], readonly { command: SmartCommand; label: string }[]> = {
  light: [{ command: 'on', label: '开灯' }, { command: 'off', label: '关灯' }],
  'gas-valve': [{ command: 'close', label: '关气' }, { command: 'open', label: '开阀' }],
  curtain: [{ command: 'open', label: '拉开' }, { command: 'close', label: '合上' }],
};

export function describeSmartDevice(device: SmartDevice): string {
  const kind = SMART_KIND_LABEL[device.kind];
  const state = device.kind === 'light'
    ? (device.level > 0 ? '已开' : '已关')
    : device.kind === 'gas-valve'
      ? (device.level > 0 ? '已开启' : '已关闭（关气）')
      : `开度 ${device.level}%`;
  const command = device.lastCommand === undefined ? '' : ` · 最近指令 ${SMART_COMMAND_LABEL[device.lastCommand]}`;
  const room = device.roomId === undefined ? '' : ` · 房间 ${device.roomId}`;
  return `${device.name}（${kind}）：${state}${room}${command}`;
}

export function describeSmartRule(rule: SmartRule): string {
  const type = rule.trigger.type === 'any' ? '任意告警' : rule.trigger.type;
  const severity = rule.trigger.minSeverity === undefined ? '' : ` ≥${rule.trigger.minSeverity}`;
  const room = rule.trigger.roomId === undefined ? '' : ` @${rule.trigger.roomId}`;
  const actions = rule.actions.map((action) => `${action.deviceId}:${action.command}`).join(', ');
  const cooldown = rule.cooldownS === undefined || rule.cooldownS === 0 ? '' : `，冷却 ${rule.cooldownS} s`;
  return `${rule.name}（${rule.id}${rule.enabled ? '' : '，已停用'}）：${type}${severity}${room} → ${actions}${cooldown}`;
}

export function describeSmartExecution(entry: SmartExecution): string {
  const drill = entry.drill ? '（演练）' : '';
  return `${entry.at} 规则「${entry.ruleName}」因告警 ${entry.alertId}（${entry.alertType}/${entry.alertSeverity}）触发：${entry.deviceId} ${entry.command} ${entry.ok ? '成功' : '失败'}（${entry.detail}）${drill}`;
}

export function summarizeSmartHome(snapshot: SmartHomeSnapshot): {
  devices: number; rules: number; enabled: number; executions: number;
} {
  return {
    devices: snapshot.devices.length,
    rules: snapshot.rules.length,
    enabled: snapshot.rules.filter((rule) => rule.enabled).length,
    executions: snapshot.executions.length,
  };
}

/** JSON document for editing/exporting the full rules table (WU-159). */
export function serializeSmartRules(rules: readonly SmartRule[]): string {
  return JSON.stringify({ rules }, null, 2);
}

/** Pretty JSON export of the complete smart-home snapshot (devices, rules, executions; WU-163). */
export function serializeSmartHomeSnapshot(snapshot: SmartHomeSnapshot): string {
  return JSON.stringify({ schemaVersion: 1, exportedAt: snapshot.at, snapshot }, null, 2);
}

/** Parse an edited rules JSON document; schema-invalid input returns a Chinese error and keeps nothing. */
export function parseSmartRulesJson(text: string): { ok: true; rules: SmartRule[] } | { ok: false; error: string } {
  let raw: unknown;
  try {
    raw = JSON.parse(text) as unknown;
  } catch {
    return { ok: false, error: '规则 JSON 不是合法 JSON' };
  }
  const parsed = SmartRulesReplaceInputSchema.safeParse(raw);
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    const path = first?.path.map(String).join('.') ?? '';
    return { ok: false, error: `规则不合法：${path === '' ? '' : `${path} `}${first?.message ?? '格式错误'}` };
  }
  return { ok: true, rules: parsed.data.rules };
}

/** Maximum rules JSON file accepted by the Web importer (matches the gateway rules request limit; WU-168). */
export const SMART_RULES_FILE_MAX_BYTES = 64 * 1024;

export type SmartRulesFileCheck = { ok: true } | { ok: false; error: string };

/** Validate a chosen rules JSON file before reading: .json, non-empty and ≤ 64 KiB (WU-168). */
export function checkSmartRulesFile(file: { name?: string; size?: number }): SmartRulesFileCheck {
  const name = typeof file.name === 'string' ? file.name.trim() : '';
  if (!name.toLowerCase().endsWith('.json')) {
    return { ok: false, error: '请选择 .json 格式的规则文件' };
  }
  const size = file.size;
  if (typeof size !== 'number' || !Number.isFinite(size) || size <= 0) {
    return { ok: false, error: '规则文件为空' };
  }
  if (size > SMART_RULES_FILE_MAX_BYTES) {
    return { ok: false, error: '规则文件过大（最多 64 KiB）' };
  }
  return { ok: true };
}

/** Trigger options for the rule form: any alert or one concrete anomaly type (WU-176). */
export const SMART_TRIGGER_TYPE_OPTIONS: readonly { value: SmartTriggerType; label: string }[] = [
  { value: 'any', label: '任意告警' },
  ...(Object.keys(ALERT_LABEL) as Exclude<SmartTriggerType, 'any'>[]).map((value) => ({ value, label: ALERT_LABEL[value] })),
];

/** Minimum alert severity options for the rule form (empty string means no minimum) (WU-176). */
export const SMART_SEVERITY_OPTIONS: readonly { value: Severity; label: string }[] = [
  { value: 'info', label: SEVERITY_LABEL.info },
  { value: 'warning', label: SEVERITY_LABEL.warning },
  { value: 'severe', label: SEVERITY_LABEL.severe },
  { value: 'critical', label: SEVERITY_LABEL.critical },
];

export interface SmartRuleFormAction {
  deviceId: string;
  command: SmartCommand;
}

export const SMART_RULE_MAX_ACTIONS = 8;

export interface SmartRuleForm {
  id: string;
  name: string;
  enabled: boolean;
  triggerType: SmartTriggerType;
  minSeverity: '' | Severity;
  roomId: string;
  actions: SmartRuleFormAction[];
  cooldownS: string;
}

/** Next unused `rule-N` id for a new rule form (WU-176). */
export function nextSmartRuleId(rules: readonly SmartRule[]): string {
  const used = new Set(rules.map((rule) => rule.id));
  let index = rules.length + 1;
  while (used.has(`rule-${index}`)) index += 1;
  return `rule-${index}`;
}

/** Commands accepted by the selected device kind, or empty when the device is unknown (WU-176). */
export function smartCommandsForDevice(
  devices: readonly SmartDevice[],
  deviceId: string,
): readonly { command: SmartCommand; label: string }[] {
  const device = devices.find((entry) => entry.id === deviceId);
  return device === undefined ? [] : SMART_DEVICE_COMMANDS[device.kind];
}

/** Default action for the rule form: first device and its first compatible command (WU-176/198). */
export function emptySmartFormAction(devices: readonly SmartDevice[]): SmartRuleFormAction {
  const device = devices[0];
  const commands = device === undefined ? [] : SMART_DEVICE_COMMANDS[device.kind];
  return { deviceId: device?.id ?? '', command: commands[0]?.command ?? 'on' };
}

/** Fresh rule form defaults: next id, any trigger and one default action (WU-176/198). */
export function emptySmartRuleForm(devices: readonly SmartDevice[], rules: readonly SmartRule[]): SmartRuleForm {
  return {
    id: nextSmartRuleId(rules), name: '', enabled: true, triggerType: 'any', minSeverity: '', roomId: '',
    actions: [emptySmartFormAction(devices)], cooldownS: '',
  };
}

/** Build and schema-validate one rule from the form; id/name/device/command/cooldown errors are Chinese (WU-176/177). */
export function buildSmartRuleFromForm(
  form: SmartRuleForm,
  devices: readonly SmartDevice[],
  existingRules: readonly SmartRule[] = [],
  editingId: string | null = null,
): { ok: true; rule: SmartRule } | { ok: false; error: string } {
  const id = form.id.trim();
  const name = form.name.trim();
  if (id === '') return { ok: false, error: '规则 ID 不能为空' };
  if (name === '') return { ok: false, error: '规则名称不能为空' };
  if (id !== editingId && existingRules.some((rule) => rule.id === id)) {
    return { ok: false, error: `规则 ID「${id}」已存在` };
  }
  if (form.actions.length === 0) return { ok: false, error: '至少需要 1 个动作' };
  if (form.actions.length > SMART_RULE_MAX_ACTIONS) {
    return { ok: false, error: `规则最多 ${SMART_RULE_MAX_ACTIONS} 个动作` };
  }
  const actions: SmartRuleFormAction[] = [];
  for (const action of form.actions) {
    const device = devices.find((entry) => entry.id === action.deviceId.trim());
    if (device === undefined) return { ok: false, error: '请选择一台已配置的设备' };
    if (!SMART_DEVICE_COMMANDS[device.kind].some((item) => item.command === action.command)) {
      return { ok: false, error: `设备「${device.name}」不支持该指令` };
    }
    actions.push({ deviceId: device.id, command: action.command });
  }
  let cooldownS: number | undefined;
  const cooldownText = form.cooldownS.trim();
  if (cooldownText !== '') {
    if (!/^\d+$/.test(cooldownText) || Number(cooldownText) > 86400) {
      return { ok: false, error: '冷却时间需为 0–86400 的整数秒（留空表示不冷却）' };
    }
    cooldownS = Number(cooldownText);
  }
  const roomId = form.roomId.trim();
  const parsed = SmartRuleSchema.safeParse({
    id, name, enabled: form.enabled,
    trigger: {
      type: form.triggerType,
      ...(form.minSeverity === '' ? {} : { minSeverity: form.minSeverity }),
      ...(roomId === '' ? {} : { roomId }),
    },
    actions,
    ...(cooldownS === undefined ? {} : { cooldownS }),
  });
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    const path = first?.path.map(String).join('.') ?? '';
    return { ok: false, error: `规则不合法：${path === '' ? '' : `${path} `}${first?.message ?? '格式错误'}` };
  }
  return { ok: true, rule: parsed.data };
}

/** True when the rule has 1–8 actions, so the multi-action form edits it without losing actions (WU-177/198). */
export function canEditSmartRuleViaForm(rule: SmartRule): boolean {
  return rule.actions.length >= 1 && rule.actions.length <= SMART_RULE_MAX_ACTIONS;
}

/** Fill the rule form from an existing rule, copying every action in order (WU-177/198). */
export function smartRuleFormFromRule(rule: SmartRule): SmartRuleForm {
  return {
    id: rule.id, name: rule.name, enabled: rule.enabled, triggerType: rule.trigger.type,
    minSeverity: rule.trigger.minSeverity ?? '', roomId: rule.trigger.roomId ?? '',
    actions: rule.actions.map((action) => ({ deviceId: action.deviceId, command: action.command })),
    cooldownS: rule.cooldownS === undefined ? '' : String(rule.cooldownS),
  };
}

/** Copy of the rules table without the given rule id, for delete + replace updates (WU-177). */
export function withoutSmartRule(rules: readonly SmartRule[], ruleId: string): SmartRule[] {
  return rules.filter((rule) => rule.id !== ruleId);
}

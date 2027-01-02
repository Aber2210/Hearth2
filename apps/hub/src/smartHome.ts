// Smart-home linkage engine (F15-01 / WU-152): turns matching hub alerts into actuator commands for lights,
// gas valves and curtains. It drives a built-in simulated actuator ('virtual') only; real Matter/HomeKit bridges
// are optional and not implemented here. Every rule firing and manual command is written to the audit journal.

import {
  SmartDeviceConfigSchema, SmartRulesReplaceInputSchema,
  type AlertRecord, type SmartCommand, type SmartDevice, type SmartDeviceConfig, type SmartDeviceKind,
  type SmartExecution, type SmartHomeSnapshot, type SmartRule,
} from '@hearth/protocol';
import type { AnomalyType, Severity } from '@hearth/fusion';
import type { Journal } from './journal.ts';
import { loadSmartHomeState, writeSmartHomeState, type SavedSmartDeviceState } from './smartHomeState.ts';

export interface SmartHomeActor {
  by: string;
  role: string;
}

export interface SmartHomeOptions {
  journal: Journal;
  devices?: readonly SmartDeviceConfig[];
  rules?: readonly SmartRule[];
  /** Fire rules for alerts raised during a drill (simulated actuators only; default false). */
  allowDuringDrills?: boolean;
  /** ISO clock for timestamps; defaults to the wall clock. */
  now?: () => string;
  /** How many recent executions to keep in the snapshot (default 50, clamped 1–200). */
  historyLimit?: number;
  /** Optional JSON file for device states, effective rules and executions across restarts (WU-154). */
  stateFile?: string;
  /** Persist to stateFile when provided (default true; false disables both loading and writing). */
  persist?: boolean;
}

export interface SmartHomeService {
  /** Current devices, rules and recent executions (newest first); reads write no audit entry. */
  snapshot(): SmartHomeSnapshot;
  /** Replace all rules atomically after validation; throws a Chinese message when invalid. */
  setRules(input: unknown, actor?: SmartHomeActor): SmartRule[];
  /** Manually command one device; returns its new state; throws a Chinese message when invalid. */
  command(deviceId: string, command: SmartCommand, actor: SmartHomeActor): SmartDevice;
  /** Reset simulated actuators to level 0, clear executions and firing memory while keeping rules. */
  reset(actor: SmartHomeActor): SmartHomeSnapshot;
  /** Apply matching rules to changed alert records; returns the executions created by this call. */
  fire(records: readonly AlertRecord[], context: { drill: boolean }): SmartExecution[];
}

const COMMAND_LABEL: Record<SmartCommand, string> = { on: '开灯', off: '关灯', open: '打开', close: '关闭' };
const LEVEL_OF: Record<SmartCommand, number> = { on: 100, off: 0, open: 100, close: 0 };
const COMPATIBLE: Record<SmartDeviceKind, readonly SmartCommand[]> = {
  light: ['on', 'off'],
  'gas-valve': ['open', 'close'],
  curtain: ['open', 'close'],
};
const SEVERITY_RANK: Record<Severity, number> = { info: 0, warning: 1, severe: 2, critical: 3 };
const MAX_DEVICES = 64;
const FIRED_KEYS = 500;

interface DeviceState {
  config: SmartDeviceConfig;
  level: number;
  lastCommand?: SmartCommand;
  updatedAt?: string;
}

const issueText = (error: { issues: readonly { path: readonly PropertyKey[]; message: string }[] }): string => {
  const first = error.issues[0];
  const path = first?.path.map(String).join('.') ?? '';
  return `${path === '' ? '' : `${path}：`}${first?.message ?? '格式错误'}`;
};

const copyRule = (rule: SmartRule): SmartRule => ({
  ...rule,
  trigger: { ...rule.trigger },
  actions: rule.actions.map((action) => ({ ...action })),
});

const copyDevice = (state: DeviceState): SmartDevice => ({
  ...state.config,
  level: state.level,
  ...(state.lastCommand === undefined ? {} : { lastCommand: state.lastCommand }),
  ...(state.updatedAt === undefined ? {} : { updatedAt: state.updatedAt }),
});

export function createSmartHomeService(options: SmartHomeOptions): SmartHomeService {
  const journal = options.journal;
  const now = options.now ?? (() => new Date().toISOString());
  const allowDuringDrills = options.allowDuringDrills === true;
  const historyLimit = Math.min(200, Math.max(1, Math.floor(options.historyLimit ?? 50)));
  const stateFile = options.persist === false ? undefined : options.stateFile;
  const devices = new Map<string, DeviceState>();
  const deviceKinds = new Map<string, SmartDeviceKind>();
  for (const raw of options.devices ?? []) {
    const parsed = SmartDeviceConfigSchema.safeParse(raw);
    if (!parsed.success) throw new Error(`智能家居设备配置不合法：${issueText(parsed.error)}`);
    if (devices.has(parsed.data.id)) throw new Error(`智能家居设备 id 重复：${parsed.data.id}`);
    if (devices.size >= MAX_DEVICES) throw new Error(`智能家居设备最多 ${MAX_DEVICES} 个`);
    devices.set(parsed.data.id, { config: parsed.data, level: 0 });
    deviceKinds.set(parsed.data.id, parsed.data.kind);
  }

  const validateRules = (input: unknown): SmartRule[] => {
    const parsed = SmartRulesReplaceInputSchema.safeParse(input);
    if (!parsed.success) throw new Error(`智能家居规则不合法：${issueText(parsed.error)}`);
    const ids = new Set<string>();
    for (const rule of parsed.data.rules) {
      if (ids.has(rule.id)) throw new Error(`智能家居规则 id 重复：${rule.id}`);
      ids.add(rule.id);
      for (const action of rule.actions) {
        const device = devices.get(action.deviceId);
        if (!device) throw new Error(`规则 ${rule.id} 引用了未知设备：${action.deviceId}`);
        const kind: SmartDeviceKind = device.config.kind;
        if (!COMPATIBLE[kind].includes(action.command)) {
          throw new Error(`规则 ${rule.id} 的指令 ${action.command} 不适用于 ${kind} 设备 ${action.deviceId}`);
        }
      }
    }
    return parsed.data.rules.map(copyRule);
  };

  let rules: SmartRule[] = validateRules({ rules: options.rules ?? [] });
  let executions: SmartExecution[] = [];
  const fired = new Set<string>();
  const lastFiredAtS = new Map<string, number>();
  let execSeq = 0;

  if (devices.size > 0 || rules.length > 0) {
    journal.audit('smarthome.configured', { devices: devices.size, rules: rules.length, driver: 'virtual' });
  }

  if (stateFile !== undefined) {
    const loaded = loadSmartHomeState(stateFile, deviceKinds);
    if (loaded.status === 'ok') {
      try {
        const loadedRules = validateRules({ rules: loaded.state.rules });
        rules = loadedRules;
        for (const saved of loaded.state.devices) {
          const state = devices.get(saved.id);
          if (state === undefined) continue;
          state.level = saved.level;
          if (saved.lastCommand === undefined) delete state.lastCommand;
          else state.lastCommand = saved.lastCommand;
          if (saved.updatedAt === undefined) delete state.updatedAt;
          else state.updatedAt = saved.updatedAt;
        }
        executions = loaded.state.executions.slice(0, historyLimit);
        let maxSeen = loaded.state.execSeq;
        for (const entry of executions) {
          const match = /^exec-(\d+)$/.exec(entry.id);
          const seen = match?.[1] === undefined ? Number.NaN : Number(match[1]);
          if (Number.isSafeInteger(seen) && seen > maxSeen) maxSeen = seen;
        }
        execSeq = maxSeen;
        journal.audit('smarthome.state_loaded', {
          devices: loaded.state.devices.length, rules: rules.length, executions: executions.length,
        });
      } catch (error) {
        rules = validateRules({ rules: options.rules ?? [] });
        for (const state of devices.values()) {
          state.level = 0;
          delete state.lastCommand;
          delete state.updatedAt;
        }
        executions = [];
        execSeq = 0;
        journal.audit('smarthome.state_corrupt', {
          reason: error instanceof Error ? error.message : '状态文件规则引用无效',
        });
      }
    } else if (loaded.status === 'corrupt') {
      journal.audit('smarthome.state_corrupt', { reason: loaded.reason });
    }
  }

  const persistState = (): void => {
    if (stateFile === undefined) return;
    const savedDevices: SavedSmartDeviceState[] = [...devices.values()].map((state) => ({
      id: state.config.id,
      level: state.level,
      ...(state.lastCommand === undefined ? {} : { lastCommand: state.lastCommand }),
      ...(state.updatedAt === undefined ? {} : { updatedAt: state.updatedAt }),
    }));
    const saved = writeSmartHomeState(stateFile, {
      version: 1,
      savedAt: now(),
      execSeq,
      devices: savedDevices,
      rules: rules.map(copyRule),
      executions: executions.map((entry) => ({ ...entry })),
    });
    if (!saved) journal.audit('smarthome.state_write_failed', { devices: devices.size, rules: rules.length });
  };

  const applyCommand = (state: DeviceState, command: SmartCommand, atIso: string): { from: number; to: number } => {
    const from = state.level;
    const to = LEVEL_OF[command];
    state.level = to;
    state.lastCommand = command;
    state.updatedAt = atIso;
    return { from, to };
  };

  const matches = (rule: SmartRule, record: AlertRecord): boolean => {
    if (!rule.enabled) return false;
    const trigger = rule.trigger;
    if (trigger.type !== 'any' && trigger.type !== record.type) return false;
    if (trigger.minSeverity !== undefined && SEVERITY_RANK[record.severity] < SEVERITY_RANK[trigger.minSeverity]) return false;
    if (trigger.roomId !== undefined && trigger.roomId !== record.roomId) return false;
    return true;
  };

  const snapshot = (): SmartHomeSnapshot => ({
    at: now(),
    driver: 'virtual',
    devices: [...devices.values()].map(copyDevice),
    rules: rules.map(copyRule),
    executions: executions.map((entry) => ({ ...entry })),
  });

  return {
    snapshot,

    setRules(input: unknown, actor?: SmartHomeActor): SmartRule[] {
      const next = validateRules(input);
      rules = next;
      journal.audit('smarthome.rules_updated', {
        count: rules.length,
        enabled: rules.filter((rule) => rule.enabled).length,
        ...(actor === undefined ? {} : { by: actor.by, role: actor.role }),
      });
      persistState();
      return rules.map(copyRule);
    },

    command(deviceId: string, command: SmartCommand, actor: SmartHomeActor): SmartDevice {
      const state = devices.get(deviceId);
      if (!state) throw new Error(`未知智能家居设备：${deviceId}`);
      const kind: SmartDeviceKind = state.config.kind;
      if (!COMPATIBLE[kind].includes(command)) {
        throw new Error(`设备 ${deviceId}（${kind}）不支持指令 ${command}`);
      }
      const atIso = now();
      const { from, to } = applyCommand(state, command, atIso);
      journal.audit('smarthome.command', {
        deviceId, kind, command, fromLevel: from, toLevel: to, by: actor.by, role: actor.role,
      });
      persistState();
      return copyDevice(state);
    },

    reset(actor: SmartHomeActor): SmartHomeSnapshot {
      for (const state of devices.values()) {
        state.level = 0;
        delete state.lastCommand;
        delete state.updatedAt;
      }
      const executionsCleared = executions.length;
      executions = [];
      fired.clear();
      lastFiredAtS.clear();
      journal.audit('smarthome.state_reset', {
        devices: devices.size,
        rules: rules.length,
        executionsCleared,
        by: actor.by,
        role: actor.role,
      });
      persistState();
      return snapshot();
    },

    fire(records: readonly AlertRecord[], context: { drill: boolean }): SmartExecution[] {
      if (rules.length === 0 || (context.drill && !allowDuringDrills)) return [];
      const atIso = now();
      const created: SmartExecution[] = [];
      for (const record of records) {
        if (record.status === 'closed') continue;
        for (const rule of rules) {
          if (!matches(rule, record)) continue;
          const key = `${rule.id}\u0000${record.id}\u0000${record.raisedAt}`;
          if (fired.has(key)) continue;
          const cooldownS = rule.cooldownS ?? 0;
          const last = lastFiredAtS.get(rule.id);
          if (cooldownS > 0 && last !== undefined && record.raisedAt - last < cooldownS) continue;
          fired.add(key);
          if (fired.size > FIRED_KEYS) {
            const oldest = fired.values().next().value;
            if (oldest !== undefined) fired.delete(oldest);
          }
          lastFiredAtS.set(rule.id, record.raisedAt);
          for (const action of rule.actions) {
            const state = devices.get(action.deviceId);
            if (!state) continue;
            const { from, to } = applyCommand(state, action.command, atIso);
            const detail = `${COMMAND_LABEL[action.command]}：level ${from} → ${to}`;
            const execution: SmartExecution = {
              id: `exec-${++execSeq}`,
              ruleId: rule.id,
              ruleName: rule.name,
              alertId: record.id,
              alertType: record.type as AnomalyType,
              alertSeverity: record.severity,
              deviceId: action.deviceId,
              command: action.command,
              ok: true,
              detail,
              at: atIso,
              drill: context.drill,
            };
            created.push(execution);
            journal.audit('smarthome.action', {
              ruleId: rule.id, alertId: record.id, alertType: record.type, alertSeverity: record.severity,
              deviceId: action.deviceId, command: action.command, fromLevel: from, toLevel: to, ok: true,
            });
          }
        }
      }
      if (created.length > 0) {
        executions = [...created.reverse(), ...executions].slice(0, historyLimit);
        persistState();
      }
      return created.reverse().map((entry) => ({ ...entry }));
    },
  };
}

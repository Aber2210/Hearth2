// Smart-home state persistence (F15-01 / WU-154): atomically stores simulated device states, effective rules,
// recent executions and the execution counter in dataDir/smart-home-state.json (0600). Reads are validated by
// hand + protocol schemas; corrupt files are reported to the caller and never throw out of startup.

import { existsSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  SmartExecutionSchema, SmartRulesReplaceInputSchema,
  type SmartCommand, type SmartDeviceKind, type SmartExecution, type SmartRule,
} from '@hearth/protocol';

export const SMART_HOME_STATE_FILE = 'smart-home-state.json';

export const smartHomeStateFile = (dataDir: string): string => join(dataDir, SMART_HOME_STATE_FILE);

export interface SavedSmartDeviceState {
  id: string;
  level: number;
  lastCommand?: SmartCommand;
  updatedAt?: string;
}

export interface SmartHomePersistedState {
  version: 1;
  savedAt: string;
  execSeq: number;
  devices: SavedSmartDeviceState[];
  rules: SmartRule[];
  executions: SmartExecution[];
}

export type SmartHomeStateRead =
  | { status: 'missing' }
  | { status: 'ok'; state: Omit<SmartHomePersistedState, 'version' | 'savedAt'> }
  | { status: 'corrupt'; reason: string };

const COMPATIBLE: Record<SmartDeviceKind, readonly SmartCommand[]> = {
  light: ['on', 'off'],
  'gas-valve': ['open', 'close'],
  curtain: ['open', 'close'],
};
const MAX_SAVED_DEVICES = 256;
const MAX_SAVED_EXECUTIONS = 200;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const isLevel = (value: unknown): value is number =>
  typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 100;
const isCommand = (value: unknown): value is SmartCommand =>
  value === 'on' || value === 'off' || value === 'open' || value === 'close';

/** Load and validate a persisted smart-home state; unknown saved device ids are ignored. */
export function loadSmartHomeState(
  file: string,
  deviceKinds: ReadonlyMap<string, SmartDeviceKind>,
): SmartHomeStateRead {
  if (!existsSync(file)) return { status: 'missing' };
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(file, 'utf8')) as unknown;
  } catch {
    return { status: 'corrupt', reason: '状态文件无法读取或不是合法的 JSON' };
  }
  if (!isRecord(raw) || raw.version !== 1 || typeof raw.savedAt !== 'string') {
    return { status: 'corrupt', reason: '状态文件版本或结构不正确' };
  }
  if (!Array.isArray(raw.devices) || !Array.isArray(raw.rules) || !Array.isArray(raw.executions)) {
    return { status: 'corrupt', reason: '状态文件缺少 devices/rules/executions 数组' };
  }
  if (typeof raw.execSeq !== 'number' || !Number.isInteger(raw.execSeq) || raw.execSeq < 0) {
    return { status: 'corrupt', reason: '状态文件 execSeq 不合法' };
  }
  if (raw.devices.length > MAX_SAVED_DEVICES || raw.executions.length > MAX_SAVED_EXECUTIONS) {
    return { status: 'corrupt', reason: '状态文件设备或执行记录过多' };
  }
  const devices: SavedSmartDeviceState[] = [];
  const seen = new Set<string>();
  for (const [index, entry] of raw.devices.entries()) {
    if (!isRecord(entry) || typeof entry.id !== 'string' || entry.id.length < 1 || entry.id.length > 64) {
      return { status: 'corrupt', reason: `状态文件 devices[${index}] 不合法` };
    }
    if (seen.has(entry.id)) return { status: 'corrupt', reason: `状态文件设备状态重复：${entry.id}` };
    seen.add(entry.id);
    if (!isLevel(entry.level)) return { status: 'corrupt', reason: `状态文件 devices[${index}].level 不合法` };
    if (entry.lastCommand !== undefined && !isCommand(entry.lastCommand)) {
      return { status: 'corrupt', reason: `状态文件 devices[${index}].lastCommand 不合法` };
    }
    if (entry.updatedAt !== undefined && typeof entry.updatedAt !== 'string') {
      return { status: 'corrupt', reason: `状态文件 devices[${index}].updatedAt 不合法` };
    }
    const kind = deviceKinds.get(entry.id);
    if (kind === undefined) continue;
    if (entry.lastCommand !== undefined && !COMPATIBLE[kind].includes(entry.lastCommand)) {
      return { status: 'corrupt', reason: `状态文件 devices[${index}] 指令与设备类型不兼容` };
    }
    devices.push({
      id: entry.id,
      level: entry.level,
      ...(entry.lastCommand === undefined ? {} : { lastCommand: entry.lastCommand }),
      ...(entry.updatedAt === undefined ? {} : { updatedAt: entry.updatedAt }),
    });
  }
  const parsedRules = SmartRulesReplaceInputSchema.safeParse({ rules: raw.rules });
  if (!parsedRules.success) {
    return { status: 'corrupt', reason: `状态文件规则不合法：${parsedRules.error.issues[0]?.message ?? '格式错误'}` };
  }
  const executions: SmartExecution[] = [];
  for (const [index, entry] of raw.executions.entries()) {
    const parsed = SmartExecutionSchema.safeParse(entry);
    if (!parsed.success) return { status: 'corrupt', reason: `状态文件 executions[${index}] 不合法` };
    executions.push(parsed.data);
  }
  return {
    status: 'ok',
    state: { execSeq: raw.execSeq, devices, rules: parsedRules.data.rules, executions },
  };
}

/** Atomically write the state file (tmp + rename, mode 0600); returns false and removes the tmp on failure. */
export function writeSmartHomeState(file: string, state: SmartHomePersistedState): boolean {
  const tmp = `${file}.tmp-${process.pid}-${Date.now().toString(36)}`;
  try {
    writeFileSync(tmp, JSON.stringify(state), { mode: 0o600 });
    renameSync(tmp, file);
    return true;
  } catch {
    try {
      unlinkSync(tmp);
    } catch {
      // Best-effort cleanup: the temporary file may already be gone.
    }
    return false;
  }
}

// Smart-home configuration file (F15-01 / WU-152): devices, rules and the drill policy for the built-in
// virtual actuator driver, read once at hub startup. Malformed JSON or schemas fail fast with a Chinese message.

import { readFileSync } from 'node:fs';
import { z } from 'zod';
import { SmartDeviceConfigSchema, SmartRuleSchema } from '@hearth/protocol';
import type { HubSmartHomeOptions } from './hubOptions.ts';

const SmartHomeFileSchema = z.object({
  devices: z.array(SmartDeviceConfigSchema).max(64).default([]),
  rules: z.array(SmartRuleSchema).max(64).default([]),
  allowDuringDrills: z.boolean().optional(),
  persist: z.boolean().optional(),
});

export function loadSmartHomeConfig(path: string): HubSmartHomeOptions {
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(path, 'utf8'));
  } catch (error) {
    throw new Error(`无法读取智能家居配置 ${path}：${error instanceof Error ? error.message : '格式错误'}`);
  }
  const parsed = SmartHomeFileSchema.safeParse(raw);
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    throw new Error(`智能家居配置不合法（${path}）：${first === undefined ? '格式错误' : first.message}`);
  }
  return {
    devices: parsed.data.devices,
    rules: parsed.data.rules,
    ...(parsed.data.allowDuringDrills === undefined ? {} : { allowDuringDrills: parsed.data.allowDuringDrills }),
    ...(parsed.data.persist === undefined ? {} : { persist: parsed.data.persist }),
  };
}

/** One-line startup summary; undefined when no smart-home configuration was supplied. */
export function describeSmartHome(config: HubSmartHomeOptions | undefined): string | undefined {
  if (config === undefined) return undefined;
  const devices = config.devices?.length ?? 0;
  const rules = config.rules?.length ?? 0;
  const enabled = (config.rules ?? []).filter((rule) => rule.enabled).length;
  return `智能家居联动：${devices} 个设备 / ${rules} 条规则（启用 ${enabled} 条），本地模拟执行器（未接入真实 Matter/HomeKit 设备；${config.allowDuringDrills === true ? '演练期间也触发' : '演练期间不触发'}），状态持久化：${config.persist === false ? '关闭' : '开启'}`;
}

// Smart-home linkage (F15-01): local automation rules that turn an alert into actuator commands for lights,
// gas valves and curtains. The hub ships one simulated actuator driver ('virtual'); real Matter/HomeKit bridges
// are optional and not implemented here. Rules are data: a trigger on alert type/severity/room, a bounded list
// of device commands, and an optional cooldown in alert-time seconds.

import { z } from 'zod';
import { ANOMALY_TYPES, SEVERITIES } from '@hearth/fusion';

export const SMART_DEVICE_KINDS = ['light', 'gas-valve', 'curtain'] as const;
export const SMART_COMMANDS = ['on', 'off', 'open', 'close'] as const;
export const SMART_TRIGGER_TYPES = ['any', ...ANOMALY_TYPES] as const;

export const SmartDeviceKindSchema = z.enum(SMART_DEVICE_KINDS);
export const SmartCommandSchema = z.enum(SMART_COMMANDS);

const id = z.string().min(1).max(64).regex(/^[A-Za-z0-9._-]+$/, '只能包含字母、数字、点、下划线与连字符');

export const SmartDeviceConfigSchema = z.object({
  id,
  name: z.string().min(1).max(64),
  kind: SmartDeviceKindSchema,
  roomId: z.string().min(1).max(64).optional(),
});

/** Device with its current actuator state; `level` is 0–100 (off/closed … on/open, curtain open percent). */
export const SmartDeviceSchema = SmartDeviceConfigSchema.extend({
  level: z.number().int().min(0).max(100),
  lastCommand: SmartCommandSchema.optional(),
  updatedAt: z.string().optional(),
});

export const SmartRuleTriggerSchema = z.object({
  type: z.enum(SMART_TRIGGER_TYPES),
  minSeverity: z.enum(SEVERITIES).optional(),
  roomId: z.string().min(1).max(64).optional(),
});

export const SmartRuleActionSchema = z.object({
  deviceId: id,
  command: SmartCommandSchema,
});

export const SmartRuleSchema = z.object({
  id,
  name: z.string().min(1).max(64),
  enabled: z.boolean(),
  trigger: SmartRuleTriggerSchema,
  actions: z.array(SmartRuleActionSchema).min(1).max(8),
  /** Minimum alert-time gap between two firings of this rule; 0/omitted fires on every matching alert. */
  cooldownS: z.number().int().min(0).max(86400).optional(),
});

/** One action carried out for an alert; `detail` is a short Chinese summary of the state transition. */
export const SmartExecutionSchema = z.object({
  id: z.string(),
  ruleId: z.string(),
  ruleName: z.string(),
  alertId: z.string(),
  alertType: z.enum(ANOMALY_TYPES),
  alertSeverity: z.enum(SEVERITIES),
  deviceId: z.string(),
  command: SmartCommandSchema,
  ok: z.boolean(),
  detail: z.string(),
  at: z.string(),
  drill: z.boolean(),
});

export const SmartHomeSnapshotSchema = z.object({
  at: z.string(),
  driver: z.literal('virtual'),
  devices: z.array(SmartDeviceSchema),
  rules: z.array(SmartRuleSchema),
  executions: z.array(SmartExecutionSchema),
});

export const SmartRulesReplaceInputSchema = z.object({
  rules: z.array(SmartRuleSchema).max(64),
});

export const SmartCommandInputSchema = z.object({
  deviceId: z.string().min(1).max(64),
  command: SmartCommandSchema,
});

export const SmartCommandResponseSchema = z.object({
  at: z.string(),
  ok: z.literal(true),
  device: SmartDeviceSchema,
});

export type SmartDeviceKind = z.infer<typeof SmartDeviceKindSchema>;
export type SmartCommand = z.infer<typeof SmartCommandSchema>;
export type SmartTriggerType = z.infer<typeof SmartRuleTriggerSchema>['type'];
export type SmartDeviceConfig = z.infer<typeof SmartDeviceConfigSchema>;
export type SmartDevice = z.infer<typeof SmartDeviceSchema>;
export type SmartRuleTrigger = z.infer<typeof SmartRuleTriggerSchema>;
export type SmartRuleAction = z.infer<typeof SmartRuleActionSchema>;
export type SmartRule = z.infer<typeof SmartRuleSchema>;
export type SmartExecution = z.infer<typeof SmartExecutionSchema>;
export type SmartHomeSnapshot = z.infer<typeof SmartHomeSnapshotSchema>;
export type SmartRulesReplaceInput = z.infer<typeof SmartRulesReplaceInputSchema>;
export type SmartCommandInput = z.infer<typeof SmartCommandInputSchema>;
export type SmartCommandResponse = z.infer<typeof SmartCommandResponseSchema>;

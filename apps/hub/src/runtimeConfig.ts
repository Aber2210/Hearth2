// Runtime adaptation threshold overrides (WU-134): read from the environment and CLI flags, passed to the
// planner, which clamps the effective values again. Malformed values are ignored so defaults stay in force.

import type { RuntimeAdaptationThresholds } from '@hearth/planner';

export type RuntimeThresholdsPatch = Partial<RuntimeAdaptationThresholds>;

interface ThresholdEntry {
  key: keyof RuntimeAdaptationThresholds;
  flag: string;
  env: string;
  label: string;
}

export const RUNTIME_THRESHOLD_ENTRIES: readonly ThresholdEntry[] = [
  { key: 'windowS', flag: '--runtime-window-s', env: 'HEARTH_RUNTIME_WINDOW_S', label: '评估窗口（秒）' },
  { key: 'baselineWindows', flag: '--runtime-baseline-windows', env: 'HEARTH_RUNTIME_BASELINE_WINDOWS', label: '基线窗口数' },
  { key: 'degradeRatio', flag: '--runtime-degrade-ratio', env: 'HEARTH_RUNTIME_DEGRADE_RATIO', label: '退化比例阈值' },
  { key: 'minReports', flag: '--runtime-min-reports', env: 'HEARTH_RUNTIME_MIN_REPORTS', label: '单窗最少上报数' },
  { key: 'confirmWindows', flag: '--runtime-confirm-windows', env: 'HEARTH_RUNTIME_CONFIRM_WINDOWS', label: '连续确认窗口数' },
  { key: 'clearAfterS', flag: '--runtime-clear-after-s', env: 'HEARTH_RUNTIME_CLEAR_AFTER_S', label: '清除等待（秒）' },
  { key: 'minGain', flag: '--runtime-min-gain', env: 'HEARTH_RUNTIME_MIN_GAIN', label: '建议最小增益' },
];

/** Only plain non-negative decimals are accepted; negatives, exponents, Infinity and blanks are ignored. */
export const parseRuntimeThresholdValue = (value: string | undefined): number | undefined => {
  const text = value?.trim() ?? '';
  if (!/^\d+(?:\.\d+)?$/.test(text)) return undefined;
  const parsed = Number(text);
  return Number.isFinite(parsed) ? parsed : undefined;
};

const flagValue = (args: readonly string[], flag: string): string | undefined => {
  const at = args.indexOf(flag);
  return at >= 0 ? args[at + 1] : undefined;
};

/** Environment first, explicit CLI flags win; entries left out or malformed stay absent (planner defaults). */
export const readRuntimeThresholds = (
  env: NodeJS.ProcessEnv,
  args: readonly string[],
): RuntimeThresholdsPatch | undefined => {
  const patch: RuntimeThresholdsPatch = {};
  for (const entry of RUNTIME_THRESHOLD_ENTRIES) {
    const fromFlag = parseRuntimeThresholdValue(flagValue(args, entry.flag));
    const fromEnv = parseRuntimeThresholdValue(env[entry.env]);
    const value = fromFlag ?? fromEnv;
    if (value !== undefined) patch[entry.key] = value;
  }
  return Object.keys(patch).length === 0 ? undefined : patch;
};

/** One-line startup summary of the overridden thresholds; undefined when nothing was configured. */
export const describeRuntimeThresholds = (patch: RuntimeThresholdsPatch | undefined): string | undefined => {
  if (patch === undefined) return undefined;
  const parts: string[] = [];
  for (const entry of RUNTIME_THRESHOLD_ENTRIES) {
    const value = patch[entry.key];
    if (value !== undefined) parts.push(`${entry.label} ${value}`);
  }
  return parts.length === 0 ? undefined : `运行期自适配阈值：${parts.join('、')}（未设项用默认值）`;
};

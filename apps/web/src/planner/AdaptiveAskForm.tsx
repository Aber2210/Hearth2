// 3D adaptive deployment parameters (F3-09 / WU-155): the four options the worker accepts, with empty
// budget/sensor fields meaning "keep the scene constraints". Values are validated by parseAdaptiveAsk on run.

import { ADAPTIVE_CELL_OPTIONS, ADAPTIVE_MIN_GAIN_OPTIONS, type AdaptiveAsk } from './adaptive.ts';

export function AdaptiveAskForm({ ask, onChange, disabled }: {
  ask: AdaptiveAsk;
  onChange: (next: AdaptiveAsk) => void;
  disabled?: boolean;
}) {
  return (
    <div className="box">
      <b>三维自适应参数</b>
      <div className="grid two">
        <label className="field">
          <span>体素网格</span>
          <select
            value={String(ask.cellM)}
            disabled={disabled}
            onChange={(event) => onChange({ ...ask, cellM: Number(event.target.value) })}
          >
            {ADAPTIVE_CELL_OPTIONS.map((value) => (
              <option key={value} value={String(value)}>
                {value.toFixed(2)} 米{value === 0.25 ? '（精细）' : '（快速）'}
              </option>
            ))}
          </select>
        </label>
        <label className="field">
          <span>最小增益</span>
          <select
            value={String(ask.minGain)}
            disabled={disabled}
            onChange={(event) => onChange({ ...ask, minGain: Number(event.target.value) })}
          >
            {ADAPTIVE_MIN_GAIN_OPTIONS.map((value) => (
              <option key={value} value={String(value)}>{value}</option>
            ))}
          </select>
        </label>
        <label className="field">
          <span>预算覆盖（元，留空沿用方案）</span>
          <input
            type="number"
            min={0}
            step={100}
            inputMode="numeric"
            placeholder="沿用方案预算"
            value={ask.budgetCny}
            disabled={disabled}
            onChange={(event) => onChange({ ...ask, budgetCny: event.target.value })}
          />
        </label>
        <label className="field">
          <span>设备上限覆盖（留空沿用方案）</span>
          <input
            type="number"
            min={1}
            max={64}
            step={1}
            inputMode="numeric"
            placeholder="1–64"
            value={ask.maxSensors}
            disabled={disabled}
            onChange={(event) => onChange({ ...ask, maxSensors: event.target.value })}
          />
        </label>
      </div>
      <p className="hint">参数仅作用于三维自适应布点（体素越细越准但更慢）；不影响 2D 方案、在线网关方案或已有结果，改动后重新点击“三维自适应布点”。</p>
    </div>
  );
}

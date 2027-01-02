// F13-04 ops Prometheus text parser and key-metric highlight rows (WU-259).
import assert from 'node:assert/strict';
import test from 'node:test';
import { OPS_METRICS_CSV_FILE, opsMetricsHighlights, parsePrometheusText, serializePrometheusCsv } from '../src/lib/opsMetricsParse.ts';

test('F13-04 Prometheus parser skips comments/malformed lines and unescapes labels (WU-259)', () => {
  const labelLine = String.raw`hearth_mode_info{mode="a\"b\\c\nd"} 1`;
  const spacedLine = '  hearth_spaced{a="two words"}  4.5  ';
  const text = [
    '# HELP hearth_up Gateway process is running',
    '# TYPE hearth_up gauge',
    '',
    'hearth_up 1',
    'hearth_alerts{status="open"} 2',
    labelLine,
    spacedLine,
    'hearth_bad',
    'hearth_bad value',
    'hearth_bad 1 2',
  ].join('\n');
  assert.deepEqual(parsePrometheusText(text), [
    { name: 'hearth_up', labels: {}, value: 1 },
    { name: 'hearth_alerts', labels: { status: 'open' }, value: 2 },
    { name: 'hearth_mode_info', labels: { mode: 'a"b\\c\nd' }, value: 1 },
    { name: 'hearth_spaced', labels: { a: 'two words' }, value: 4.5 },
  ]);
  assert.deepEqual(parsePrometheusText(''), []);
  assert.deepEqual(parsePrometheusText('# only comments\n\nbad line\nhearth_up NaN'), []);
});

test('F13-04 ops metric highlights summarize key series and fall back to dashes (WU-259)', () => {
  const body = [
    '# HELP hearth_up Gateway process is running (1 = up).',
    'hearth_up 1',
    'hearth_diagnostics_degraded 0',
    'hearth_uptime_seconds 125',
    'hearth_alerts{status="open"} 2',
    'hearth_alerts{status="closed"} 9',
    'hearth_viewers 1',
    'hearth_viewers 3',
    'hearth_steps_total 11',
    'hearth_replay_runs 2',
    'hearth_replay_frames 30',
  ].join('\n');
  assert.deepEqual(opsMetricsHighlights(body), [
    { key: 'up', label: '网关运行', value: '1' },
    { key: 'degraded', label: '诊断降级', value: '0' },
    { key: 'uptime', label: '运行时长', value: '2 分 5 秒' },
    { key: 'alerts_open', label: '未处理告警', value: '2' },
    { key: 'viewers', label: '实时查看', value: '3' },
    { key: 'steps', label: '演练步骤', value: '11' },
    { key: 'replay', label: '回放', value: '2 次 / 30 帧' },
  ]);
  const partial = opsMetricsHighlights('hearth_up 0\nhearth_alerts{status="closed"} 9\n');
  assert.equal(partial.find((row) => row.key === 'up')?.value, '0');
  assert.equal(partial.find((row) => row.key === 'alerts_open')?.value, '—');
  assert.equal(partial.find((row) => row.key === 'uptime')?.value, '—');
  assert.equal(partial.find((row) => row.key === 'replay')?.value, '— 次 / — 帧');
  assert.deepEqual(opsMetricsHighlights(''), []);
  assert.deepEqual(opsMetricsHighlights('# only comments\nbad line'), []);
});

test('F13-04 Prometheus CSV export quotes labels, sorts keys and keeps header-only fallback (WU-262)', () => {
  assert.equal(OPS_METRICS_CSV_FILE, 'ops-metrics.csv');
  const body = [
    '# HELP hearth_up Gateway process is running.',
    'hearth_up 1',
    'hearth_x{b="2",a="1"} 3',
    'hearth_y{note="a,b"} 7',
    'hearth_mode_info{mode="care"} 1',
    'bad line',
  ].join('\n');
  assert.equal(
    serializePrometheusCsv(body),
    'name,labels,value\r\n'
      + 'hearth_up,{},1\r\n'
      + 'hearth_x,"{""a"":""1"",""b"":""2""}",3\r\n'
      + 'hearth_y,"{""note"":""a,b""}",7\r\n'
      + 'hearth_mode_info,"{""mode"":""care""}",1\r\n',
  );
  assert.equal(serializePrometheusCsv(''), 'name,labels,value\r\n');
  assert.equal(serializePrometheusCsv('# only comments\nbad line\nhearth_up NaN'), 'name,labels,value\r\n');
});

// F14-02 drill report history server CSV export query path from the Web panel (WU-207): mirrors the panel's
// result/drill/window/query filters for the hub route added in WU-193/WU-195.
import assert from 'node:assert/strict';
import test from 'node:test';
import { drillReportCsvExportPath } from '../src/lib/drillReport.ts';

test('F14-02 drill report CSV export path encodes panel filters and omits empty values (WU-207)', () => {
  assert.equal(drillReportCsvExportPath('all', null, 'all', ''), '/api/drills/reports.csv?result=all&window=all');
  assert.equal(drillReportCsvExportPath('pass', null, '24h', '   '), '/api/drills/reports.csv?result=pass&window=24h');
  assert.equal(
    drillReportCsvExportPath('fail', 'drill-fall', '7d', ' 老人  '),
    '/api/drills/reports.csv?result=fail&drill=drill-fall&window=7d&q=%E8%80%81%E4%BA%BA',
  );
  assert.equal(
    drillReportCsvExportPath('all', '  drill-a  ', 'all', 'a b&c=d'),
    '/api/drills/reports.csv?result=all&drill=drill-a&window=all&q=a+b%26c%3Dd',
  );
  assert.equal(
    drillReportCsvExportPath('pass', '', '7d', ''),
    '/api/drills/reports.csv?result=pass&window=7d',
  );
  assert.equal(
    drillReportCsvExportPath('fail', 'drill-b', '24h', ''),
    '/api/drills/reports.csv?result=fail&drill=drill-b&window=24h',
  );
});

test('F14-02 drill report CSV export path round-trips every filter combination for the hub parser (WU-207)', () => {
  const filters = ['all', 'pass', 'fail'] as const;
  const windows = ['all', '24h', '7d'] as const;
  for (const filter of filters) {
    for (const window of windows) {
      const path = drillReportCsvExportPath(filter, null, window, '');
      assert.ok(path.startsWith('/api/drills/reports.csv?'));
      const params = new URLSearchParams(path.slice(path.indexOf('?') + 1));
      assert.equal(params.get('result'), filter);
      assert.equal(params.get('window'), window);
      assert.equal(params.has('drill'), false);
      assert.equal(params.has('q'), false);
      assert.deepEqual([...params.keys()], ['result', 'window']);
    }
  }
  const withAll = drillReportCsvExportPath('fail', 'drill-x', '24h', '甲 乙');
  const params = new URLSearchParams(withAll.slice(withAll.indexOf('?') + 1));
  assert.deepEqual([...params.keys()], ['result', 'drill', 'window', 'q']);
  assert.equal(params.get('result'), 'fail');
  assert.equal(params.get('drill'), 'drill-x');
  assert.equal(params.get('window'), '24h');
  assert.equal(params.get('q'), '甲 乙');
  assert.equal(drillReportCsvExportPath('fail', 'drill-x', '24h', ' 甲 乙 '), withAll, 'query is trimmed deterministically');
});

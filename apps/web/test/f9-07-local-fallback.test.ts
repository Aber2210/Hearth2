// F9-07 状态指示（WU-279，审计 R1-C-06 / K9）：舞台等待文案只说真正会发生的事——远程中继不回退本机演示，
// 本机演示起不来时说明原因，握手无人应答时说明在重试。
import assert from 'node:assert/strict';
import test from 'node:test';
import { waitingText } from '../src/lib/localFallback.ts';

const base = { link: 'connecting', transport: 'local', localFailure: undefined, connectFailure: undefined } as const;

test('F9-07 a local link promises the local demo only while the demo can still start', () => {
  assert.equal(waitingText(base), '正在连接网关……连不上会自动改用本机演示');
  assert.equal(
    waitingText({ ...base, localFailure: '规划器工作线程没有应答' }),
    '正在连接网关……本机演示启动失败，网关恢复前无法显示画面（规划器工作线程没有应答）',
  );
});

test('F9-07 a remote link never promises the local demo, and explains a stalled handshake', () => {
  assert.equal(waitingText({ ...base, transport: 'relay' }), '正在连接网关（经中继）……');
  assert.equal(waitingText({ ...base, transport: 'relay', localFailure: 'x' }), '正在连接网关（经中继）……');
  const stalled = waitingText({ ...base, transport: 'relay', connectFailure: '网关没有应答加密握手，正在重试' });
  assert.ok(stalled.startsWith('正在连接网关（经中继）……网关没有应答加密握手'), stalled);
  assert.ok(!stalled.includes('本机演示'), '远程中继不回退本机演示');
});

test('F9-07 online and offline keep their own waiting text whatever failed before', () => {
  const failed = { ...base, localFailure: 'x', connectFailure: 'y' };
  assert.equal(waitingText({ ...failed, link: 'online' }), '正在等网关发来场景……');
  assert.equal(waitingText({ ...failed, link: 'offline' }), '正在给样例户型规划布点……');
});

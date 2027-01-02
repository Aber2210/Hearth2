// F7-02 / NFR-S Webhook 出站守卫（WU-282，审计 R1-AS-08）：NAT64、6to4、Teredo、site-local 与 IPv4 兼容地址一并拦下；
// 投递只在投递时解析一次，且只连这次解析验过的地址（DNS 重绑定到不了套接字）；回执片段只有所有者能读。
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { createServer, type IncomingMessage, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import type { AddressLookup } from '../src/webhookGuard.ts';
import { isBlockedAddress } from '../src/webhookGuard.ts';
import { createJournal } from '../src/journal.ts';
import { createNotifyService } from '../src/notify.ts';
import { createDefaultTransport } from '../src/notifyTransport.ts';
import type { NotifyAttemptResult, NotifyMessage, NotifyTransport } from '../src/notifyTypes.ts';

const NOW = (): number => Date.parse('2026-12-17T09:00:00.000Z');
const warning = (id: string): NotifyMessage['alert'] => ({
  id, type: 'fall', severity: 'warning', status: 'open', recurrences: 0, raisedAt: 1,
  message: '疑似跌倒', evidence: ['规则'], modalities: ['rf'], suppressed: false,
});
const message = (target: string): NotifyMessage => ({
  at: '2026-12-17T09:00:00.000Z', alert: warning('pin'), channel: { id: 'hook', kind: 'webhook', enabled: true, minSeverity: 'warning', target },
  contact: undefined, escalation: 0, target,
});
const signing = { currentSigning: (): undefined => undefined, previousSigning: (): undefined => undefined };
/** The real transport (no injected fetch): it resolves with `lookup` and connects only to what that answer says. */
const pinnedTransport = (lookup: AddressLookup, allowPrivateTargets: boolean): NotifyTransport => {
  const transport = createDefaultTransport('webhook', { lookup, allowPrivateTargets, now: NOW, nonce: () => 'nonce-pin', ...signing });
  if (transport === undefined) throw new Error('no webhook transport');
  return transport;
};
const outcomeOf = (result: boolean | NotifyAttemptResult): NotifyAttemptResult => (typeof result === 'boolean' ? { delivered: result } : result);

interface Seen { host: string; path: string; deliveryId: string }

/** A webhook endpoint on the loopback interface; it answers 500 with "down" so the receipt snippet is non-empty. */
const startHook = async (): Promise<{ server: Server; port: number; seen: Seen[] }> =>
  new Promise((resolve) => {
    const seen: Seen[] = [];
    const server = createServer((req: IncomingMessage, res) => {
      let body = '';
      req.setEncoding('utf8');
      req.on('data', (chunk: string) => { body += chunk; });
      req.on('end', () => {
        seen.push({ host: String(req.headers.host ?? ''), path: req.url ?? '', deliveryId: (JSON.parse(body) as { deliveryId: string }).deliveryId });
        res.writeHead(500, { 'content-type': 'text/plain' });
        res.end('down');
      });
    });
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      if (address === null || typeof address === 'string') throw new Error('no port');
      resolve({ server, port: address.port, seen });
    });
  });

test('F7-02 the webhook guard blocks transition and compatible IPv6 ranges that hide an inner address (WU-282, audit R1-AS-08)', () => {
  const blocked = [
    '64:ff9b::7f00:1', '64:ff9b::a00:1', '64:ff9b:1::c0a8:101', // NAT64 well-known and local-use prefixes
    '2002:7f00:1::', '2002:c0a8:101::', // 6to4
    '2001::ffff:ffff:ffff:ffff', '2001:0:4136:e378:8000:63bf:3fff:fdd2', // Teredo
    'fec0::1', // site-local
    '::127.0.0.1', '::7f00:1', '::1', '::', '::ffff:127.0.0.1', '::ffff:7f00:1', // compatible, loopback, mapped
    'fc00::1', 'fe80::1', 'ff02::1', '10.0.0.1', '169.254.169.254',
  ];
  const allowed = ['2606:4700:4700::1111', '2001:4860:4860::8888', '2620:fe::fe', '8.8.8.8', '::ffff:8.8.8.8'];
  for (const address of blocked) assert.equal(isBlockedAddress(address), true, `${address} 应被拦下`);
  for (const address of allowed) assert.equal(isBlockedAddress(address), false, `${address} 是公网地址`);
});

test('F7-02 the webhook POST connects to the address vetted at delivery time, asking the resolver once (WU-282, audit R1-AS-08)', async () => {
  const hook = await startHook();
  try {
    let asked = 0;
    const lookup: AddressLookup = async (hostname) => { asked++; return hostname === 'hooks.test' ? ['127.0.0.1'] : []; };
    // hooks.test does not resolve anywhere: only a socket pinned to the vetted answer can reach the endpoint.
    const result = await pinnedTransport(lookup, true)(message(`http://hooks.test:${hook.port}/hook`));
    assert.deepEqual(outcomeOf(result), { delivered: false, responseStatus: 500, responseBody: 'down' });
    assert.equal(asked, 1, '解析一次，校验与连接共用这一份结果');
    assert.deepEqual(hook.seen, [{ host: `hooks.test:${hook.port}`, path: '/hook', deliveryId: '2026-12-17T09:00:00.000Z|pin|hook|0' }], 'Host 头与路径仍是 URL 里的名字');
  } finally {
    hook.server.close();
  }
});

test('F7-02 a target that answers with an inner address at delivery time is refused before any socket opens (WU-282, audit R1-AS-08)', async () => {
  const hook = await startHook();
  try {
    // The guard passed when the channel was configured; the name now answers with the loopback (DNS rebinding).
    const rebinding: AddressLookup = async () => ['127.0.0.1'];
    const blocked = await pinnedTransport(rebinding, false)(message(`http://hooks.test:${hook.port}/hook`));
    assert.deepEqual(outcomeOf(blocked), { delivered: false, detail: 'Webhook 目标解析到本机、内网或保留地址' });
    assert.equal(hook.seen.length, 0, '没有请求到达本机端点');
    const mixed = await pinnedTransport(async () => ['93.184.216.34', '10.0.0.1'], false)(message('http://mixed.test/hook'));
    assert.equal(outcomeOf(mixed).delivered, false, '一个内网答案就整条拒绝');
    const unresolved = await pinnedTransport(async () => { throw new Error('ENOTFOUND'); }, false)(message('http://gone.test/hook'));
    assert.deepEqual(outcomeOf(unresolved), { delivered: false, detail: 'Webhook 地址解析失败' });
    const empty = await pinnedTransport(async () => [], false)(message('http://empty.test/hook'));
    assert.equal(outcomeOf(empty).delivered, false, '没有解析结果就不投递');
  } finally {
    hook.server.close();
  }
});

test('F7-02 deliveries through the notify service take the pinned path, and receipt snippets are the owner\'s to read (WU-282, audit R1-AS-08)', async () => {
  const hook = await startHook();
  const dir = mkdtempSync(join(tmpdir(), 'hearth-f7-pin-'));
  try {
    const journal = createJournal(dir, () => '2026-12-17T09:00:00.000Z');
    const service = createNotifyService({
      journal, lookup: async () => ['127.0.0.1'], allowPrivateTargets: true, webhookRetries: 1, webhookRetryDelayMs: 0,
      deadLettersFile: join(dir, 'notify-dead-letters.json'), now: NOW,
    });
    service.updatePolicy({ channels: [{ id: 'in-app', kind: 'in_app', enabled: true, minSeverity: 'info' }, { id: 'hook', kind: 'webhook', enabled: true, minSeverity: 'warning', target: `http://hooks.test:${hook.port}/hook` }], webhookAllowedHosts: [] });
    service.observe(warning('pin-service'), { drill: false, at: '2026-12-17T09:00:00.000Z' });
    await service.flush();
    assert.ok(hook.seen.length >= 1, '经固定地址投递到了本机端点');

    const withReceipt = service.deliveries();
    assert.ok(withReceipt.some((item) => item.responseBody === 'down'), '默认带回执片段');
    for (const item of service.deliveries(undefined, false)) assert.equal('responseBody' in item, false, `非所有者看不到回执：${JSON.stringify(item)}`);
    const dead = service.deadLetters();
    assert.ok(dead.length === 0 || dead.some((item) => item.responseBody === 'down'), '夹具：死信带回执');
    for (const item of service.deadLetters(false)) assert.equal('responseBody' in item, false, '非所有者看不到死信回执');
  } finally {
    hook.server.close();
  }
});

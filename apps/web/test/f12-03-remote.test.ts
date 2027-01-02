// F12-02 / F12-03 浏览器远程连接器纯函数：配对参数校验与规范化、查询参数解析、中继端点构造。
import assert from 'node:assert/strict';
import test from 'node:test';
import { bytesToBase64Url } from '@hearth/protocol';
import {
  normalizeRelayUrl, remoteConfigFromSearch, remoteEndpoint, remoteSummary, validateRemoteConfig,
} from '../src/lib/remote.ts';
import { applyHubMessage } from '../src/lib/hubState.ts';

const HUB_KEY = bytesToBase64Url(new Uint8Array(32).fill(7));

test('F12-02 remote config validates relay URL, channel, pinned hub key and optional relay key', () => {
  assert.equal(HUB_KEY.length, 43);
  assert.equal(normalizeRelayUrl('http://localhost:8788'), 'ws://localhost:8788/relay');
  assert.equal(normalizeRelayUrl('https://relay.example'), 'wss://relay.example/relay');
  assert.equal(normalizeRelayUrl('ws://localhost:8788/relay'), 'ws://localhost:8788/relay');
  assert.equal(normalizeRelayUrl(' wss://relay.example/relay#frag '), 'wss://relay.example/relay');
  assert.equal(normalizeRelayUrl('ftp://relay.example'), undefined);
  assert.equal(normalizeRelayUrl('not a url'), undefined);
  assert.equal(normalizeRelayUrl('   '), undefined);

  const ok = validateRemoteConfig({ relayUrl: 'http://localhost:8788', channel: ' home-1 ', hubKey: ` ${HUB_KEY} `, relayKey: ' k1 ' });
  assert.equal(ok.ok, true);
  assert.deepEqual(ok.ok ? ok.config : undefined, {
    relayUrl: 'ws://localhost:8788/relay', channel: 'home-1', hubKey: HUB_KEY, relayKey: 'k1',
  });
  const noKey = validateRemoteConfig({ relayUrl: 'wss://relay.example/relay', channel: 'home_2', hubKey: HUB_KEY, relayKey: '' });
  assert.equal(noKey.ok, true);
  assert.equal(noKey.ok && 'relayKey' in noKey.config, false, 'empty relay key is omitted');

  assert.equal(validateRemoteConfig({ relayUrl: '', channel: 'home-1', hubKey: HUB_KEY }).ok, false);
  assert.equal(validateRemoteConfig({ relayUrl: 'ws://x/relay', channel: '', hubKey: HUB_KEY }).ok, false);
  assert.equal(validateRemoteConfig({ relayUrl: 'ws://x/relay', channel: 'has space', hubKey: HUB_KEY }).ok, false);
  assert.equal(validateRemoteConfig({ relayUrl: 'ws://x/relay', channel: 'a'.repeat(65), hubKey: HUB_KEY }).ok, false);
  assert.equal(validateRemoteConfig({ relayUrl: 'ws://x/relay', channel: 'home-1', hubKey: HUB_KEY.slice(0, 42) }).ok, false);
  assert.equal(validateRemoteConfig({ relayUrl: 'ws://x/relay', channel: 'home-1', hubKey: `${HUB_KEY.slice(0, 42)}+` }).ok, false);
  const shortKey = bytesToBase64Url(new Uint8Array(31).fill(7));
  assert.equal(shortKey.length, 42);
  assert.equal(validateRemoteConfig({ relayUrl: 'ws://x/relay', channel: 'home-1', hubKey: shortKey }).ok, false);
});

test('F12-02 pairing link parameters parse into a remote config and never echo the relay key in the summary', () => {
  assert.equal(remoteConfigFromSearch(''), undefined);
  assert.equal(remoteConfigFromSearch('?offline=1&token=abc'), undefined);
  assert.equal(remoteConfigFromSearch('?relay=ws://localhost:8788/relay')?.ok, false, 'partial parameters are an error');
  const parsed = remoteConfigFromSearch(`?relay=${encodeURIComponent('http://localhost:8788')}&channel=home-1&hubKey=${HUB_KEY}&relayKey=s3cret&token=t`);
  assert.equal(parsed?.ok, true);
  assert.ok(parsed?.ok);
  assert.deepEqual(parsed.config, { relayUrl: 'ws://localhost:8788/relay', channel: 'home-1', hubKey: HUB_KEY, relayKey: 's3cret' });
  assert.deepEqual(remoteSummary(parsed.config), { relayUrl: 'ws://localhost:8788/relay', channel: 'home-1', hubKey: HUB_KEY });

  const endpoint = new URL(remoteEndpoint(parsed.config));
  assert.equal(endpoint.protocol, 'ws:');
  assert.equal(endpoint.pathname, '/relay');
  assert.equal(endpoint.searchParams.get('channel'), 'home-1');
  assert.equal(endpoint.searchParams.get('role'), 'viewer');
  assert.equal(endpoint.searchParams.get('key'), 's3cret');
  const plain = new URL(remoteEndpoint({ relayUrl: 'wss://relay.example/relay', channel: 'home-2', hubKey: HUB_KEY }));
  assert.equal(plain.protocol, 'wss:');
  assert.equal(plain.searchParams.get('key'), null);
});

test('F12-03 authentication errors open the credential form for every refusal code, but ordinary refusals do not', () => {
  const state = {
    link: 'connecting' as const, role: undefined, scene: null, plan: null, snapshot: null, alerts: [], drills: [],
    people: [], refusal: undefined as string | undefined, notice: undefined as string | undefined,
    session: undefined as string | undefined,
    home: undefined, ledger: undefined,
  };
  applyHubMessage(state, { type: 'error', code: 'totp_required', message: '需要动态验证码' });
  assert.equal(state.notice, '需要动态验证码');
  assert.equal(state.refusal, '需要动态验证码');
  for (const code of ['unauthorized', 'version_mismatch', 'totp_invalid', 'revoked', 'locked', 'hello_timeout']) {
    state.refusal = undefined;
    applyHubMessage(state, { type: 'error', code, message: code });
    assert.equal(state.refusal, code, `${code} should ask for credentials`);
  }
  state.refusal = undefined;
  applyHubMessage(state, { type: 'error', code: 'refused', message: '权限不足：guest 不能执行 mode.set' });
  assert.equal(state.refusal, undefined, 'a command refusal is a toast, not a login prompt');
  assert.equal(state.notice, '权限不足：guest 不能执行 mode.set');
});

// F12-02 端到端加密：X25519+HKDF-SHA256+AES-256-GCM 信封与中继消息 schema。
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  acceptRelayHandshake, base64UrlToBytes, bytesToBase64Url, createRelayHandshake, deriveE2eKey, exportE2ePublicKey,
  generateE2eKeyPair, importE2ePublicKey, openE2eMessage, parseRelayClientMessage, parseRelayHubMessage,
  RELAY_HANDSHAKE_VERSION, RelayAcceptV2Schema, sealE2eMessage,
} from '@hearth/protocol';

test('F12-02 two parties derive the same session key and only they can open sealed messages', async () => {
  const alice = await generateE2eKeyPair();
  const bob = await generateE2eKeyPair();
  assert.equal(alice.publicKeyText, await exportE2ePublicKey(alice.publicKey));
  assert.equal(alice.publicKeyText.length, 43, 'raw 32-byte key in base64url');
  assert.notEqual(alice.publicKeyText, bob.publicKeyText);

  const aliceKey = await deriveE2eKey(alice.privateKey, await importE2ePublicKey(bob.publicKeyText));
  const bobKey = await deriveE2eKey(bob.privateKey, await importE2ePublicKey(alice.publicKeyText));
  const plaintext = JSON.stringify({ type: 'hello', clientId: 'remote', token: 'secret-pair-token' });
  const sealed = await sealE2eMessage(aliceKey, plaintext);
  assert.equal(sealed.iv.length, 16, '12-byte IV in base64url');
  assert.equal(sealed.seq, 0, 'one-shot helper defaults to sequence 0');
  assert.equal(sealed.ct.includes('secret'), false);
  assert.equal(sealed.ct.includes('hello'), false);
  assert.equal(await openE2eMessage(bobKey, sealed), plaintext, 'the other side opens it with the derived key');

  const next = await sealE2eMessage(aliceKey, plaintext, 1);
  assert.equal(next.seq, 1);
  assert.equal(await openE2eMessage(bobKey, next, 1), plaintext, 'the expected next sequence opens');
  await assert.rejects(() => openE2eMessage(bobKey, sealed, 1), /序号不匹配/, 'replayed older sequence is rejected');
  await assert.rejects(() => openE2eMessage(bobKey, next, 0), /序号不匹配/, 'out-of-order sequence is rejected');
  await assert.rejects(() => openE2eMessage(bobKey, { ...sealed, seq: 1 }), 'sequence is bound as GCM additional data');
  await assert.rejects(() => sealE2eMessage(aliceKey, plaintext, -1), /序号不合法/);
  await assert.rejects(() => sealE2eMessage(aliceKey, plaintext, 1.5), /序号不合法/);
  await assert.rejects(() => openE2eMessage(bobKey, { ...sealed, seq: Number.NaN }), /序号不合法/);
  await assert.rejects(() => openE2eMessage(bobKey, sealed, -1), /期望消息序号不合法/);

  const again = await sealE2eMessage(aliceKey, plaintext);
  assert.notEqual(again.iv, sealed.iv, 'fresh random IV per message');
  assert.notEqual(again.ct, sealed.ct);

  const tampered = base64UrlToBytes(sealed.ct);
  tampered[0] = (tampered[0] ?? 0) ^ 1;
  await assert.rejects(() => openE2eMessage(bobKey, { ...sealed, ct: bytesToBase64Url(tampered) }));
  const otherIv = base64UrlToBytes(sealed.iv);
  otherIv[0] = (otherIv[0] ?? 0) ^ 1;
  await assert.rejects(() => openE2eMessage(bobKey, { ...sealed, iv: bytesToBase64Url(otherIv) }));

  const eve = await generateE2eKeyPair();
  const eveKey = await deriveE2eKey(eve.privateKey, await importE2ePublicKey(alice.publicKeyText));
  await assert.rejects(() => openE2eMessage(eveKey, sealed), 'a third party cannot open it');

  await assert.rejects(() => openE2eMessage(bobKey, { ...sealed, iv: bytesToBase64Url(new Uint8Array(8)) }));
  await assert.rejects(() => importE2ePublicKey('not-a-key'));
  await assert.rejects(() => importE2ePublicKey(bytesToBase64Url(new Uint8Array(16))));
  await assert.rejects(() => importE2ePublicKey(bytesToBase64Url(new Uint8Array(33))));
});

test('F12-02 base64url round-trips bytes and relay schemas reject malformed or cross-direction frames', () => {
  const bytes = Uint8Array.from({ length: 256 }, (_, i) => i);
  for (const n of [0, 1, 2, 3, 16, 31, 32, 33, 256]) {
    const slice = bytes.slice(0, n);
    assert.deepEqual(base64UrlToBytes(bytesToBase64Url(slice)), slice);
    assert.equal(/^[A-Za-z0-9_-]*$/.test(bytesToBase64Url(slice)), true);
  }
  assert.throws(() => base64UrlToBytes('a+b'));
  assert.throws(() => base64UrlToBytes('a/b'));
  assert.throws(() => base64UrlToBytes('%%%'));

  assert.deepEqual(parseRelayClientMessage(JSON.stringify({ type: 'e2e.hello', pub: 'abc' })), { type: 'e2e.hello', pub: 'abc' });
  assert.deepEqual(parseRelayClientMessage(JSON.stringify({ type: 'e2e.sealed', iv: 'aaaa', ct: 'bbbb', seq: 0 })), {
    type: 'e2e.sealed', iv: 'aaaa', ct: 'bbbb', seq: 0,
  });
  assert.equal(parseRelayClientMessage(JSON.stringify({ type: 'e2e.sealed', iv: 'aaaa', ct: 'bbbb' })), undefined, 'seq is required');
  assert.equal(parseRelayClientMessage(JSON.stringify({ type: 'e2e.sealed', iv: 'aaaa', ct: 'bbbb', seq: -1 })), undefined);
  assert.equal(parseRelayClientMessage(JSON.stringify({ type: 'e2e.sealed', iv: 'aaaa', ct: 'bbbb', seq: 0.5 })), undefined);
  assert.equal(parseRelayClientMessage(JSON.stringify({ type: 'e2e.accept', hubPub: 'abc' })), undefined);
  assert.equal(parseRelayClientMessage('{"type":"e2e.sealed","iv":"x"}'), undefined);
  assert.equal(parseRelayClientMessage('not json'), undefined);
  assert.equal(parseRelayClientMessage(JSON.stringify({ type: 'e2e.hello', pub: '' })), undefined);

  assert.deepEqual(parseRelayHubMessage(JSON.stringify({ type: 'e2e.accept', hubPub: 'abc' })), { type: 'e2e.accept', hubPub: 'abc' });
  assert.deepEqual(parseRelayHubMessage(JSON.stringify({ type: 'e2e.sealed', iv: 'aaaa', ct: 'bbbb', seq: 2 })), {
    type: 'e2e.sealed', iv: 'aaaa', ct: 'bbbb', seq: 2,
  });
  assert.deepEqual(parseRelayHubMessage(JSON.stringify({ type: 'e2e.close', code: 4001 })), { type: 'e2e.close', code: 4001 });
  assert.deepEqual(parseRelayHubMessage(JSON.stringify({ type: 'e2e.close' })), { type: 'e2e.close' });
  assert.equal(parseRelayHubMessage(JSON.stringify({ type: 'e2e.hello', pub: 'abc' })), undefined);
  assert.equal(parseRelayHubMessage(JSON.stringify({ type: 'e2e.close', code: 1.5 })), undefined);
});

test('F12-02 handshake v2 (WU-277): a fresh frame key per handshake, and an accept only the pinned hub key can open', async () => {
  const hub = await generateE2eKeyPair();
  const viewer = await generateE2eKeyPair();
  const peer = await importE2ePublicKey(viewer.publicKeyText);

  const first = await createRelayHandshake(hub, peer, viewer.publicKeyText);
  const second = await createRelayHandshake(hub, peer, viewer.publicKeyText);
  assert.equal(first.accept.seq, 0, 'the accept is sealed in the control key space at sequence 0');

  // The viewer opens it with the pinned static key and holds the frame key the hub derived.
  const accepted = await acceptRelayHandshake(viewer, hub.publicKeyText, first.accept);
  if (!accepted.ok) throw new Error(`握手应当成功：${accepted.reason}`);
  const sealed = await sealE2eMessage(first.sessionKey, JSON.stringify({ type: 'ping', nonce: 1 }), 0);
  assert.deepEqual(JSON.parse(await openE2eMessage(accepted.sessionKey, sealed, 0)), { type: 'ping', nonce: 1 });

  // Every handshake yields a different frame key, even for the same viewer key: a recording is worthless.
  const underSecond = await sealE2eMessage(second.sessionKey, 'x', 0);
  await assert.rejects(() => openE2eMessage(first.sessionKey, underSecond, 0), 'frame keys differ per handshake');

  // The control key is not the pre-WU-277 frame key, and neither key opens what the other sealed.
  const preFixKey = await deriveE2eKey(hub.privateKey, peer);
  await assert.rejects(() => openE2eMessage(preFixKey, first.accept, 0), 'the control key has its own HKDF info');
  await assert.rejects(() => openE2eMessage(first.sessionKey, first.accept, 0), 'the frame key does not open the accept');

  // Wrong pinned key, another hub, an accept for a different viewer, or one that names another viewer.
  const impostor = await generateE2eKeyPair();
  assert.deepEqual(await acceptRelayHandshake(viewer, impostor.publicKeyText, first.accept), { ok: false, reason: 'unauthenticated' });
  const otherHub = await createRelayHandshake(impostor, peer, viewer.publicKeyText);
  assert.deepEqual(await acceptRelayHandshake(viewer, hub.publicKeyText, otherHub.accept), { ok: false, reason: 'unauthenticated' });
  const stranger = await generateE2eKeyPair();
  const forStranger = await createRelayHandshake(hub, await importE2ePublicKey(stranger.publicKeyText), stranger.publicKeyText);
  assert.deepEqual(await acceptRelayHandshake(viewer, hub.publicKeyText, forStranger.accept), { ok: false, reason: 'unauthenticated' });
  const control = await deriveE2eKey(hub.privateKey, peer, 'control');
  const misbound = await sealE2eMessage(control, JSON.stringify({ hubPub: hub.publicKeyText, viewerPub: stranger.publicKeyText }), 0);
  assert.deepEqual(await acceptRelayHandshake(viewer, hub.publicKeyText, misbound), { ok: false, reason: 'mismatch' });

  // Relay frames: hello carries an optional version, both accept shapes parse, close may carry a reason.
  assert.deepEqual(parseRelayClientMessage(JSON.stringify({ type: 'e2e.hello', pub: 'abc' })), { type: 'e2e.hello', pub: 'abc' });
  assert.deepEqual(
    parseRelayClientMessage(JSON.stringify({ type: 'e2e.hello', pub: 'abc', v: RELAY_HANDSHAKE_VERSION })),
    { type: 'e2e.hello', pub: 'abc', v: 2 },
  );
  assert.equal(parseRelayClientMessage(JSON.stringify({ type: 'e2e.hello', pub: 'abc', v: 0 })), undefined);
  assert.equal(RelayAcceptV2Schema.safeParse({ type: 'e2e.accept', hubPub: 'abc' }).success, false, 'a bare hubPub is not a v2 accept');
  const v2 = parseRelayHubMessage(JSON.stringify({ type: 'e2e.accept', ...first.accept }));
  assert.equal(v2 === undefined ? false : RelayAcceptV2Schema.safeParse(v2).success, true);
  assert.deepEqual(
    parseRelayHubMessage(JSON.stringify({ type: 'e2e.close', reason: 'legacy_hello' })),
    { type: 'e2e.close', reason: 'legacy_hello' },
  );
});

// F12 security hardening (audit clusters K1 / K2): a malformed request line or a multi-byte token must be
// answered, never crash the gateway or the relay process. The malformed target below is in absolute form; Node's
// HTTP parser hands it to the listener unchanged and `new URL` throws on it.
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { connect } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { PROTOCOL_VERSION } from '@hearth/protocol';
import { WebSocket } from 'ws';
import { createAuth } from '../src/auth.ts';
import { demoPlan, demoScene } from '../src/demo.ts';
import { createJournal } from '../src/journal.ts';
import { createRelay } from '../src/relay.ts';
import { createHubWithFixtureConsent as createHub } from './hubConsentFixture.ts';
import { createViewers } from '../src/viewers.ts';

const scene = demoScene();
const plan = demoPlan(scene);
const freshDir = (): string => mkdtempSync(join(tmpdir(), 'hearth-f12-malformed-'));
const MALFORMED_TARGET = 'http://[::1/ws';
const UPGRADE_HEADERS = 'HTTP/1.1\r\nHost: localhost\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n';

/** Send one raw request and resolve with whatever the peer answered before closing the connection. */
function rawRequest(port: number, request: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const socket = connect(port, '127.0.0.1');
    // An unpatched peer throws inside its listener and never answers; unbounded, the file never exits.
    const timer = setTimeout(() => socket.destroy(new Error('raw request was not answered within 5 s')), 5_000);
    let text = '';
    socket.setEncoding('utf8');
    socket.on('data', (chunk: string) => {
      text += chunk;
    });
    socket.on('error', reject);
    socket.on('close', () => {
      clearTimeout(timer);
      resolve(text);
    });
    socket.on('connect', () => socket.write(request));
  });
}

test('F12 multi-byte tokens are refused, never thrown, in shared-token mode', () => {
  const auth = createAuth(createJournal(freshDir()), { token: 'correct-token' });
  for (const token of ['中', 'é'.repeat(300), 'a\0b', 'x'.repeat(256)]) {
    const label = JSON.stringify(token.slice(0, 8));
    assert.equal(auth.authenticate(token, undefined).ok, false, `authenticate(${label})`);
    assert.equal(auth.startSession(token, undefined).ok, false, `startSession(${label})`);
  }
  assert.equal(auth.authenticate('correct-token', undefined).ok, true);
});

test('F12 a malformed request line gets an HTTP answer and the gateway keeps serving', async () => {
  const hub = await createHub({ scene, plan, dataDir: freshDir(), port: 0, clock: false, token: 'shared-token' });
  try {
    const upgrade = await rawRequest(hub.port, `GET ${MALFORMED_TARGET} ${UPGRADE_HEADERS}`);
    assert.equal(upgrade, '', 'a malformed upgrade target is dropped without a handshake');
    const plain = await rawRequest(hub.port, `GET ${MALFORMED_TARGET} HTTP/1.1\r\nHost: localhost\r\n\r\n`);
    assert.match(plain, /^HTTP\/1\.1 4\d\d/, 'a malformed plain target is answered with a 4xx');
    const health = await fetch(`${hub.url}/api/health`, { headers: { authorization: 'Bearer shared-token' } });
    assert.equal(health.status, 200, 'the gateway still serves after malformed requests');
  } finally {
    await hub.close();
  }
});

test('F12 a malformed upgrade to the relay is refused and the relay keeps serving', async () => {
  const relay = await createRelay({ port: 0 });
  try {
    const refused = await rawRequest(relay.port, `GET ${MALFORMED_TARGET} ${UPGRADE_HEADERS}`);
    assert.match(refused, /^HTTP\/1\.1 400/, 'the relay answers 400 instead of crashing');
    const status = await fetch(`http://127.0.0.1:${relay.port}/status`);
    assert.equal(status.status, 200, 'the relay still answers /status');
  } finally {
    await relay.close();
  }
});

test('F12 an exception inside the WebSocket message handler closes that viewer only', () => {
  const handlers = new Map<string, (data: Buffer) => void>();
  const sent: Record<string, unknown>[] = [];
  const audits: string[] = [];
  let closed = 0;
  // `ws` exposes the ready-state constants on its prototype too; without OPEN here `send` is skipped.
  const ws = {
    OPEN: WebSocket.OPEN,
    readyState: WebSocket.OPEN,
    on: (event: string, listener: (data: Buffer) => void) => {
      handlers.set(event, listener);
    },
    send: (data: string) => {
      sent.push(JSON.parse(data) as Record<string, unknown>);
    },
    close: (code: number) => {
      closed = code;
    },
  } as unknown as WebSocket;
  const viewers = createViewers({
    authenticate: () => {
      throw new Error('auth backend exploded');
    },
    welcome: () => [],
    command: () => undefined,
    audit: (action) => {
      audits.push(action);
    },
  });
  viewers.attach(ws, '127.0.0.1');
  const onMessage = handlers.get('message');
  assert.ok(onMessage !== undefined, 'the message listener is registered');
  const hello = JSON.stringify({ type: 'hello', clientId: 'c', version: PROTOCOL_VERSION, token: 't' });
  assert.doesNotThrow(() => onMessage(Buffer.from(hello)));
  assert.ok(sent.some((message) => message.code === 'internal_error'), 'the viewer is told the failure');
  assert.equal(closed, 1011);
  assert.ok(audits.includes('viewer.error'), 'the failure is audited');
  handlers.get('close')?.(Buffer.alloc(0));
});

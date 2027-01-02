// F12-02 browser remote connector, handshake v2 (WU-277): the viewer pins the hub's static key, opens the accept
// with it (that is what authenticates the hub), checks the accept is bound to this connection, and only then
// derives the frame key. A pre-WU-277 hub gets an explicit "upgrade the hub" failure instead of a silent one.
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  deriveE2eKey, generateE2eKeyPair, importE2ePublicKey, openE2eMessage, sealE2eMessage,
  type E2eKey, type E2eKeyPair, type HubMessage,
} from '@hearth/protocol';
import {
  openRemoteSession, type RemoteConfig, type RemoteSession, type RemoteSessionHandlers, type RemoteSessionOptions,
} from '../src/lib/remote.ts';

type Event = { data?: string; code?: number; reason?: string };
type Listener = (event: Event) => void;

/** The slice of WebSocket the connector uses; `FakeSocket.latest` is the most recent connection it opened. */
class FakeSocket {
  static latest: FakeSocket | undefined;
  readonly url: string;
  readonly sent: string[] = [];
  readyState = 0;
  private readonly listeners = new Map<string, Listener[]>();

  constructor(url: string) {
    this.url = url;
    FakeSocket.latest = this;
    setTimeout(() => {
      this.readyState = 1;
      this.emit('open', {});
    }, 0);
  }

  addEventListener(type: string, listener: Listener): void {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), listener]);
  }

  send(text: string): void {
    this.sent.push(text);
  }

  close(): void {
    this.readyState = 3;
    this.emit('close', { code: 1000, reason: '' });
  }

  emit(type: string, event: Event): void {
    for (const listener of this.listeners.get(type) ?? []) listener(event);
  }
}

Object.assign(globalThis, { WebSocket: FakeSocket, window: globalThis });

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

async function waitFor(check: () => boolean, what: string, timeoutMs = 2000): Promise<void> {
  const began = Date.now();
  while (!check()) {
    if (Date.now() - began > timeoutMs) throw new Error(`等待超时：${what}`);
    await sleep(5);
  }
}

interface Probe {
  ws: FakeSocket;
  events: string[];
  session: RemoteSession;
}

/** Session options of the connector; WU-279 adds `handshakeTimeoutMs` (tests shrink it). */
type SessionOptions = RemoteSessionOptions;

const connect = (hubKey: string, options: SessionOptions = {}): Probe => {
  const config: RemoteConfig = { relayUrl: 'wss://relay.example/relay', channel: 'home-v2', hubKey };
  const events: string[] = [];
  const handlers: RemoteSessionHandlers = {
    onReady: () => events.push('ready'),
    onMessage: (message: HubMessage) => events.push(`message:${message.type}`),
    onClose: () => undefined,
    // A retryable failure is marked: the page keeps reconnecting after it instead of waiting for the user.
    onFail: (message: string, retryable?: boolean) => events.push(retryable ? `fail+retry:${message}` : `fail:${message}`),
  };
  const session = openRemoteSession(config, handlers, options);
  const ws = FakeSocket.latest;
  if (ws === undefined) throw new Error('连接器没有打开 WebSocket');
  return { ws, events, session };
};

/** The hello the connector sent, once it is on the wire. */
const helloFrame = async (probe: Probe): Promise<Record<string, unknown>> => {
  await waitFor(() => probe.ws.sent.length > 0, '视图端发出 hello');
  return JSON.parse(probe.ws.sent[0] ?? '{}') as Record<string, unknown>;
};

/** Wait for the hello and return the viewer's handshake public key. */
const helloPub = async (probe: Probe): Promise<string> => {
  const pub = (await helloFrame(probe)).pub;
  if (typeof pub !== 'string') throw new Error('hello 没有携带视图端公钥');
  return pub;
};

/**
 * Hub side of handshake v2, built here from the primitives rather than with `createRelayHandshake`, so the
 * connector is checked against the protocol and not against its own helper. `boundTo` lets a test seal an
 * accept that names another viewer.
 */
const hubHandshake = async (
  hubPair: E2eKeyPair, viewerPub: string, boundTo = viewerPub,
): Promise<{ accept: string; sessionKey: E2eKey }> => {
  const peer = await importE2ePublicKey(viewerPub);
  const ephemeral = await generateE2eKeyPair();
  const control = await deriveE2eKey(hubPair.privateKey, peer, 'control');
  const accept = await sealE2eMessage(control, JSON.stringify({ hubPub: ephemeral.publicKeyText, viewerPub: boundTo }), 0);
  return {
    accept: JSON.stringify({ type: 'e2e.accept', ...accept }),
    sessionKey: await deriveE2eKey(ephemeral.privateKey, peer),
  };
};

/** Ready, or failed for any reason (a retryable failure is recorded as `fail+retry:…`). */
const settled = (probe: Probe): boolean => probe.events.some((event) => event === 'ready' || event.startsWith('fail'));

const deliver = async (probe: Probe, data: string, what: string): Promise<void> => {
  probe.ws.emit('message', { data });
  await waitFor(() => settled(probe), what);
};

test('F12-02 viewer handshake v2: hello announces v2, the accept is opened with the pinned hub key, then frames flow', async () => {
  const hubPair = await generateE2eKeyPair();
  const probe = connect(hubPair.publicKeyText);
  const hello = await helloFrame(probe);
  assert.equal(hello.type, 'e2e.hello');
  assert.equal(hello.v, 2, 'hello 声明握手版本 2');
  const { accept, sessionKey } = await hubHandshake(hubPair, await helloPub(probe));
  await deliver(probe, accept, '握手就绪或失败');
  assert.deepEqual(probe.events, ['ready']);
  assert.equal(probe.session.readyState, 1);

  // Viewer -> hub: the first frame is sealed with sequence 0 under the frame key.
  probe.session.send(JSON.stringify({ type: 'ping', nonce: 7 }));
  await waitFor(() => probe.ws.sent.length === 2, '视图端发出密封帧');
  const sealed = JSON.parse(probe.ws.sent[1] ?? '{}') as { type: string; seq: number; iv: string; ct: string };
  assert.equal(sealed.type, 'e2e.sealed');
  assert.equal(sealed.seq, 0);
  assert.deepEqual(JSON.parse(await openE2eMessage(sessionKey, sealed, 0)), { type: 'ping', nonce: 7 });

  // Hub -> viewer: sealed frames are decrypted and delivered.
  const pong = JSON.stringify({ type: 'e2e.sealed', ...(await sealE2eMessage(sessionKey, JSON.stringify({ type: 'pong', nonce: 7, t: 1 }), 0)) });
  probe.ws.emit('message', { data: pong });
  await waitFor(() => probe.events.includes('message:pong'), '视图端收到 pong');
  assert.equal(probe.events.some((event) => event.startsWith('fail:')), false, probe.events.join(' | '));
});

test('F12-02 viewer refuses an accept it cannot attribute: pre-WU-277 hub, accept bound to another viewer, unopenable accept', async () => {
  const hubPair = await generateE2eKeyPair();
  const other = await generateE2eKeyPair();

  // Pre-WU-277 hub: a bare hubPub accept, even one carrying the pinned key, is refused with an upgrade hint.
  const legacy = connect(hubPair.publicKeyText);
  await helloPub(legacy);
  await deliver(legacy, JSON.stringify({ type: 'e2e.accept', hubPub: hubPair.publicKeyText }), '旧网关应答后握手就绪或失败');
  assert.deepEqual(legacy.events, ['fail:网关版本过旧：端到端握手方式已升级，请更新网关后重试']);

  // An accept that opens correctly but names another viewer is not this connection's accept.
  const swapped = connect(hubPair.publicKeyText);
  const swappedAccept = await hubHandshake(hubPair, await helloPub(swapped), other.publicKeyText);
  await deliver(swapped, swappedAccept.accept, '他人的应答后握手就绪或失败');
  assert.equal(swapped.events.length, 1);
  assert.ok(swapped.events[0]?.startsWith('fail:握手应答不属于本次连接'), `应拒绝他人的应答，实际 ${swapped.events.join(' | ')}`);
  assert.equal(swapped.session.readyState, 3);

  // An accept sealed for another pinned key (man in the middle) keeps the wording the browser e2e relies on.
  const wrongKey = connect(other.publicKeyText);
  const wrongAccept = await hubHandshake(hubPair, await helloPub(wrongKey));
  await deliver(wrongKey, wrongAccept.accept, '公钥不符的应答后握手就绪或失败');
  assert.equal(wrongKey.events.length, 1);
  assert.ok(wrongKey.events[0]?.startsWith('fail:网关公钥不匹配，可能被中间人替换'), `应提示中间人，实际 ${wrongKey.events.join(' | ')}`);
});

test('F12-02 a hello nobody answers ends in a retryable explanation instead of waiting in silence (WU-279)', async () => {
  const hubPair = await generateE2eKeyPair();

  // Stalled: the relay connection is open, the hub never answers. The page is told why it will retry.
  const stalled = connect(hubPair.publicKeyText, { handshakeTimeoutMs: 20 });
  await waitFor(() => settled(stalled), '握手无应答时的超时说明');
  assert.equal(stalled.events.length, 1, stalled.events.join(' | '));
  assert.ok(stalled.events[0]?.startsWith('fail+retry:网关没有应答加密握手'), `应给出可重试的超时说明，实际 ${stalled.events.join(' | ')}`);
  assert.equal(stalled.session.readyState, 3);

  // Answered in time: the timer is cleared, so nothing fails after the session is ready.
  const timely = connect(hubPair.publicKeyText, { handshakeTimeoutMs: 600 });
  const { accept } = await hubHandshake(hubPair, await helloPub(timely));
  await deliver(timely, accept, '握手就绪');
  await sleep(700);
  assert.deepEqual(timely.events, ['ready']);

  // Closed on purpose: the timer is cleared too.
  const cancelled = connect(hubPair.publicKeyText, { handshakeTimeoutMs: 20 });
  cancelled.session.close();
  await sleep(60);
  assert.deepEqual(cancelled.events, []);
});

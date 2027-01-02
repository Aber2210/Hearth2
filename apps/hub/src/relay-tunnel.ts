// Hub side of the end-to-end encrypted relay (F12-02): the hub dials out to the relay, so the home opens no
// inbound port for remote viewing. Each remote viewer does an X25519 handshake through the relay; everything
// after that is AES-256-GCM sealed and plugged into the same viewer authentication, RBAC and state stream.
// Handshake v2 (WU-277): a fresh hub key per handshake and a bounded memory of handshake public keys, so a
// recorded handshake and its frames never restore an old session.

import {
  ApiTunnelRequestSchema, createRelayHandshake, importE2ePublicKey, openE2eMessage, parseRelayClientMessage,
  RELAY_HANDSHAKE_VERSION, sealE2eMessage,
  type ApiTunnelAnswer, type ApiTunnelRequestInput, type E2eKey, type E2eKeyPair,
} from '@hearth/protocol';
import type { WebSocket as WsSocket } from 'ws';
import { relayEndpoint } from './relay.ts';
import type { Viewers } from './viewers.ts';

/** How many viewer handshake public keys a hub remembers to refuse a replayed handshake. */
export const DEFAULT_RELAY_HANDSHAKE_MEMORY = 4096;

export interface RelayTunnelOptions {
  /** Relay WebSocket URL (base ws(s) URL or one ending in /relay). */
  url: string;
  channel: string;
  /** Optional relay-level shared key, role key (WU-117) or account token (WU-141), presented as `?key=`. */
  key?: string;
  /** How soon to dial again after the relay or viewer drops the tunnel. */
  reconnectMs?: number;
  /** Handshake public keys remembered for replay refusal; 0 turns the memory off. */
  handshakeMemory?: number;
  viewers: Viewers;
  audit(action: string, detail: Record<string, unknown>): void;
  keyPair: E2eKeyPair;
  now?: () => string;
  /** Run one decrypted encrypted-API request against the local API (F12-02 extension). */
  apiRequest?: (request: ApiTunnelRequestInput) => Promise<ApiTunnelAnswer>;
}

export interface RelayTunnel {
  /** The hub's pinned X25519 public key (base64url) handed to viewers out of band. */
  readonly publicKey: string;
  readonly channel: string;
  stop(): void;
}

/** The slice of a WebSocket that `createViewers` uses; relays a remote viewer without a local socket. */
class VirtualViewerSocket {
  readonly OPEN = 1;
  readyState = 0;
  private readonly messageListeners: Array<(data: string) => void> = [];
  private readonly closeListeners: Array<() => void> = [];
  private readonly onSend: (text: string) => void;
  private readonly onClose: (code: number, reason: string) => void;

  constructor(onSend: (text: string) => void, onClose: (code: number, reason: string) => void) {
    this.onSend = onSend;
    this.onClose = onClose;
  }

  on(event: 'message', listener: (data: string) => void): void;
  on(event: 'close' | 'error', listener: () => void): void;
  on(event: 'message' | 'close' | 'error', listener: ((data: string) => void) | (() => void)): void {
    if (event === 'message') this.messageListeners.push(listener as (data: string) => void);
    else if (event === 'close') this.closeListeners.push(listener as () => void);
  }

  open(): void {
    this.readyState = 1;
  }

  send(data: string): void {
    if (this.readyState === 1) this.onSend(data);
  }

  close(code = 1000, reason = ''): void {
    if (this.readyState === 3) return;
    this.readyState = 3;
    this.onClose(code, reason);
    this.notifyClosed();
  }

  /** The tunnel went away: tell the hub's viewer registry, but do not try to send anything. */
  remoteClosed(): void {
    if (this.readyState === 3) return;
    this.readyState = 3;
    this.notifyClosed();
  }

  deliver(text: string): void {
    if (this.readyState !== 1) return;
    for (const listener of [...this.messageListeners]) listener(text);
  }

  private notifyClosed(): void {
    for (const listener of this.closeListeners.splice(0)) listener();
  }
}

export function createRelayTunnel(options: RelayTunnelOptions): RelayTunnel {
  const endpoint = relayEndpoint(options.url, options.channel, 'hub', options.key);
  const reconnectMs = options.reconnectMs ?? 250;
  const now = options.now ?? (() => new Date().toISOString());
  let stopped = false;
  let socket: WebSocket | undefined;
  let retry: ReturnType<typeof setTimeout> | undefined;
  // Outlives every connection: a reconnect must not forget the keys this process already shook hands with.
  const handshakeMemory = options.handshakeMemory ?? DEFAULT_RELAY_HANDSHAKE_MEMORY;
  const usedHelloKeys = new Set<string>();
  const rememberHelloKey = (key: string): void => {
    if (handshakeMemory <= 0) return;
    usedHelloKeys.delete(key);
    usedHelloKeys.add(key);
    if (usedHelloKeys.size > handshakeMemory) {
      const oldest = usedHelloKeys.values().next().value;
      if (oldest !== undefined) usedHelloKeys.delete(oldest);
    }
  };

  const schedule = (): void => {
    if (stopped) return;
    retry = setTimeout(() => {
      retry = undefined;
      connect();
    }, reconnectMs);
  };

  const connect = (): void => {
    if (stopped) return;
    let ws: WebSocket;
    try {
      ws = new WebSocket(endpoint);
    } catch {
      schedule();
      return;
    }
    socket = ws;
    let sessionKey: E2eKey | undefined;
    let virtualSocket: VirtualViewerSocket | undefined;
    let nextSendSeq = 0;
    let nextReceiveSeq = 0;
    let sendChain: Promise<void> = Promise.resolve();
    let receiveChain: Promise<void> = Promise.resolve();
    let writeStopped = false;
    let cleaned = false;

    const sendRaw = (text: string): void => {
      if (ws.readyState !== 1) return;
      try {
        ws.send(text);
      } catch {
        // The close event will follow and reconnect.
      }
    };
    const enqueueSealed = (plain: string): void => {
      if (sessionKey === undefined) return;
      const key = sessionKey;
      sendChain = sendChain.then(async () => {
        if (writeStopped) return;
        try {
          const seq = nextSendSeq;
          const envelope = await sealE2eMessage(key, plain, seq);
          nextSendSeq = seq + 1;
          sendRaw(JSON.stringify({ type: 'e2e.sealed', ...envelope }));
        } catch {
          // A failed seal leaves nothing safe to send.
        }
      });
    };
    const closeAfterSend = (code: number, _reason: string): void => {
      sendChain = sendChain.then(() => {
        if (cleaned || writeStopped) return;
        sendRaw(JSON.stringify({ type: 'e2e.close', code }));
        writeStopped = true;
        try {
          ws.close();
        } catch {
          // Already closing.
        }
      });
    };
    const forgetSession = (): void => {
      const socketToClose = virtualSocket;
      virtualSocket = undefined;
      sessionKey = undefined;
      socketToClose?.remoteClosed();
    };
    /** No session exists yet: tell the viewer why, then drop the tunnel. */
    const refuseHandshake = (reason: string): void => {
      writeStopped = true;
      sendRaw(JSON.stringify({ type: 'e2e.close', reason }));
      try {
        ws.close();
      } catch {
        // Already closing.
      }
    };

    ws.addEventListener('open', () => {
      options.audit('relay.tunnel_connected', { channel: options.channel, at: now() });
    });
    ws.addEventListener('message', (event) => {
      const text = String(event.data);
      const message = parseRelayClientMessage(text);
      if (message === undefined) {
        options.audit('relay.message_rejected', { channel: options.channel, reason: 'bad_message' });
        return;
      }
      if (message.type === 'e2e.hello') {
        if (virtualSocket !== undefined) return;
        receiveChain = receiveChain.then(async () => {
          if (virtualSocket !== undefined || writeStopped) return;
          // The pre-WU-277 handshake took its frame key from the hub's static key, so a replayed hello handed
          // a recorded session its key back. It is refused, never negotiated down to (WU-277, audit R1-AS-02).
          const version = message.v ?? 1;
          if (version !== RELAY_HANDSHAKE_VERSION) {
            const reason = version === 1 ? 'legacy_hello' : 'unsupported_version';
            options.audit('relay.handshake_rejected', { channel: options.channel, reason, viewerPub: message.pub });
            refuseHandshake(reason);
            return;
          }
          if (usedHelloKeys.has(message.pub)) {
            options.audit('relay.handshake_rejected', { channel: options.channel, reason: 'replayed_hello', viewerPub: message.pub });
            refuseHandshake('replayed_hello');
            return;
          }
          try {
            const peer = await importE2ePublicKey(message.pub);
            const handshake = await createRelayHandshake(options.keyPair, peer, message.pub);
            rememberHelloKey(message.pub);
            sessionKey = handshake.sessionKey;
            nextSendSeq = 0;
            nextReceiveSeq = 0;
            sendRaw(JSON.stringify({ type: 'e2e.accept', ...handshake.accept }));
            const viewerSocket = new VirtualViewerSocket(enqueueSealed, closeAfterSend);
            virtualSocket = viewerSocket;
            viewerSocket.open();
            options.audit('relay.session_opened', { channel: options.channel, viewerPub: message.pub, at: now() });
            options.viewers.attach(viewerSocket as unknown as WsSocket, `relay:${options.channel}`);
          } catch {
            options.audit('relay.handshake_failed', { channel: options.channel });
            writeStopped = true;
            try {
              ws.close();
            } catch {
              // Already closing.
            }
          }
        });
        return;
      }
      receiveChain = receiveChain.then(async () => {
        if (sessionKey === undefined || virtualSocket === undefined) return;
        if (message.seq !== nextReceiveSeq) {
          options.audit('relay.message_rejected', {
            channel: options.channel, reason: 'seq_mismatch', expected: nextReceiveSeq, received: message.seq,
          });
          writeStopped = true;
          forgetSession();
          try {
            ws.close();
          } catch {
            // Already closing.
          }
          return;
        }
        try {
          const plain = await openE2eMessage(sessionKey, { iv: message.iv, ct: message.ct, seq: message.seq }, nextReceiveSeq);
          nextReceiveSeq += 1;
          let tagged: unknown;
          try {
            tagged = JSON.parse(plain);
          } catch {
            tagged = undefined;
          }
          const tag = typeof tagged === 'object' && tagged !== null ? (tagged as { type?: unknown }).type : undefined;
          if (tag === 'api.request') {
            const parsed = ApiTunnelRequestSchema.safeParse(tagged);
            if (!parsed.success) {
              options.audit('relay.api_rejected', { channel: options.channel, reason: 'bad_request' });
              return;
            }
            const request = parsed.data;
            // API calls need the viewer behind this tunnel to have said hello in the encrypted channel
            // (WU-277, audit R1-AS-09); that viewer is also what rate limits key on.
            const viewer = options.viewers.viewerOf(virtualSocket as unknown as WsSocket);
            if (viewer === undefined || !viewer.ready) {
              options.audit('relay.api_rejected', { channel: options.channel, reason: 'not_authenticated' });
              enqueueSealed(JSON.stringify({
                type: 'api.response', id: request.id, status: 401,
                body: { error: 'unauthenticated', message: '请先在加密通道内完成观看者认证' },
              }));
              return;
            }
            if (options.apiRequest === undefined) {
              enqueueSealed(JSON.stringify({ type: 'api.response', id: request.id, status: 503, body: { error: 'unavailable', message: '网关未启用接口隧道' } }));
              return;
            }
            try {
              const answer = await options.apiRequest({
                method: request.method, path: request.path, sourceKey: `relay:${options.channel}:${viewer.id}`,
                ...(request.token === undefined ? {} : { token: request.token }),
                ...(request.code === undefined ? {} : { code: request.code }),
                ...(request.body === undefined ? {} : { body: request.body }),
              });
              enqueueSealed(JSON.stringify({ type: 'api.response', id: request.id, status: answer.status, body: answer.body ?? null }));
            } catch {
              enqueueSealed(JSON.stringify({ type: 'api.response', id: request.id, status: 500, body: { error: 'internal', message: '接口处理失败' } }));
            }
            return;
          }
          virtualSocket.deliver(plain);
        } catch {
          options.audit('relay.decrypt_failed', { channel: options.channel, at: now() });
          writeStopped = true;
          forgetSession();
          try {
            ws.close();
          } catch {
            // Already closing.
          }
        }
      });
    });
    const onGone = (): void => {
      if (cleaned) return;
      cleaned = true;
      writeStopped = true;
      socket = undefined;
      forgetSession();
      if (!stopped) options.audit('relay.tunnel_disconnected', { channel: options.channel });
      schedule();
    };
    ws.addEventListener('close', onGone);
    ws.addEventListener('error', () => {
      // A failed dial or broken socket: ensure one cleanup/retry even if close never follows.
      try {
        ws.close();
      } catch {
        // Nothing to close.
      }
      onGone();
    });
  };

  connect();
  return {
    publicKey: options.keyPair.publicKeyText,
    channel: options.channel,
    stop() {
      stopped = true;
      if (retry !== undefined) {
        clearTimeout(retry);
        retry = undefined;
      }
      const current = socket;
      socket = undefined;
      if (current !== undefined) {
        try {
          current.close(1001, 'hub stopping');
        } catch {
          // Already closing.
        }
      }
    },
  };
}

// Who is watching (F8-04, F8-05): WebSocket viewers of the state stream. A viewer is nothing until it has
// said hello with the right protocol version and, when the home has one, the pairing token.

import { encode, parseClientMessage, PROTOCOL_VERSION, type ClientMessage, type HubMessage, type Role } from '@hearth/protocol';
import type { WebSocket } from 'ws';
import type { AuthResult } from './auth.ts';
import { createRateLimiter } from './rateLimit.ts';

export const DEFAULT_WS_RATE_LIMIT_MAX_MESSAGES = 120;
export const DEFAULT_WS_RATE_LIMIT_WINDOW_MS = 10_000;

export interface ViewerMessageLimitOptions {
  /** Maximum inbound messages per connection per fixed window (default 120; clamped to >= 1). */
  maxMessages?: number;
  /** Fixed window length in ms (default 10,000; clamped to >= 1000). */
  windowMs?: number;
}

export interface Viewer {
  readonly id: number;
  readonly remote: string;
  clientId: string;
  /** Authenticated role and account (F12-03); guest/legacy defaults are filled on hello. */
  role: Role;
  accountId?: string;
  /** Session token issued during hello when the account uses TOTP; echoed back in this viewer's welcome only. */
  session?: string;
  /** True once hello has been accepted. */
  ready: boolean;
}

export interface ViewersOptions {
  /** Decide whether this token/code may watch and which role it carries. */
  authenticate(token: string | undefined, code: string | undefined): AuthResult;
  helloTimeoutMs?: number;
  /** Per-connection inbound message limit (WU-073); defaults 120 messages / 10 s; `false` disables. */
  messageLimit?: ViewerMessageLimitOptions | false;
  /** What a viewer that has just said hello is sent first. */
  welcome(viewer: Viewer, sinceSeq: number | undefined): HubMessage[];
  /** Act on a command; return why it could not be done, if it could not. */
  command(viewer: Viewer, message: ClientMessage): string | undefined;
  audit(action: string, detail: Record<string, unknown>): void;
}

export interface Viewers {
  attach(ws: WebSocket, remote: string): void;
  broadcast(message: HubMessage): void;
  /** Close every authenticated socket using an account whose token was revoked. */
  disconnectAccount(accountId: string): number;
  /** Viewers that have said hello. */
  count(): number;
  /** The viewer behind an attached socket, if it is still attached (the relay tunnel gates API calls on it). */
  viewerOf(ws: WebSocket): { id: number; ready: boolean } | undefined;
  close(): void;
}

export function createViewers(options: ViewersOptions): Viewers {
  const timeoutMs = options.helloTimeoutMs ?? 5000;
  const messageLimit = options.messageLimit === false ? undefined : options.messageLimit ?? {};
  const sockets = new Map<WebSocket, Viewer>();
  let nextId = 1;

  const send = (ws: WebSocket, message: HubMessage): void => {
    if (ws.readyState === ws.OPEN) ws.send(encode(message));
  };
  const refuse = (ws: WebSocket, code: string, message: string, closeCode: number): void => {
    send(ws, { type: 'error', code, message });
    ws.close(closeCode, code);
  };

  return {
    attach(ws, remote) {
      const viewer: Viewer = { id: nextId++, remote, clientId: '', role: 'guest', ready: false };
      sockets.set(ws, viewer);
      const timer = setTimeout(() => {
        if (!viewer.ready) refuse(ws, 'hello_timeout', '连接后 5 秒内未收到问候', 4002);
      }, timeoutMs);
      const limiter = messageLimit === undefined ? undefined : createRateLimiter({
        maxRequests: messageLimit.maxMessages ?? DEFAULT_WS_RATE_LIMIT_MAX_MESSAGES,
        windowMs: messageLimit.windowMs ?? DEFAULT_WS_RATE_LIMIT_WINDOW_MS,
      });
      const onMessage = (data: WebSocket.RawData): void => {
        if (ws.readyState !== ws.OPEN) return;
        if (limiter !== undefined && !limiter.check('connection').allowed) {
          options.audit('viewer.rate_limited', { viewer: viewer.id, remote, clientId: viewer.clientId });
          refuse(ws, 'rate_limited', '消息过于频繁，请稍后重试', 4008);
          return;
        }
        const parsed = parseClientMessage(String(data));
        if (!parsed.ok) {
          send(ws, { type: 'error', code: 'bad_message', message: parsed.error });
          return;
        }
        const message = parsed.value;
        if (!viewer.ready) {
          if (message.type !== 'hello') {
            send(ws, { type: 'error', code: 'hello_first', message: '请先发送 hello' });
            return;
          }
          if (message.version !== PROTOCOL_VERSION) {
            refuse(ws, 'version_mismatch', `网关协议版本 ${PROTOCOL_VERSION}，客户端为 ${message.version}`, 4000);
            return;
          }
          const identified = options.authenticate(message.token, message.code);
          if (!identified.ok) {
            options.audit('viewer.refused', { viewer: viewer.id, remote, clientId: message.clientId, reason: identified.reason });
            refuse(ws, identified.reason, identified.message, identified.reason === 'revoked' ? 4003 : 4001);
            return;
          }
          viewer.clientId = message.clientId;
          viewer.role = identified.role;
          if (identified.accountId !== undefined) viewer.accountId = identified.accountId;
          if (identified.session !== undefined) viewer.session = identified.session;
          viewer.ready = true;
          clearTimeout(timer);
          options.audit('viewer.connected', {
            viewer: viewer.id, remote, clientId: viewer.clientId, role: viewer.role,
            accountId: viewer.accountId ?? null, sinceSeq: message.sinceSeq ?? null,
          });
          for (const out of options.welcome(viewer, message.sinceSeq)) send(ws, out);
          return;
        }
        if (message.type === 'ping') {
          send(ws, { type: 'pong', nonce: message.nonce, t: Date.now() / 1000 });
          return;
        }
        if (message.type === 'hello') return;
        options.audit('command', { viewer: viewer.id, clientId: viewer.clientId, message });
        const refused = options.command(viewer, message);
        if (refused !== undefined) send(ws, { type: 'error', code: 'refused', message: refused });
      };
      ws.on('message', (data) => {
        // A listener that throws would take the whole process down: contain it to this viewer.
        try {
          onMessage(data);
        } catch (error) {
          options.audit('viewer.error', { viewer: viewer.id, clientId: viewer.clientId, message: error instanceof Error ? error.message : String(error) });
          refuse(ws, 'internal_error', '网关内部错误', 1011);
        }
      });
      ws.on('close', () => {
        clearTimeout(timer);
        sockets.delete(ws);
        if (viewer.ready) options.audit('viewer.disconnected', { viewer: viewer.id, clientId: viewer.clientId });
      });
      ws.on('error', () => {
        // The close event follows; nothing to answer.
      });
    },
    broadcast(message) {
      const text = encode(message);
      for (const [ws, viewer] of sockets) if (viewer.ready && ws.readyState === ws.OPEN) ws.send(text);
    },
    disconnectAccount(accountId) {
      let closed = 0;
      for (const [ws, viewer] of sockets) {
        if (viewer.accountId !== accountId) continue;
        closed++;
        ws.close(4003, 'revoked');
      }
      return closed;
    },
    count() {
      return [...sockets.values()].filter((v) => v.ready).length;
    },
    viewerOf(ws) {
      const viewer = sockets.get(ws);
      return viewer === undefined ? undefined : { id: viewer.id, ready: viewer.ready };
    },
    close() {
      for (const ws of sockets.keys()) ws.close(1001, 'hub stopping');
      sockets.clear();
    },
  };
}

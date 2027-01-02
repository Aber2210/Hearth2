// Link transport for the live page: a local/LAN WebSocket or the end-to-end encrypted relay session. Keeps the
// hello handshake timer and message parsing in one place so the session hook stays small.

import {
  parseHubMessage, PROTOCOL_VERSION,
  type ApiTunnelAnswer, type ApiTunnelRequestInput, type ClientMessage, type HubMessage,
} from '@hearth/protocol';
import { openRemoteSession, type RemoteConfig } from './remote.ts';

export interface LinkConnection {
  readonly readyState: number;
  send(text: string): void;
  close(): void;
  /** Present on remote relay links: run one /api call inside the encrypted tunnel (F12-02 extension). */
  request?(input: ApiTunnelRequestInput): Promise<ApiTunnelAnswer>;
}

export interface LinkOptions {
  localUrl: string;
  remote: RemoteConfig | undefined;
  clientId: string;
  token: string | undefined;
  code: string | undefined;
  onMessage(message: HubMessage): void;
  onClose(): void;
  /** A retryable failure only explains the wait; the page keeps reconnecting on its own. */
  onFail(message: string, retryable?: boolean): void;
}

export type OpenLinkResult = { ok: true; connection: LinkConnection } | { ok: false; error: string };

export function openLink(options: LinkOptions): OpenLinkResult {
  let closed = false;
  let connection: LinkConnection | undefined;
  let timer: number | undefined;
  const end = (): void => {
    if (closed) return;
    closed = true;
    if (timer !== undefined) {
      window.clearTimeout(timer);
      timer = undefined;
    }
    options.onClose();
  };
  const hello = (target: LinkConnection): void => {
    if (closed) return;
    const message: ClientMessage = {
      type: 'hello', clientId: options.clientId, version: PROTOCOL_VERSION, token: options.token,
      ...(options.code === undefined || options.code === '' ? {} : { code: options.code }),
    };
    target.send(JSON.stringify(message));
  };
  const deliver = (message: HubMessage): void => {
    if (closed) return;
    if (message.type === 'welcome' && timer !== undefined) {
      window.clearTimeout(timer);
      timer = undefined;
    }
    options.onMessage(message);
  };

  if (options.remote !== undefined) {
    let remote: LinkConnection | undefined;
    try {
      remote = openRemoteSession(options.remote, {
        onReady: () => {
          if (remote !== undefined) hello(remote);
        },
        onMessage: deliver,
        onClose: () => end(),
        onFail: (message, retryable) => options.onFail(message, retryable),
      });
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : '中继连接失败' };
    }
    connection = remote;
  } else {
    let ws: WebSocket;
    try {
      ws = new WebSocket(options.localUrl);
    } catch {
      return { ok: false, error: '无法连接网关' };
    }
    const local: LinkConnection = {
      get readyState() {
        return ws.readyState;
      },
      send(text) {
        if (ws.readyState === 1) ws.send(text);
      },
      close() {
        ws.close();
      },
    };
    connection = local;
    ws.onopen = () => hello(local);
    ws.onmessage = (event) => {
      if (closed) return;
      const parsed = parseHubMessage(String(event.data));
      if (!parsed.ok) {
        options.onFail(`网关发来一条读不懂的消息：${parsed.error}`);
        return;
      }
      deliver(parsed.value);
    };
    ws.onclose = () => end();
  }

  timer = window.setTimeout(() => {
    if (closed) return;
    connection?.close();
    end();
  }, 6000);
  return { ok: true, connection };
}

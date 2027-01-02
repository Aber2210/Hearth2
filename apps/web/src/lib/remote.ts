// Browser remote connector (F12-02): validate pairing parameters, dial the relay as a viewer, pin the hub's
// X25519 public key from the pairing link, and seal/unseal WebSocket frames end to end with WebCrypto.
// Handshake v2 (WU-277): the accept is opened with the pinned key (that is what authenticates the hub) and the
// frame key comes from a hub key made for this one handshake.

import {
  acceptRelayHandshake, ApiTunnelResponseSchema, base64UrlToBytes, generateE2eKeyPair, openE2eMessage,
  parseHubMessage, parseRelayHubMessage, RELAY_HANDSHAKE_VERSION, RelayAcceptV2Schema, sealE2eMessage,
  type ApiTunnelAnswer, type ApiTunnelRequestInput, type E2eKey, type E2eKeyPair, type HubMessage,
} from '@hearth/protocol';

export interface RemoteConfig {
  relayUrl: string;
  channel: string;
  hubKey: string;
  relayKey?: string;
}

/** Parameters shown back to the user; the optional relay key is never echoed in the UI summary. */
export type RemoteSummary = Pick<RemoteConfig, 'relayUrl' | 'channel' | 'hubKey'>;

export type RemoteValidation = { ok: true; config: RemoteConfig } | { ok: false; error: string };

const CHANNEL = /^[A-Za-z0-9_-]{1,64}$/;
const HUB_KEY = /^[A-Za-z0-9_-]{43}$/;

/** Accepts ws(s):// or http(s):// (converted), and fills in `/relay` for a bare host. */
export function normalizeRelayUrl(input: string): string | undefined {
  const text = input.trim();
  if (text === '') return undefined;
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    return undefined;
  }
  if (url.protocol === 'http:') url.protocol = 'ws:';
  else if (url.protocol === 'https:') url.protocol = 'wss:';
  else if (url.protocol !== 'ws:' && url.protocol !== 'wss:') return undefined;
  if (url.hostname === '') return undefined;
  if (url.pathname === '' || url.pathname === '/') url.pathname = '/relay';
  url.hash = '';
  return url.toString();
}

export function validateRemoteConfig(input: {
  relayUrl?: string | undefined;
  channel?: string | undefined;
  hubKey?: string | undefined;
  relayKey?: string | undefined;
}): RemoteValidation {
  const relayUrl = normalizeRelayUrl(input.relayUrl ?? '');
  if (relayUrl === undefined) return { ok: false, error: '中继地址必须是 ws:// 或 wss:// 地址' };
  const channel = (input.channel ?? '').trim();
  if (!CHANNEL.test(channel)) return { ok: false, error: '中继通道名只能是 1–64 位字母、数字、下划线或连字符' };
  const hubKey = (input.hubKey ?? '').trim();
  if (!HUB_KEY.test(hubKey)) return { ok: false, error: '网关公钥必须是 43 位 base64url（X25519 原始公钥）' };
  try {
    if (base64UrlToBytes(hubKey).length !== 32) return { ok: false, error: '网关公钥必须是 32 字节' };
  } catch {
    return { ok: false, error: '网关公钥不是合法的 base64url' };
  }
  const relayKey = input.relayKey?.trim();
  return {
    ok: true,
    config: { relayUrl, channel, hubKey, ...(relayKey === undefined || relayKey === '' ? {} : { relayKey }) },
  };
}

/** The relay WebSocket URL for this viewer. */
export function remoteEndpoint(config: RemoteConfig): string {
  const normalized = normalizeRelayUrl(config.relayUrl) ?? config.relayUrl;
  const url = new URL(normalized);
  url.searchParams.set('channel', config.channel);
  url.searchParams.set('role', 'viewer');
  if (config.relayKey !== undefined) url.searchParams.set('key', config.relayKey);
  return url.toString();
}

/** Read a pairing link query: `?relay=…&channel=…&hubKey=…[&relayKey=…]`; undefined when no remote params exist. */
export function remoteConfigFromSearch(search: string): RemoteValidation | undefined {
  const params = new URLSearchParams(search);
  const relay = params.get('relay');
  const channel = params.get('channel');
  const hubKey = params.get('hubKey');
  if (relay === null && channel === null && hubKey === null) return undefined;
  return validateRemoteConfig({
    relayUrl: relay ?? '',
    channel: channel ?? '',
    hubKey: hubKey ?? '',
    relayKey: params.get('relayKey') ?? undefined,
  });
}

export function remoteSummary(config: RemoteConfig): RemoteSummary {
  return { relayUrl: config.relayUrl, channel: config.channel, hubKey: config.hubKey };
}

export interface RemoteSessionHandlers {
  /** Handshake finished and the pinned hub key matched; frames may now be sealed and sent. */
  onReady(): void;
  onMessage(message: HubMessage): void;
  onClose(code: number, reason: string): void;
  /** A retryable failure only explains the wait: the page reconnects by itself instead of waiting for the user. */
  onFail(message: string, retryable?: boolean): void;
}

export interface RemoteSessionOptions {
  /** How long the hello may go unanswered before the session gives up with a retryable failure (default 5 s). */
  handshakeTimeoutMs?: number;
}

export const DEFAULT_HANDSHAKE_TIMEOUT_MS = 5000;

/** The slice of a WebSocket-like session the app needs: send an already-JSON-encoded message. */
export interface RemoteSession {
  /** 0 before the handshake finishes, then the underlying WebSocket state (1 open, 3 closed). */
  readonly readyState: number;
  /** Seal and send one client message JSON text; ordered with previous sends. */
  send(text: string): void;
  /** Ask the hub to run one /api/ call inside the encrypted tunnel (F12-02 extension). */
  request(input: ApiTunnelRequestInput): Promise<ApiTunnelAnswer>;
  close(): void;
}

export function openRemoteSession(
  config: RemoteConfig, handlers: RemoteSessionHandlers, options: RemoteSessionOptions = {},
): RemoteSession {
  let ws: WebSocket;
  try {
    ws = new WebSocket(remoteEndpoint(config));
  } catch {
    throw new Error('无法打开中继连接');
  }
  let pair: E2eKeyPair | undefined;
  let key: E2eKey | undefined;
  let closed = false;
  let nextRequestId = 0;
  let nextSendSeq = 0;
  let nextReceiveSeq = 0;
  let sendChain: Promise<void> = Promise.resolve();
  let receiveChain: Promise<void> = Promise.resolve();
  const pending = new Map<string, { resolve: (answer: ApiTunnelAnswer) => void; reject: (error: Error) => void; timer: number }>();

  const rejectPending = (message: string): void => {
    for (const [id, waiter] of pending) {
      window.clearTimeout(waiter.timer);
      waiter.reject(new Error(message));
      pending.delete(id);
    }
  };

  const enqueueSeal = (text: string, onFailure?: () => void): void => {
    if (closed || key === undefined || ws.readyState !== 1) {
      onFailure?.();
      return;
    }
    const sessionKey = key;
    sendChain = sendChain.then(async () => {
      if (closed) return;
      try {
        const seq = nextSendSeq;
        const sealed = await sealE2eMessage(sessionKey, text, seq);
        nextSendSeq = seq + 1;
        if (ws.readyState === 1) ws.send(JSON.stringify({ type: 'e2e.sealed', ...sealed }));
      } catch {
        onFailure?.();
      }
    });
  };

  // A hello nobody answered used to end in a silent close six seconds later (WU-279, K9). Five seconds in, the
  // session says so and lets the page reconnect; the timer is cleared on every way out below.
  let handshakeTimer: number | undefined;
  const clearHandshakeTimer = (): void => {
    if (handshakeTimer !== undefined) window.clearTimeout(handshakeTimer);
    handshakeTimer = undefined;
  };

  const fail = (message: string, retryable = false): void => {
    if (closed) return;
    closed = true;
    clearHandshakeTimer();
    rejectPending(message);
    handlers.onFail(message, retryable);
    handlers.onClose(4001, 'remote_failed');
    try {
      ws.close();
    } catch {
      // Already closing.
    }
  };
  handshakeTimer = window.setTimeout(
    () => fail('网关没有应答加密握手，正在重试', true), options.handshakeTimeoutMs ?? DEFAULT_HANDSHAKE_TIMEOUT_MS,
  );

  ws.addEventListener('open', () => {
    void (async () => {
      try {
        const made = await generateE2eKeyPair();
        if (closed || ws.readyState !== 1) return;
        pair = made;
        ws.send(JSON.stringify({ type: 'e2e.hello', pub: made.publicKeyText, v: RELAY_HANDSHAKE_VERSION }));
      } catch {
        fail('无法生成端到端会话密钥');
      }
    })();
  });

  ws.addEventListener('message', (event) => {
    if (closed) return;
    const message = parseRelayHubMessage(String(event.data));
    if (message === undefined) {
      fail('中继发来无法解析的帧');
      return;
    }
    if (message.type === 'e2e.accept') {
      if (key !== undefined) return;
      const currentPair = pair;
      if (currentPair === undefined) {
        fail('握手顺序错误：尚未发送 hello');
        return;
      }
      // A hub still on the pre-WU-277 handshake answers with a bare `hubPub`; say so instead of failing on
      // the first sealed frame.
      const accept = RelayAcceptV2Schema.safeParse(message);
      if (!accept.success) {
        fail('网关版本过旧：端到端握手方式已升级，请更新网关后重试');
        return;
      }
      void (async () => {
        try {
          const result = await acceptRelayHandshake(currentPair, config.hubKey, accept.data);
          if (closed) return;
          if (!result.ok) {
            fail(result.reason === 'unauthenticated' ? '网关公钥不匹配，可能被中间人替换' : '握手应答不属于本次连接，已拒绝');
            return;
          }
          key = result.sessionKey;
          clearHandshakeTimer();
          handlers.onReady();
        } catch {
          fail('端到端密钥协商失败');
        }
      })();
      return;
    }
    if (message.type === 'e2e.close') {
      const code = message.code ?? 1000;
      // Queue behind already-received sealed frames so a refusal error sent just before close is still delivered.
      receiveChain = receiveChain.then(() => {
        if (closed) return;
        closed = true;
        clearHandshakeTimer();
        rejectPending('远程中继关闭了连接');
        try {
          ws.close();
        } catch {
          // Already closing.
        }
        handlers.onClose(code, 'remote_closed');
      });
      return;
    }
    receiveChain = receiveChain.then(async () => {
      if (closed || key === undefined) return;
      if (message.seq !== nextReceiveSeq) {
        fail('端到端消息序号不匹配，已拒绝可能的旧消息重放');
        return;
      }
      try {
        const plain = await openE2eMessage(key, { iv: message.iv, ct: message.ct, seq: message.seq }, nextReceiveSeq);
        nextReceiveSeq += 1;
        let tagged: unknown;
        try {
          tagged = JSON.parse(plain);
        } catch {
          tagged = undefined;
        }
        const tag = typeof tagged === 'object' && tagged !== null ? (tagged as { type?: unknown }).type : undefined;
        if (tag === 'api.response') {
          const response = ApiTunnelResponseSchema.safeParse(tagged);
          if (!response.success) {
            fail('网关发来无法解析的接口响应');
            return;
          }
          const waiter = pending.get(response.data.id);
          if (waiter !== undefined) {
            window.clearTimeout(waiter.timer);
            pending.delete(response.data.id);
            waiter.resolve({ status: response.data.status, body: response.data.body });
          }
          return;
        }
        const parsed = parseHubMessage(plain);
        if (!parsed.ok) {
          fail(`网关发来一条读不懂的消息：${parsed.error}`);
          return;
        }
        if (!closed) handlers.onMessage(parsed.value);
      } catch {
        fail('端到端解密失败');
      }
    });
  });

  ws.addEventListener('close', (event) => {
    receiveChain = receiveChain.then(() => {
      if (closed) return;
      closed = true;
      clearHandshakeTimer();
      rejectPending('远程中继连接已断开');
      handlers.onClose(event.code, event.reason || 'closed');
    });
  });
  ws.addEventListener('error', () => {
    // The close event follows in browsers; nothing to send here.
  });

  return {
    get readyState() {
      if (closed) return 3;
      if (key === undefined) return 0;
      return ws.readyState;
    },
    send(text: string) {
      enqueueSeal(text);
    },
    request(input: ApiTunnelRequestInput) {
      if (closed || key === undefined || ws.readyState !== 1) {
        return Promise.reject(new Error('远程中继尚未连接或握手未完成'));
      }
      nextRequestId += 1;
      const id = `api-${nextRequestId}`;
      return new Promise<ApiTunnelAnswer>((resolve, reject) => {
        const timer = window.setTimeout(() => {
          pending.delete(id);
          reject(new Error('远程接口请求超时'));
        }, 8000);
        pending.set(id, { resolve, reject, timer });
        enqueueSeal(JSON.stringify({ type: 'api.request', id, ...input }), () => {
          const waiter = pending.get(id);
          if (waiter !== undefined) {
            window.clearTimeout(waiter.timer);
            pending.delete(id);
            waiter.reject(new Error('远程接口请求发送失败'));
          }
        });
      });
    },
    close() {
      if (closed) return;
      closed = true;
      clearHandshakeTimer();
      rejectPending('远程中继连接已关闭');
      try {
        ws.close();
      } catch {
        // Already closing.
      }
    },
  };
}

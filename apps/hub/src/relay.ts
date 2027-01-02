// Relay for remote viewing (F12-02): a dumb forwarder. It pairs one hub tunnel with one viewer per channel and
// copies frames verbatim between them. It never parses, decrypts or stores payloads; only framing metadata
// (channel, role, optional account token/key) is read.

import { timingSafeEqual } from 'node:crypto';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { WebSocketServer, WebSocket } from 'ws';
import { refuseBadTarget, requestPath, requestUrl } from './httpPath.ts';
import { DEFAULT_RATE_LIMIT_MAX_REQUESTS, DEFAULT_RATE_LIMIT_WINDOW_MS } from './rateLimit.ts';
import { matchRelayAccount, normalizeRelayAccounts } from './relayAccounts.ts';
import {
  DEFAULT_RELAY_ACCOUNT_EGRESS_LIMIT_MAX, DEFAULT_RELAY_ACCOUNT_EGRESS_LIMIT_MAX_BYTES,
  DEFAULT_RELAY_ACCOUNT_RATE_LIMIT_MAX, DEFAULT_RELAY_ACCOUNT_RATE_LIMIT_MAX_BYTES,
  DEFAULT_RELAY_CHANNEL_EGRESS_LIMIT_MAX, DEFAULT_RELAY_CHANNEL_EGRESS_LIMIT_MAX_BYTES,
  DEFAULT_RELAY_CHANNEL_RATE_LIMIT_MAX, DEFAULT_RELAY_CHANNEL_RATE_LIMIT_MAX_BYTES,
  DEFAULT_RELAY_EGRESS_LIMIT_MAX, DEFAULT_RELAY_EGRESS_LIMIT_MAX_BYTES,
  DEFAULT_RELAY_GLOBAL_EGRESS_LIMIT_MAX, DEFAULT_RELAY_GLOBAL_EGRESS_LIMIT_MAX_BYTES,
  DEFAULT_RELAY_GLOBAL_RATE_LIMIT_MAX, DEFAULT_RELAY_GLOBAL_RATE_LIMIT_MAX_BYTES,
  DEFAULT_RELAY_MAX_CHANNELS, DEFAULT_RELAY_MAX_CONNECTIONS, DEFAULT_RELAY_MAX_FRAME_BYTES,
  DEFAULT_RELAY_RATE_LIMIT_MAX_BYTES, DEFAULT_RELAY_ROLE_EGRESS_LIMIT_MAX, DEFAULT_RELAY_ROLE_EGRESS_LIMIT_MAX_BYTES,
  DEFAULT_RELAY_ROLE_RATE_LIMIT_MAX, DEFAULT_RELAY_ROLE_RATE_LIMIT_MAX_BYTES,
  RELAY_CLOSE_RATE_LIMITED, type RelayOptions, type RelayRateLimitOptions, type RelayStats, type RelayStatus,
} from './relayOptions.ts';
import { createRelayFrameQuota, type RelayFrameQuota } from './relayQuota.ts';
import { createRelayShaper, type RelayShaper } from './relayShaper.ts';

export * from './relayOptions.ts';

export interface Relay {
  readonly port: number;
  /** WebSocket endpoint, e.g. ws://127.0.0.1:8788/relay. */
  readonly url: string;
  status(): RelayStatus[];
  stats(): RelayStats;
  close(): Promise<void>;
}

const CHANNEL = /^[A-Za-z0-9_-]{1,64}$/;

const frameBytesOf = (data: unknown): number => {
  if (typeof data === 'string') return Buffer.byteLength(data, 'utf8');
  if (Buffer.isBuffer(data)) return data.length;
  if (data instanceof ArrayBuffer) return data.byteLength;
  if (ArrayBuffer.isView(data)) return data.byteLength;
  if (Array.isArray(data)) {
    return data.reduce<number>((sum, part) => sum + (Buffer.isBuffer(part) ? part.length : 0), 0);
  }
  return 0;
};

const sameKey = (given: string, wanted: string): boolean => {
  const a = Buffer.from(given, 'utf8');
  const b = Buffer.from(wanted, 'utf8');
  return a.length === b.length && timingSafeEqual(a, b);
};

/** Build a relay endpoint URL for a channel and role; accepts a base ws(s) URL or one already ending in /relay. */
export function relayEndpoint(url: string, channel: string, role: 'hub' | 'viewer', key?: string): string {
  const parsed = new URL(url);
  if (parsed.protocol !== 'ws:' && parsed.protocol !== 'wss:') throw new Error('中继地址必须是 ws:// 或 wss://');
  if (!CHANNEL.test(channel)) throw new Error('中继通道名只能是 1–64 位字母、数字、下划线或连字符');
  if (parsed.pathname === '' || parsed.pathname === '/') parsed.pathname = '/relay';
  parsed.searchParams.set('channel', channel);
  parsed.searchParams.set('role', role);
  if (key !== undefined) parsed.searchParams.set('key', key);
  return parsed.toString();
}

interface Pair {
  hub?: WebSocket;
  viewer?: WebSocket;
}

export async function createRelay(options: RelayOptions = {}): Promise<Relay> {
  const channels = new Map<string, Pair>();
  const normalizeKey = (value: string | undefined): string | undefined =>
    value === undefined || value === '' ? undefined : value;
  const sharedKey = normalizeKey(options.key);
  const hubKey = normalizeKey(options.hubKey);
  const viewerKey = normalizeKey(options.viewerKey);
  const accounts = normalizeRelayAccounts(options.accounts);
  let rejectedAuth = 0;
  let rejectedProtocol = 0;
  let rejectedLimit = 0;
  let rateLimitedFrames = 0;
  let roleLimitedFrames = 0;
  let roleLimitedBytes = 0;
  let accountLimitedFrames = 0;
  let accountLimitedBytes = 0;
  let egressLimitedFrames = 0;
  let egressLimitedBytes = 0;
  let roleEgressLimitedFrames = 0;
  let roleEgressLimitedBytes = 0;
  let accountEgressLimitedFrames = 0;
  let accountEgressLimitedBytes = 0;
  let shapingOverflowFrames = 0;
  let shapingOverflowBytes = 0;
  let shapingPauseCount = 0;
  let forwardedFrames = 0;
  let forwardedBytes = 0;
  const accountSockets = new Map<WebSocket, string>();
  const stats = (): RelayStats => {
    let hubConnections = 0;
    let viewerConnections = 0;
    for (const pair of channels.values()) {
      if (pair.hub !== undefined && pair.hub.readyState === WebSocket.OPEN) hubConnections += 1;
      if (pair.viewer !== undefined && pair.viewer.readyState === WebSocket.OPEN) viewerConnections += 1;
    }
    let accountConnections = 0;
    for (const socket of accountSockets.keys()) if (socket.readyState === WebSocket.OPEN) accountConnections += 1;
    return {
      connections: hubConnections + viewerConnections,
      channels: channels.size,
      hubConnections,
      viewerConnections,
      accountConnections,
      rejectedAuth,
      rejectedProtocol,
      rejectedLimit,
      rateLimitedFrames,
      roleLimitedFrames,
      roleLimitedBytes,
      accountLimitedFrames,
      accountLimitedBytes,
      egressLimitedFrames,
      egressLimitedBytes,
      roleEgressLimitedFrames,
      roleEgressLimitedBytes,
      accountEgressLimitedFrames,
      accountEgressLimitedBytes,
      shapingOverflowFrames,
      shapingOverflowBytes,
      shapingPauseCount,
      forwardedFrames,
      forwardedBytes,
    };
  };
  const positiveLimit = (raw: number | false | undefined, fallback: number): number | undefined =>
    raw === false ? undefined : raw === undefined || !Number.isFinite(raw) ? fallback : Math.max(1, Math.floor(raw));
  const maxConnections = positiveLimit(options.maxConnections, DEFAULT_RELAY_MAX_CONNECTIONS);
  const maxChannels = positiveLimit(options.maxChannels, DEFAULT_RELAY_MAX_CHANNELS);
  const makeQuota = (limit: RelayRateLimitOptions, dMax: number, dBytes: number): RelayFrameQuota =>
    createRelayFrameQuota({
      maxMessages: limit.maxMessages ?? dMax,
      maxBytes: limit.maxBytes ?? dBytes,
      windowMs: limit.windowMs ?? DEFAULT_RATE_LIMIT_WINDOW_MS,
    });
  const relayLimit = options.rateLimit === false ? undefined : options.rateLimit ?? {};
  const globalLimit = options.globalRateLimit === false ? undefined : options.globalRateLimit ?? {};
  const globalQuota = globalLimit === undefined
    ? undefined
    : makeQuota(globalLimit, DEFAULT_RELAY_GLOBAL_RATE_LIMIT_MAX, DEFAULT_RELAY_GLOBAL_RATE_LIMIT_MAX_BYTES);
  const channelLimit = options.channelRateLimit === false ? undefined : options.channelRateLimit ?? {};
  const channelQuotas = new Map<string, RelayFrameQuota>();
  const channelQuotaFor = (channel: string): RelayFrameQuota => {
    const existing = channelQuotas.get(channel);
    if (existing !== undefined) return existing;
    if (channelQuotas.size >= 10_000) {
      const oldest = channelQuotas.keys().next().value;
      if (oldest !== undefined) channelQuotas.delete(oldest);
    }
    const quota = makeQuota(channelLimit ?? {}, DEFAULT_RELAY_CHANNEL_RATE_LIMIT_MAX, DEFAULT_RELAY_CHANNEL_RATE_LIMIT_MAX_BYTES);
    channelQuotas.set(channel, quota);
    return quota;
  };
  const roleLimit = options.roleRateLimit === false ? undefined : options.roleRateLimit ?? {};
  const roleQuotas: Record<'hub' | 'viewer', RelayFrameQuota> | undefined = roleLimit === undefined ? undefined : {
    hub: makeQuota(roleLimit, DEFAULT_RELAY_ROLE_RATE_LIMIT_MAX, DEFAULT_RELAY_ROLE_RATE_LIMIT_MAX_BYTES),
    viewer: makeQuota(roleLimit, DEFAULT_RELAY_ROLE_RATE_LIMIT_MAX, DEFAULT_RELAY_ROLE_RATE_LIMIT_MAX_BYTES),
  };
  const accountInLimit = options.accountRateLimit === false ? undefined : options.accountRateLimit ?? {};
  const accountOutLimit = options.accountEgressLimit === false ? undefined : options.accountEgressLimit ?? {};
  const accountInQuotas = new Map<string, RelayFrameQuota>();
  const accountOutQuotas = new Map<string, RelayFrameQuota>();
  for (const account of accounts) {
    if (accountInLimit !== undefined) {
      accountInQuotas.set(account.id, makeQuota(accountInLimit, DEFAULT_RELAY_ACCOUNT_RATE_LIMIT_MAX, DEFAULT_RELAY_ACCOUNT_RATE_LIMIT_MAX_BYTES));
    }
    if (accountOutLimit !== undefined) {
      accountOutQuotas.set(account.id, makeQuota(accountOutLimit, DEFAULT_RELAY_ACCOUNT_EGRESS_LIMIT_MAX, DEFAULT_RELAY_ACCOUNT_EGRESS_LIMIT_MAX_BYTES));
    }
  }
  const egressLimit = options.egressLimit === false ? undefined : options.egressLimit ?? {};
  const egressQuotas = new WeakMap<WebSocket, RelayFrameQuota>();
  const globalEgressLimit = options.globalEgressLimit === false ? undefined : options.globalEgressLimit ?? {};
  const globalEgressQuota = globalEgressLimit === undefined
    ? undefined
    : makeQuota(globalEgressLimit, DEFAULT_RELAY_GLOBAL_EGRESS_LIMIT_MAX, DEFAULT_RELAY_GLOBAL_EGRESS_LIMIT_MAX_BYTES);
  const channelEgressLimit = options.channelEgressLimit === false ? undefined : options.channelEgressLimit ?? {};
  const channelEgressQuotas = new Map<string, RelayFrameQuota>();
  const channelEgressQuotaFor = (channel: string): RelayFrameQuota => {
    const existing = channelEgressQuotas.get(channel);
    if (existing !== undefined) return existing;
    if (channelEgressQuotas.size >= 10_000) {
      const oldest = channelEgressQuotas.keys().next().value;
      if (oldest !== undefined) channelEgressQuotas.delete(oldest);
    }
    const quota = makeQuota(channelEgressLimit ?? {}, DEFAULT_RELAY_CHANNEL_EGRESS_LIMIT_MAX, DEFAULT_RELAY_CHANNEL_EGRESS_LIMIT_MAX_BYTES);
    channelEgressQuotas.set(channel, quota);
    return quota;
  };
  const roleEgressLimit = options.roleEgressLimit === false ? undefined : options.roleEgressLimit ?? {};
  const roleEgressQuotas: Record<'hub' | 'viewer', RelayFrameQuota> | undefined = roleEgressLimit === undefined ? undefined : {
    hub: makeQuota(roleEgressLimit, DEFAULT_RELAY_ROLE_EGRESS_LIMIT_MAX, DEFAULT_RELAY_ROLE_EGRESS_LIMIT_MAX_BYTES),
    viewer: makeQuota(roleEgressLimit, DEFAULT_RELAY_ROLE_EGRESS_LIMIT_MAX, DEFAULT_RELAY_ROLE_EGRESS_LIMIT_MAX_BYTES),
  };
  const maxFrameBytes = positiveLimit(options.maxFrameBytes, DEFAULT_RELAY_MAX_FRAME_BYTES);
  const egressShaping = options.egressShaping === false ? undefined : options.egressShaping;
  const shapers = new WeakMap<WebSocket, RelayShaper>();
  const sockets = new WebSocketServer({
    noServer: true,
    ...(maxFrameBytes === undefined ? {} : { maxPayload: maxFrameBytes }),
  });
  const reject = (socket: import('node:stream').Duplex, status: string): void => {
    socket.write(`HTTP/1.1 ${status}\r\nConnection: close\r\n\r\n`);
    socket.destroy();
  };
  const onRequest = (req: IncomingMessage, res: ServerResponse): void => {
    const path = requestPath(req);
    if (path === undefined) {
      refuseBadTarget(res);
      return;
    }
    if (req.method === 'GET' && path === '/status') {
      const body = JSON.stringify({ ok: true, ...stats() });
      res.writeHead(200, {
        'content-type': 'application/json; charset=utf-8',
        'content-length': Buffer.byteLength(body),
        'cache-control': 'no-store',
      });
      res.end(body);
      return;
    }
    res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
    res.end('Hearth 中继：请在 /relay 建立 WebSocket 连接。');
  };
  const server = createServer(onRequest);
  server.on('upgrade', (req, socket, head) => {
    const url = requestUrl(req);
    if (url === undefined) {
      rejectedProtocol += 1;
      reject(socket, '400 Bad Request');
      return;
    }
    if (url.pathname !== '/relay') {
      rejectedProtocol += 1;
      reject(socket, '404 Not Found');
      return;
    }
    const channel = url.searchParams.get('channel') ?? '';
    const role = url.searchParams.get('role');
    if (!CHANNEL.test(channel) || (role !== 'hub' && role !== 'viewer')) {
      rejectedProtocol += 1;
      reject(socket, '400 Bad Request');
      return;
    }
    const presented = url.searchParams.get('key') ?? '';
    const account = matchRelayAccount(accounts, role, presented);
    const expectedKey = role === 'hub' ? hubKey ?? sharedKey : viewerKey ?? sharedKey;
    const keyOk = expectedKey !== undefined && sameKey(presented, expectedKey);
    const roleHasAccounts = accounts.some((entry) => entry.role === role);
    if (account === undefined && (roleHasAccounts ? !keyOk : expectedKey !== undefined && !keyOk)) {
      rejectedAuth += 1;
      reject(socket, '401 Unauthorized');
      return;
    }
    if (maxConnections !== undefined && sockets.clients.size >= maxConnections) {
      rejectedLimit += 1;
      reject(socket, '503 Service Unavailable');
      return;
    }
    if (!channels.has(channel) && maxChannels !== undefined && channels.size >= maxChannels) {
      rejectedLimit += 1;
      reject(socket, '503 Service Unavailable');
      return;
    }
    sockets.handleUpgrade(req, socket, head, (ws) => {
      const pair = channels.get(channel) ?? {};
      channels.set(channel, pair);
      if (role === 'hub') {
        if (pair.hub !== undefined && pair.hub.readyState === WebSocket.OPEN) {
          ws.close(4409, 'hub_exists');
          return;
        }
        pair.hub = ws;
      } else {
        if (pair.hub === undefined || pair.hub.readyState !== WebSocket.OPEN) {
          ws.close(4404, 'no_hub');
          if (pair.hub === undefined && pair.viewer === undefined) channels.delete(channel);
          return;
        }
        if (pair.viewer !== undefined && pair.viewer.readyState === WebSocket.OPEN) {
          ws.close(4409, 'viewer_exists');
          return;
        }
        pair.viewer = ws;
      }
      const peer = (): WebSocket | undefined => (role === 'hub' ? pair.viewer : pair.hub);
      if (account !== undefined) accountSockets.set(ws, account.id);
      const accountInQuota = account === undefined ? undefined : accountInQuotas.get(account.id);
      const roleInQuota = roleQuotas?.[role];
      if (egressLimit !== undefined) {
        egressQuotas.set(ws, makeQuota(egressLimit, DEFAULT_RELAY_EGRESS_LIMIT_MAX, DEFAULT_RELAY_EGRESS_LIMIT_MAX_BYTES));
      }
      const connectionQuota = relayLimit === undefined
        ? undefined
        : makeQuota(relayLimit, DEFAULT_RATE_LIMIT_MAX_REQUESTS, DEFAULT_RELAY_RATE_LIMIT_MAX_BYTES);
      ws.on('message', (data) => {
        if (ws.readyState !== WebSocket.OPEN) return;
        const size = frameBytesOf(data);
        const channelQuota = channelLimit === undefined ? undefined : channelQuotaFor(channel);
        const denied = (channelQuota !== undefined && !channelQuota.check(size)) ? 'channel'
          : (roleInQuota !== undefined && !roleInQuota.check(size)) ? 'role'
          : (accountInQuota !== undefined && !accountInQuota.check(size)) ? 'account'
          : (globalQuota !== undefined && !globalQuota.check(size)) ? 'global'
          : (connectionQuota !== undefined && !connectionQuota.check(size)) ? 'connection' : undefined;
        if (denied !== undefined) {
          rateLimitedFrames += 1;
          if (denied === 'role') {
            roleLimitedFrames += 1;
            roleLimitedBytes += size;
          } else if (denied === 'account') {
            accountLimitedFrames += 1;
            accountLimitedBytes += size;
          }
          options.onRateLimited?.(role, channel);
          ws.close(RELAY_CLOSE_RATE_LIMITED, 'rate_limited');
          return;
        }
        const text = typeof data === 'string' ? data : Buffer.from(data as Buffer).toString('utf8');
        const target = peer();
        if (target === undefined || target.readyState !== WebSocket.OPEN) return;
        const targetQuota = egressQuotas.get(target);
        const channelEgressQuota = channelEgressLimit === undefined ? undefined : channelEgressQuotaFor(channel);
        const targetRole = role === 'hub' ? 'viewer' : 'hub';
        const roleEgressQuota = roleEgressQuotas?.[targetRole];
        const targetAccount = accountSockets.get(target);
        const targetAccountQuota = targetAccount === undefined ? undefined : accountOutQuotas.get(targetAccount);
        const egressDenied = (channelEgressQuota !== undefined && !channelEgressQuota.check(size)) ? 'other'
          : (roleEgressQuota !== undefined && !roleEgressQuota.check(size)) ? 'role'
          : (targetAccountQuota !== undefined && !targetAccountQuota.check(size)) ? 'account'
          : (globalEgressQuota !== undefined && !globalEgressQuota.check(size)) ? 'other'
          : (targetQuota !== undefined && !targetQuota.check(size)) ? 'other' : undefined;
        if (egressDenied !== undefined) {
          egressLimitedFrames += 1;
          egressLimitedBytes += size;
          if (egressDenied === 'role') {
            roleEgressLimitedFrames += 1;
            roleEgressLimitedBytes += size;
          } else if (egressDenied === 'account') {
            accountEgressLimitedFrames += 1;
            accountEgressLimitedBytes += size;
          }
          options.onRateLimited?.(targetRole, channel);
          target.close(RELAY_CLOSE_RATE_LIMITED, 'egress_limited');
          return;
        }
        if (egressShaping === undefined) {
          forwardedFrames += 1;
          forwardedBytes += size;
          options.onForward?.(role, text);
          target.send(text);
          return;
        }
        let shaper = shapers.get(target);
        if (shaper === undefined) {
          let pausedSource = false;
          shaper = createRelayShaper(egressShaping, {
            send(data, bytes) {
              if (target.readyState !== WebSocket.OPEN) return;
              forwardedFrames += 1;
              forwardedBytes += bytes;
              options.onForward?.(role, data);
              target.send(data);
            },
            onOverflow(bytes) {
              shapingOverflowFrames += 1;
              shapingOverflowBytes += bytes;
              options.onRateLimited?.(targetRole, channel);
              target.close(RELAY_CLOSE_RATE_LIMITED, 'shaping_overflow');
            },
            onPause() {
              if (!pausedSource && ws.readyState === WebSocket.OPEN) {
                pausedSource = true;
                shapingPauseCount += 1;
                ws.pause();
              }
            },
            onResume() {
              if (pausedSource && ws.readyState === WebSocket.OPEN) {
                pausedSource = false;
                ws.resume();
              }
            },
          });
          shapers.set(target, shaper);
        }
        shaper.enqueue(text, size);
      });
      let dropped = false;
      const drop = (): void => {
        if (dropped) return;
        dropped = true;
        accountSockets.delete(ws);
        if (role === 'hub') {
          if (pair.hub === ws) pair.hub = undefined;
        } else if (pair.viewer === ws) {
          pair.viewer = undefined;
        }
        const target = peer();
        shapers.get(ws)?.clear();
        if (target !== undefined) shapers.get(target)?.clear();
        if (target !== undefined && target.readyState === WebSocket.OPEN) target.close(4000, 'peer_closed');
        if (pair.hub === undefined && pair.viewer === undefined) channels.delete(channel);
      };
      ws.on('close', drop);
      ws.on('error', drop);
    });
  });
  const host = options.host ?? '127.0.0.1';
  const port = options.port ?? 8788;
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, () => {
      server.off('error', reject);
      resolve();
    });
  });
  const address = server.address();
  const actual = typeof address === 'object' && address !== null ? address.port : port;
  const shown = host === '0.0.0.0' ? '127.0.0.1' : host;
  return {
    port: actual,
    url: `ws://${shown}:${actual}/relay`,
    status() {
      const out: RelayStatus[] = [];
      for (const [channel, pair] of channels) {
        out.push({
          channel,
          hub: pair.hub !== undefined && pair.hub.readyState === WebSocket.OPEN,
          viewer: pair.viewer !== undefined && pair.viewer.readyState === WebSocket.OPEN,
        });
      }
      return out;
    },
    stats,
    async close() {
      for (const pair of channels.values()) {
        for (const socket of [pair.hub, pair.viewer]) if (socket !== undefined) shapers.get(socket)?.clear();
        pair.hub?.close(1001, 'relay stopping');
        pair.viewer?.close(1001, 'relay stopping');
      }
      channels.clear();
      accountSockets.clear();
      sockets.close();
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

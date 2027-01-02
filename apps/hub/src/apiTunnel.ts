// Encrypted API tunnel adapter (F12-02): replays one tunnel request through the same local handleApi pipeline.
import type { IncomingMessage, ServerResponse } from 'node:http';
import { EventEmitter } from 'node:events';
import type { ApiTunnelAnswer, ApiTunnelRequestInput } from '@hearth/protocol';
import { handleApi, type ApiHandlers } from './api.ts';

const MAX_BODY_BYTES = 16 * 1024;

/**
 * Run one local API call from an end-to-end tunnel request (F12-02). Builds an in-memory request/response pair so
 * the exact same auth, RBAC, validation, routes and audit as a direct HTTP call apply; only /api/ paths are allowed.
 */
export async function callApi(h: ApiHandlers, request: ApiTunnelRequestInput): Promise<ApiTunnelAnswer> {
  if (request.method !== 'GET' && request.method !== 'POST') {
    return { status: 405, body: { error: 'method_not_allowed', message: '隧道只支持 GET/POST' } };
  }
  if (!request.path.startsWith('/api/') || request.path.startsWith('//')) {
    return { status: 404, body: { error: 'not_found', message: '只能经隧道访问 /api/ 接口' } };
  }
  const payload = request.body === undefined ? '' : JSON.stringify(request.body);
  if (payload === undefined || Buffer.byteLength(payload, 'utf8') > MAX_BODY_BYTES) {
    return { status: 400, body: { error: 'bad_request', message: '请求体过大' } };
  }
  const headers: Record<string, string> = { 'content-type': 'application/json' };
  if (request.token !== undefined) headers.authorization = `Bearer ${request.token}`;
  if (request.code !== undefined) headers['x-totp-code'] = request.code;
  const req = new EventEmitter() as unknown as IncomingMessage;
  req.url = request.path;
  req.method = request.method;
  req.headers = headers;
  // Rate limits key on the peer address. A tunnel has no TCP peer of its own, so the relay tunnel names its
  // channel and viewer (WU-277); callers without one share a single bucket instead of the local peer's.
  (req as { socket?: { remoteAddress?: string } }).socket = { remoteAddress: request.sourceKey ?? 'relay' };
  let status = 200;
  let text = '';
  let finish: () => void = () => undefined;
  const done = new Promise<void>((resolve) => {
    finish = resolve;
  });
  const res = {
    // Only the status and body cross the tunnel; a 429 body already carries retryAfterMs. Without this method
    // a rate-limit hit threw and surfaced as a 400 (WU-277).
    setHeader() {
      return this;
    },
    writeHead(code: number) {
      status = code;
      return this;
    },
    end(chunk?: string | Buffer) {
      text = chunk === undefined ? '' : String(chunk);
      finish();
      return this;
    },
  } as unknown as ServerResponse;
  const handled = handleApi(req, res, h).catch((error: unknown) => {
    status = 400;
    text = JSON.stringify({ error: 'bad_request', message: error instanceof Error ? error.message : '请求无法处理' });
    finish();
    return true;
  });
  const timer = setTimeout(() => finish(), 5000);
  timer.unref?.();
  setImmediate(() => {
    try {
      const emitter = req as unknown as EventEmitter;
      if (payload.length > 0) emitter.emit('data', Buffer.from(payload, 'utf8'));
      emitter.emit('end');
    } catch {
      finish();
    }
  });
  await Promise.all([handled, done]);
  clearTimeout(timer);
  let body: unknown;
  try {
    body = text === '' ? undefined : JSON.parse(text) as unknown;
  } catch {
    body = { message: text };
  }
  return { status, body };
}

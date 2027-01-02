// Operations HTTP routes (F13-04/F13-05): owner-only diagnostics, local log tails and config backup/restore.
// Dispatched from api.ts before the regular route chain; POST routes are covered by the `ops.write` RBAC/write limit.

import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Role } from '@hearth/protocol';
import { allowed } from './auth.ts';
import { formatPrometheusMetrics, PROMETHEUS_CONTENT_TYPE } from './opsMetrics.ts';
import type { ApiHandlers } from './api.ts';

export interface OpsRouteContext {
  method: string;
  route: string;
  url: URL;
  h: ApiHandlers;
  actor: { by: string; role: Role; accountId: string | null };
}

const MAX_OPS_BODY_BYTES = 512 * 1024;

const json = (res: ServerResponse, status: number, body: unknown): void => {
  const text = JSON.stringify(body);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(text),
    'cache-control': 'no-store',
  });
  res.end(text);
};

const readJson = (req: IncomingMessage): Promise<Record<string, unknown>> =>
  new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size > MAX_OPS_BODY_BYTES) {
        reject(new Error('请求体过大'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (chunks.length === 0) {
        resolve({});
        return;
      }
      try {
        const value = JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown;
        resolve(typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : {});
      } catch {
        reject(new Error('请求体不是合法的 JSON'));
      }
    });
    req.on('error', reject);
  });

const requireOwner = (res: ServerResponse, ctx: OpsRouteContext, action: 'ops.read' | 'ops.write'): boolean => {
  if (allowed(ctx.actor.role, action)) return true;
  ctx.h.journal.audit('authz.denied', {
    transport: 'http', role: ctx.actor.role, accountId: ctx.actor.accountId, action, method: ctx.method, path: ctx.url.pathname,
  });
  json(res, 403, { error: 'forbidden', message: `权限不足：${ctx.actor.role} 不能执行 ${action}` });
  return false;
};

/** Handle `/api/ops/*`; returns false for unrelated routes so api.ts keeps its normal dispatch. */
export async function handleOpsRoute(req: IncomingMessage, res: ServerResponse, ctx: OpsRouteContext): Promise<boolean> {
  const { method, route, url, h, actor } = ctx;
  if (method === 'GET' && route === 'GET /api/ops/metrics') {
    if (!requireOwner(res, ctx, 'ops.read')) return true;
    const body = formatPrometheusMetrics(h.ops.diagnostics());
    res.writeHead(200, {
      'content-type': PROMETHEUS_CONTENT_TYPE,
      'content-length': Buffer.byteLength(body),
      'cache-control': 'no-store',
    });
    res.end(body);
    return true;
  }
  if (method === 'GET' && route === 'GET /api/ops/traces') {
    if (!requireOwner(res, ctx, 'ops.read')) return true;
    const rawLimit = url.searchParams.get('limit');
    const limit = rawLimit === null ? 20 : (/^\d+$/.test(rawLimit) ? Number(rawLimit) : Number.NaN);
    const rawOffset = url.searchParams.get('offset');
    const offset = rawOffset === null ? 0 : (/^\d+$/.test(rawOffset) ? Number(rawOffset) : Number.NaN);
    const q = url.searchParams.get('q') ?? '';
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100 || !Number.isSafeInteger(offset) || offset < 0 || q.length > 200) {
      json(res, 400, { error: 'bad_trace_query', message: 'limit 需为 1–100 的整数；offset 需为非负整数；q 最多 200 字符' });
      return true;
    }
    json(res, 200, { ok: true, at: h.now(), ...h.ops.traces(limit, offset, q) });
    return true;
  }
  if (method === 'GET' && route === 'GET /api/ops/diagnostics') {
    if (!requireOwner(res, ctx, 'ops.read')) return true;
    json(res, 200, { ok: true, ...h.ops.diagnostics() });
    return true;
  }
  if (method === 'GET' && route === 'GET /api/ops/logs') {
    if (!requireOwner(res, ctx, 'ops.read')) return true;
    const kind = url.searchParams.get('kind') ?? 'audit';
    const rawLimit = url.searchParams.get('limit');
    const limit = rawLimit === null ? 100 : (/^\d+$/.test(rawLimit) ? Number(rawLimit) : Number.NaN);
    const rawOffset = url.searchParams.get('offset');
    const offset = rawOffset === null ? 0 : (/^\d+$/.test(rawOffset) ? Number(rawOffset) : Number.NaN);
    const q = url.searchParams.get('q') ?? '';
    if ((kind !== 'audit' && kind !== 'alerts') || !Number.isSafeInteger(limit) || limit < 1 || limit > 500
      || !Number.isSafeInteger(offset) || offset < 0 || q.length > 200) {
      json(res, 400, { error: 'bad_log_query', message: 'kind 只能是 audit 或 alerts；limit 需为 1–500 的整数；offset 需为非负整数；q 最多 200 字符' });
      return true;
    }
    json(res, 200, { ok: true, at: h.now(), ...h.ops.logs(kind, limit, offset, q) });
    return true;
  }
  if (method === 'GET' && route === 'GET /api/ops/backup') {
    if (!requireOwner(res, ctx, 'ops.read')) return true;
    const backup = h.ops.exportConfig({ by: actor.by, role: actor.role });
    json(res, 200, { ok: true, at: h.now(), backup });
    return true;
  }
  if (method === 'POST' && route === 'POST /api/ops/backup/restore') {
    if (!requireOwner(res, ctx, 'ops.write')) return true;
    let body: Record<string, unknown>;
    try {
      body = await readJson(req);
    } catch (error) {
      json(res, 400, { error: 'bad_request', message: error instanceof Error ? error.message : '请求体不合法' });
      return true;
    }
    try {
      const restored = h.ops.restoreConfig(body, { by: actor.by, role: actor.role });
      json(res, 200, { ok: true, at: h.now(), restored });
    } catch (error) {
      json(res, 400, { error: 'bad_backup', message: error instanceof Error ? error.message : '备份不合法' });
    }
    return true;
  }
  return false;
}

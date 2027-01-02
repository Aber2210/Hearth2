// Runtime adaptation HTTP routes (F3-07 / WU-133 / WU-157 / WU-192): a read-only projection of learned zone quality,
// open advisories and history for any authenticated role; viewing writes no audit. Owner-only POSTs clear the
// recorded history or remove one cycle (both audited) without touching learned baselines or open advisories.

import type { IncomingMessage, ServerResponse } from 'node:http';
import type { RuntimeAdvisory, RuntimeAdvisoryHistory, RuntimeZoneView } from '@hearth/planner';
import type { RuntimeMapRecord } from '@hearth/protocol';
import { RuntimeAdaptationResponseSchema } from '@hearth/protocol';
import type { ApiHandlers } from './api.ts';

export interface RuntimeSnapshot {
  views: readonly RuntimeZoneView[];
  advisories: readonly RuntimeAdvisory[];
  /** Raised/cleared advisory history, newest first (WU-150). */
  history?: readonly RuntimeAdvisoryHistory[];
  /** Optional room floor plan for the suggestion map (WU-139). */
  map?: RuntimeMapRecord;
  /** Clear recorded history only (WU-157); returns false when unavailable. */
  clearHistory?: () => boolean;
  /** Remove one history cycle by newest-first index (WU-192); null when out of range or unavailable. */
  removeHistory?: (index: number) => RuntimeAdvisoryHistory | null;
}

const MAX_BODY_BYTES = 16 * 1024;

const json = (res: ServerResponse, status: number, body: unknown): void => {
  const text = JSON.stringify(body);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(text),
    'cache-control': 'no-store',
  });
  res.end(text);
};

const readBody = (req: IncomingMessage): Promise<Record<string, unknown>> =>
  new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        reject(new Error('请求体过大'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      const text = Buffer.concat(chunks).toString('utf8');
      if (text.trim() === '') {
        resolve({});
        return;
      }
      try {
        const raw = JSON.parse(text) as unknown;
        if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) reject(new Error('请求体需要 JSON 对象'));
        else resolve(raw as Record<string, unknown>);
      } catch (error) {
        reject(new Error(error instanceof Error && error.message === '请求体需要 JSON 对象' ? error.message : '请求体不是合法 JSON'));
      }
    });
    req.on('error', reject);
  });

/** Handle `GET /api/runtime/adaptation`, history clear and single-cycle remove; false otherwise. */
export async function handleRuntimeRoute(
  req: IncomingMessage,
  res: ServerResponse,
  ctx: { h: ApiHandlers; actor?: { by: string; role: string } },
): Promise<boolean> {
  const method = req.method ?? 'GET';
  const path = new URL(req.url ?? '/', 'http://local').pathname;
  if (method === 'POST' && path === '/api/runtime/adaptation/history/remove') {
    let index: unknown;
    try {
      const body = await readBody(req);
      index = body.index;
    } catch (error) {
      json(res, 400, { error: 'bad_request', message: error instanceof Error ? error.message : '请求无法处理' });
      return true;
    }
    if (typeof index !== 'number' || !Number.isInteger(index) || index < 0) {
      json(res, 400, { error: 'bad_request', message: '需要 index（非负整数，0 为最新一条）' });
      return true;
    }
    const runtime = ctx.h.runtime?.();
    if (runtime?.removeHistory === undefined) {
      json(res, 503, { error: 'runtime_unavailable', message: '运行期自适配历史暂不可删除' });
      return true;
    }
    const removed = runtime.removeHistory(index);
    if (removed === null) {
      json(res, 404, { error: 'no_such_history', message: `没有第 ${index} 条运行期建议历史` });
      return true;
    }
    const remaining = ctx.h.runtime?.()?.history?.length ?? 0;
    const actor = ctx.actor ?? { by: 'http', role: 'unknown' };
    ctx.h.journal.audit('runtime.history_removed', {
      index, advisoryId: removed.id, zoneId: removed.zoneId, zoneName: removed.zoneName, raisedAt: removed.raisedAt,
      cleared: removed.clearedAt !== undefined, remaining, by: actor.by, role: actor.role,
    });
    json(res, 200, { ok: true, removed, remaining, at: ctx.h.now() });
    return true;
  }
  if (method === 'POST' && path === '/api/runtime/adaptation/history/clear') {
    const cleared = ctx.h.runtime?.()?.clearHistory?.() ?? false;
    if (!cleared) {
      json(res, 503, { error: 'runtime_unavailable', message: '运行期自适配历史暂不可清除' });
      return true;
    }
    ctx.h.journal.audit('runtime.history_cleared', { by: ctx.actor?.by ?? 'http', role: ctx.actor?.role ?? 'unknown' });
    json(res, 200, { ok: true, at: ctx.h.now() });
    return true;
  }
  if (method !== 'GET' || path !== '/api/runtime/adaptation') return false;
  const snapshot = ctx.h.runtime?.() ?? { views: [], advisories: [] };
  const parsed = RuntimeAdaptationResponseSchema.safeParse({
    at: ctx.h.now(), zones: snapshot.views, advisories: snapshot.advisories, history: snapshot.history ?? [],
    ...(snapshot.map === undefined ? {} : { map: snapshot.map }),
  });
  if (!parsed.success) {
    json(res, 500, { error: 'bad_runtime_adaptation', message: '运行期自适配视图格式异常' });
    return true;
  }
  json(res, 200, parsed.data);
  return true;
}

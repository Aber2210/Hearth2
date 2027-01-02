// Drill report history HTTP helpers (F14-02 / WU-190 / WU-193): single-entry owner-only delete and the
// authenticated read-only CSV export of all finished reports newest first (no audit, no browser needed).
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { ApiHandlers } from './api.ts';
import { parseDrillReportCsvQuery, selectDrillReportsForCsv, serializeDrillReportsCsv } from './drillReportCsv.ts';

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

/** Handle `POST /api/drills/reports/delete`; RBAC and the per-account write limit already ran in api.ts. */
export async function handleDrillDeleteRoute(
  req: IncomingMessage,
  res: ServerResponse,
  ctx: { h: ApiHandlers; actor: { by: string; role: string } },
): Promise<true> {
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
  const removed = ctx.h.drillReportsDelete?.(index) ?? null;
  if (removed === null) {
    json(res, 404, { error: 'no_such_report', message: `没有第 ${index} 条演练评测报告` });
    return true;
  }
  const remaining = ctx.h.drillReports?.().length ?? 0;
  ctx.h.journal.audit('drill.report_removed', {
    index, drillId: removed.drillId, endedAt: removed.endedAt, remaining, by: ctx.actor.by, role: ctx.actor.role,
  });
  json(res, 200, { ok: true, removed, remaining, at: ctx.h.now() });
  return true;
}

/** Handle `GET /api/drills/reports.csv`; any authenticated role, no audit, optional result/drill/window/q filters. */
export function handleDrillCsvRoute(req: IncomingMessage, res: ServerResponse, ctx: { h: ApiHandlers }): true {
  const parsed = parseDrillReportCsvQuery(new URL(req.url ?? '/', 'http://local').searchParams);
  if (!parsed.ok) {
    json(res, 400, { error: 'bad_report_query', message: parsed.error });
    return true;
  }
  const now = ctx.h.now();
  const reports = selectDrillReportsForCsv(ctx.h.drillReports?.() ?? [], parsed.filter, now);
  const body = serializeDrillReportsCsv(reports);
  res.writeHead(200, {
    'content-type': 'text/csv; charset=utf-8',
    'content-length': Buffer.byteLength(body),
    'cache-control': 'no-store',
    'content-disposition': 'attachment; filename="drill-report-history.csv"',
  });
  res.end(body);
  return true;
}

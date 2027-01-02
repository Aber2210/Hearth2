// Smart-home HTTP routes (F15-01 / WU-152): read devices/rules/executions, replace rules and send manual
// commands. Reads are open to any authenticated role and write no audit; writes are owner-only via RBAC
// (smarthome.write) in api.ts, and every accepted write is audited by the service.

import type { IncomingMessage, ServerResponse } from 'node:http';
import {
  SmartCommandInputSchema, SmartCommandResponseSchema, SmartHomeSnapshotSchema, SmartRulesReplaceInputSchema,
  type SmartHomeSnapshot,
} from '@hearth/protocol';
import type { ApiHandlers } from './api.ts';

const MAX_BODY_BYTES = 64 * 1024;

const json = (res: ServerResponse, status: number, body: unknown): void => {
  const text = JSON.stringify(body);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(text),
    'cache-control': 'no-store',
  });
  res.end(text);
};

const readJson = async (req: IncomingMessage): Promise<unknown> => {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    const buf = typeof chunk === 'string' ? Buffer.from(chunk) : (chunk as Buffer);
    size += buf.length;
    if (size > MAX_BODY_BYTES) throw new Error('请求体过大');
    chunks.push(buf);
  }
  if (size === 0) return {};
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown;
  } catch {
    throw new Error('请求体不是合法的 JSON');
  }
};

const fail = (res: ServerResponse, status: number, error: string, message: string): boolean => {
  json(res, status, { error, message });
  return true;
};

/** Handle `/api/smarthome*`; returns false for unrelated requests. */
export async function handleSmartHomeRoute(
  req: IncomingMessage,
  res: ServerResponse,
  ctx: { route: string; h: ApiHandlers; actor: { by: string; role: string } },
): Promise<boolean> {
  const { route, h } = ctx;
  if (route !== 'GET /api/smarthome' && !route.startsWith('POST /api/smarthome/')) return false;
  const snapshot = (): SmartHomeSnapshot =>
    h.smartHome?.snapshot() ?? { at: h.now(), driver: 'virtual', devices: [], rules: [], executions: [] };
  if (route === 'GET /api/smarthome') {
    const parsed = SmartHomeSnapshotSchema.safeParse(snapshot());
    if (!parsed.success) return fail(res, 500, 'bad_smart_home', '智能家居状态格式异常');
    json(res, 200, parsed.data);
    return true;
  }
  if (h.smartHome === undefined) return fail(res, 503, 'smart_home_unavailable', '智能家居联动未启用');
  if (route === 'POST /api/smarthome/rules') {
    try {
      const input = SmartRulesReplaceInputSchema.safeParse(await readJson(req));
      if (!input.success) {
        return fail(res, 400, 'bad_smart_home_rules', `规则不合法：${input.error.issues[0]?.message ?? '格式错误'}`);
      }
      h.smartHome.setRules(input.data, ctx.actor);
      const parsed = SmartHomeSnapshotSchema.safeParse(snapshot());
      if (!parsed.success) return fail(res, 500, 'bad_smart_home', '智能家居状态格式异常');
      json(res, 200, parsed.data);
    } catch (error) {
      return fail(res, 400, 'bad_smart_home_rules', error instanceof Error ? error.message : '规则不合法');
    }
    return true;
  }
  if (route === 'POST /api/smarthome/command') {
    try {
      const input = SmartCommandInputSchema.safeParse(await readJson(req));
      if (!input.success) {
        return fail(res, 400, 'bad_smart_home_command', `设备指令不合法：${input.error.issues[0]?.message ?? '格式错误'}`);
      }
      const device = h.smartHome.command(input.data.deviceId, input.data.command, ctx.actor);
      const parsed = SmartCommandResponseSchema.safeParse({ at: h.now(), ok: true, device });
      if (!parsed.success) return fail(res, 500, 'bad_smart_home', '智能家居设备状态格式异常');
      json(res, 200, parsed.data);
    } catch (error) {
      return fail(res, 400, 'bad_smart_home_command', error instanceof Error ? error.message : '设备指令不合法');
    }
    return true;
  }
  if (route === 'POST /api/smarthome/reset') {
    const parsed = SmartHomeSnapshotSchema.safeParse(h.smartHome.reset(ctx.actor));
    if (!parsed.success) return fail(res, 500, 'bad_smart_home', '智能家居状态格式异常');
    json(res, 200, parsed.data);
    return true;
  }
  return false;
}

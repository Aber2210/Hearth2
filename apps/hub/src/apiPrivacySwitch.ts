// Privacy switch HTTP route (F12-06 / WU-279): the product entry of the physical privacy switch HAL. A local
// adapter (GPIO, evdev, a button daemon) latches or releases the switch here, and the hub applies it through the
// privacy pause exactly like a pressed button. Loopback only, never through the relay tunnel or a proxy; the
// write is owner-only via RBAC (`privacy.switch`) in api.ts. Every change is audited by the privacy module.

import type { IncomingMessage, ServerResponse } from 'node:http';
import { sourceKeyOf } from './apiRateLimit.ts';
import { readBody } from './apiBody.ts';
import type { ApiHandlers } from './api.ts';
import { isLatchingSwitch } from './privacySwitch.ts';

const LOOPBACK = new Set(['127.0.0.1', '::1']);
/** Headers a reverse proxy adds: a request carrying one of them did not come straight from the local adapter. */
const PROXY_HEADERS = ['forwarded', 'x-forwarded-for', 'x-real-ip'] as const;

const json = (res: ServerResponse, status: number, body: unknown): void => {
  const text = JSON.stringify(body);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(text),
    'cache-control': 'no-store',
  });
  res.end(text);
};

export async function handlePrivacySwitchRoute(
  req: IncomingMessage,
  res: ServerResponse,
  ctx: { route: string; h: ApiHandlers },
): Promise<boolean> {
  if (ctx.route !== 'POST /api/privacy/switch') return false;
  // The relay tunnel dials the API with a `relay:<channel>:<viewer>` source key, so it never passes this check.
  const local = LOOPBACK.has(sourceKeyOf(req)) && PROXY_HEADERS.every((name) => req.headers[name] === undefined);
  const sw = local ? ctx.h.privacySwitch : undefined;
  if (!local || sw === undefined || !isLatchingSwitch(sw)) {
    const status = !local ? 403 : 404;
    json(res, status, !local
      ? { error: 'loopback_only', message: '物理隐私开关只能由网关本机的适配器拨动' }
      : { error: 'no_privacy_switch', message: '网关没有可拨动的物理隐私开关（启动时加 --privacy-switch）' });
    return true;
  }
  const body = await readBody(req);
  if (typeof body.engaged !== 'boolean') {
    json(res, 400, { error: 'bad_request', message: '需要 engaged（true 表示拨到暂停位置，false 表示解除）' });
    return true;
  }
  if (body.engaged) sw.engage();
  else sw.release();
  json(res, 200, { ok: true, engaged: sw.engaged, mode: ctx.h.mode() });
  return true;
}

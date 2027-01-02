// The local HTTP API (F8-04, F12-02): the same commands the stream takes, for clients that only want to ask.
import type { IncomingMessage, ServerResponse } from 'node:http';
import { z } from 'zod';
import { DRILLS, Mode, retentionCutoffIso, type Plan, type Scene } from '@hearth/spec';
import {
  AccountCreateInputSchema, AccountTotpInputSchema, AccountUpdateInputSchema, AnomalyEventSchema,
  type AlertRecord, type AnomalyEvent, type DrillReport,
} from '@hearth/protocol';
import type { AlertLog } from './alerts.ts';
import { allowed, type AuthService } from './auth.ts';
import { handleOpsRoute } from './apiOps.ts';
import { handleRuntimeRoute, type RuntimeSnapshot } from './apiRuntime.ts'; import { handleOpenApiRoute } from './apiDocs.ts'; import { handleDrillCsvRoute, handleDrillDeleteRoute } from './apiDrills.ts';
import { handleSmartHomeRoute } from './apiSmartHome.ts'; import type { SmartHomeService } from './smartHome.ts';
import { handlePrivacySwitchRoute } from './apiPrivacySwitch.ts';
import type { OpsService } from './ops.ts';
import type { GatedConsentStore } from './consent.ts';
import type { Journal } from './journal.ts';
import type { NotifyService } from './notify.ts';
import type { ReplayLog } from './replay.ts';
import type { RetentionStore, PurgeSummary } from './retention.ts';
import { enforceRateLimit, sourceKeyOf, type ApiRateLimits } from './apiRateLimit.ts';
import { isClientFault, readBody } from './apiBody.ts';
import type { ModeSetResult } from './privacyPause.ts'; import type { PrivacySwitch } from './privacySwitch.ts';
export interface ApiHandlers {
  startedAt: number;
  scene: Scene;
  plan: Plan;
  alerts: AlertLog;
  consents: GatedConsentStore;
  retention: RetentionStore;
  auth: AuthService;
  journal: Journal;
  replay: ReplayLog;
  notify: NotifyService;
  /** API request limiters: source IP (WU-072), login route and per-account (WU-097); omitted fields disabled. */
  limits?: ApiRateLimits;
  /** Current ISO time. */
  now(): string;
  revokeAccount(id: string, by: string): boolean;
  /** Close live viewer sockets for an account whose credentials changed. */
  disconnectAccount(id: string): void;
  drill(): { id: string; seed: number; elapsedS: number } | null;
  drillReport?: () => DrillReport | null; drillReports?: () => DrillReport[]; drillReportsClear?: () => number; drillReportsDelete?: (index: number) => DrillReport | null;
  mode(): string;
  /** Apply a mode change; privacy pause may refuse resuming while the physical switch is engaged. */
  setMode(mode: Mode, actor: { by: string; role: string }): ModeSetResult;
  startDrill(id: string, seed: number | undefined): boolean;
  stopDrill(): void;
  acknowledge(id: string, by: string, note: string | undefined): AlertRecord | undefined;
  purgeExpired(): PurgeSummary;
  escalateNotifications(): Promise<number>;
  observeAlerts(events: readonly AnomalyEvent[]): AlertRecord[];
  runtime?: () => RuntimeSnapshot; smartHome?: SmartHomeService; privacySwitch?: PrivacySwitch;
  ops: OpsService;
}
const ACK_ROUTE = /^\/api\/alerts\/([^/]+)\/ack$/;
const CONSENT_REVOKE_ROUTE = /^\/api\/consents\/([^/]+)\/revoke$/;
const ACCOUNT_REVOKE_ROUTE = /^\/api\/accounts\/([^/]+)\/revoke$/;
const ACCOUNT_UPDATE_ROUTE = /^\/api\/accounts\/([^/]+)\/update$/;
const ACCOUNT_TOKEN_ROUTE = /^\/api\/accounts\/([^/]+)\/token$/;
const ACCOUNT_TOTP_ROUTE = /^\/api\/accounts\/([^/]+)\/totp$/;
const DEAD_REPLAY_ROUTE = /^\/api\/notifications\/dead-letters\/([^/]+)\/replay$/;
const DEAD_REMOVE_ROUTE = /^\/api\/notifications\/dead-letters\/([^/]+)\/remove$/;
const accountErrorStatus = (error: string): number => (error === 'exists' ? 409 : error === 'not_found' ? 404 : error === 'persist_failed' ? 500 : 400);
const failAccount = (res: ServerResponse, result: { ok: false; error: string; message: string }): true => {
  json(res, accountErrorStatus(result.error), { error: result.error, message: result.message });
  return true;
};

const json = (res: ServerResponse, status: number, body: unknown): void => {
  const text = JSON.stringify(body);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(text),
    'cache-control': 'no-store',
  });
  res.end(text);
};

/** Token from the Authorization header or `?token=` (kept for older clients). */
function requestToken(req: IncomingMessage, url: URL): string | undefined {
  const header = req.headers.authorization;
  const bearer = header?.startsWith('Bearer ') ? header.slice(7) : undefined;
  return bearer ?? url.searchParams.get('token') ?? undefined;
}

/** TOTP code from `x-totp-code` or `?code=` for accounts with a second factor. */
function requestCode(req: IncomingMessage, url: URL): string | undefined {
  const header = req.headers['x-totp-code'];
  const value = Array.isArray(header) ? header[0] : header;
  return value ?? url.searchParams.get('code') ?? undefined;
}

/** Operator label a legacy (shared-token) client may declare; ignored once an account is authenticated. */
const OperatorInputSchema = z.object({ by: z.string().trim().max(64).optional() }).passthrough();
const AckInputSchema = OperatorInputSchema.extend({ note: z.string().max(200).optional() });

/** Handles `/api/*`; answers and returns true, or returns false for anything else. */
export async function handleApi(
  req: IncomingMessage,
  res: ServerResponse,
  h: ApiHandlers,
): Promise<boolean> {
  const url = new URL(req.url ?? '/', 'http://local');
  if (!url.pathname.startsWith('/api/')) return false;
  const method = req.method ?? 'GET';
  const sourceKey = sourceKeyOf(req);
  if (enforceRateLimit(h.limits?.source, sourceKey, res, 'source', '请求过于频繁，请稍后重试')) return true;
  if (method === 'POST' && url.pathname === '/api/session'
    && enforceRateLimit(h.limits?.login, sourceKey, res, 'login', '登录尝试过于频繁，请稍后重试')) return true;
  if (method === 'POST' && url.pathname === '/api/session') {
    let body: Record<string, unknown> = {};
    try {
      body = await readBody(req);
    } catch (error) {
      json(res, 400, { error: 'bad_request', message: error instanceof Error ? error.message : '请求体不合法' });
      return true;
    }
    const rawToken = typeof body.token === 'string' ? body.token : url.searchParams.get('token') ?? undefined;
    const code = typeof body.code === 'string' ? body.code : requestCode(req, url);
    const started = h.auth.startSession(rawToken, code, h.now());
    if (!started.ok) {
      h.journal.audit('api.refused', { reason: started.reason, method, path: url.pathname });
      json(res, started.reason === 'locked' ? 429 : 401, { error: started.reason, message: started.message });
      return true;
    }
    if (started.session !== undefined) {
      h.journal.audit('auth.session_opened', {
        accountId: started.accountId ?? null, role: started.role, expiresAt: started.sessionExpiresAt ?? null,
      });
    }
    json(res, 200, {
      ok: true, session: started.session ?? null, role: started.role, accountId: started.accountId ?? null,
      expiresAt: started.sessionExpiresAt ?? null, at: h.now(),
    });
    return true;
  }
  const identified = h.auth.authenticate(requestToken(req, url), requestCode(req, url), h.now());
  if (!identified.ok) {
    h.journal.audit('api.refused', { reason: identified.reason, method, path: url.pathname });
    json(res, identified.reason === 'locked' ? 429 : 401, { error: identified.reason, message: identified.message });
    return true;
  }
  const role = identified.role;
  const accountId = identified.accountId ?? null;
  if (accountId !== null
    && enforceRateLimit(h.limits?.account, accountId, res, 'account', '该账号请求过于频繁，请稍后重试')) return true;
  const deny = (action: string): boolean => {
    if (allowed(role, action)) return false;
    h.journal.audit('authz.denied', { transport: 'http', role, accountId, action, method, path: url.pathname });
    json(res, 403, { error: 'forbidden', message: `权限不足：${role} 不能执行 ${action}` });
    return true;
  };
  const route = `${method} ${url.pathname}`;
  const ack = method === 'POST' ? ACK_ROUTE.exec(url.pathname) : null;
  const revoke = method === 'POST' ? CONSENT_REVOKE_ROUTE.exec(url.pathname) : null;
  const accountRevoke = method === 'POST' ? ACCOUNT_REVOKE_ROUTE.exec(url.pathname) : null;
  const accountUpdate = method === 'POST' ? ACCOUNT_UPDATE_ROUTE.exec(url.pathname) : null;
  const accountToken = method === 'POST' ? ACCOUNT_TOKEN_ROUTE.exec(url.pathname) : null;
  const accountTotp = method === 'POST' ? ACCOUNT_TOTP_ROUTE.exec(url.pathname) : null;
  const deadReplay = method === 'POST' ? DEAD_REPLAY_ROUTE.exec(url.pathname) : null;
  const deadRemove = method === 'POST' ? DEAD_REMOVE_ROUTE.exec(url.pathname) : null;
  const writeAction =
    route === 'POST /api/mode' ? 'mode.set' : route === 'POST /api/privacy/switch' ? 'privacy.switch'
      : route === 'POST /api/drill' ? 'drill.start' : route === 'POST /api/drill/stop' ? 'drill.stop'
        : ack ? 'alert.ack' : route === 'POST /api/alerts/ingest' ? 'alerts.ingest'
          : route === 'POST /api/consents' || revoke ? 'consents.write'
            : route === 'POST /api/retention' || route === 'POST /api/retention/purge' ? 'retention.write'
              : route === 'POST /api/notifications/policy' || route === 'POST /api/notifications/check' || deadReplay || deadRemove
                || route === 'POST /api/notifications/webhook-key/rotate' ? 'notifications.write'
                : route === 'POST /api/accounts' || accountUpdate || accountToken || accountTotp ? 'accounts.write'
                  : accountRevoke ? 'accounts.revoke' : route === 'POST /api/runtime/adaptation/history/clear' || route === 'POST /api/runtime/adaptation/history/remove' ? 'runtime.write' : route === 'POST /api/drills/reports/clear' || route === 'POST /api/drills/reports/delete' ? 'drill.write' : route.startsWith('POST /api/smarthome/') ? 'smarthome.write'
                    : route.startsWith('POST /api/ops/') ? 'ops.write'
                      : undefined;
  if (writeAction !== undefined && deny(writeAction)) return true;
  if (writeAction !== undefined && accountId !== null
    && enforceRateLimit(h.limits?.write, accountId, res, 'write', '该账号写入操作过于频繁，请稍后重试')) return true;
  try {
    if (route.includes(' /api/ops/') && await handleOpsRoute(req, res, { method, route, url, h, actor: { by: accountId ?? role, role, accountId } })) return true;
    if (route === 'GET /api/runtime/adaptation' || route === 'POST /api/runtime/adaptation/history/clear' || route === 'POST /api/runtime/adaptation/history/remove') return handleRuntimeRoute(req, res, { h, actor: { by: accountId ?? role, role } }); if (route === 'GET /api/openapi.json' || route === 'GET /api/docs') return handleOpenApiRoute(res, { route });
    if (route === 'POST /api/drills/reports/clear') { const cleared = h.drillReportsClear?.() ?? 0; h.journal.audit('drill.reports_cleared', { cleared, by: accountId ?? role, role }); json(res, 200, { ok: true, cleared, at: h.now() }); return true; }
    if (route === 'POST /api/drills/reports/delete') return handleDrillDeleteRoute(req, res, { h, actor: { by: accountId ?? role, role } }); if (route === 'GET /api/drills/reports.csv') return handleDrillCsvRoute(req, res, { h });
    if ((route === 'GET /api/smarthome' || route.startsWith('POST /api/smarthome/')) && await handleSmartHomeRoute(req, res, { route, h, actor: { by: accountId ?? role, role } })) return true;
    if (route === 'POST /api/privacy/switch') return handlePrivacySwitchRoute(req, res, { route, h });
    if (route === 'GET /api/health') {
      json(res, 200, {
        ok: true,
        startedAt: new Date(h.startedAt).toISOString(),
        uptimeS: Math.round((Date.now() - h.startedAt) / 1000),
        mode: h.mode(),
        drill: h.drill(),
      });
    } else if (route === 'GET /api/scene') {
      json(res, 200, h.scene);
    } else if (route === 'GET /api/plan') {
      json(res, 200, h.plan);
    } else if (route === 'GET /api/drills/report' || route === 'GET /api/drills/reports') {
      json(res, 200, route === 'GET /api/drills/reports' ? { at: h.now(), reports: h.drillReports?.() ?? [] } : { at: h.now(), report: h.drillReport?.() ?? null });
    } else if (route === 'GET /api/drills') {
      json(res, 200, DRILLS.map((d) => ({ id: d.scenario.id, name: d.scenario.name, description: d.scenario.description, mode: d.scenario.mode, durationS: d.scenario.durationS, expectAlert: d.expectAlert })));
    } else if (route === 'GET /api/alerts') {
      json(res, 200, h.alerts.list());
    } else if (route === 'POST /api/alerts/ingest') {
      const body = await readBody(req);
      const raw = body.events;
      if (!Array.isArray(raw) || raw.length === 0 || raw.length > 50) {
        json(res, 400, { error: 'bad_anomalies', message: 'events 需要 1–50 条异常事件' });
        return true;
      }
      const events: AnomalyEvent[] = [];
      for (let index = 0; index < raw.length; index++) {
        const parsed = AnomalyEventSchema.safeParse(raw[index]);
        if (!parsed.success) {
          json(res, 400, { error: 'bad_anomalies', message: `events[${index}] 不合法：${parsed.error.issues[0]?.message ?? '格式错误'}` });
          return true;
        }
        events.push(parsed.data);
      }
      const changed = h.observeAlerts(events);
      h.journal.audit('alerts.ingested', {
        by: accountId ?? role, role, count: events.length, ids: changed.map((record) => record.id),
      });
      json(res, 200, { ok: true, changed: changed.length, alerts: changed });
    } else if (route === 'GET /api/replay/verify') {
      const archives = url.searchParams.get('archives'); if (archives !== null && archives !== '1' && archives !== '0') json(res, 400, { error: 'bad_replay_query', message: 'archives 只能是 1 或 0' }); else json(res, 200, { at: h.now(), ...h.replay.verify(), ...(archives === '1' ? { archives: h.replay.auditArchives() } : {}) });
    } else if (route === 'GET /api/replay/runs') {
      json(res, 200, { at: h.now(), runs: h.replay.runs() });
    } else if (route === 'GET /api/replay') {
      const runId = url.searchParams.get('run');
      if (runId === null || runId === '') {
        json(res, 400, { error: 'bad_replay', message: '需要 run 参数' });
        return true;
      }
      const rawT = url.searchParams.get('t');
      let requestedT: number | undefined;
      if (rawT !== null) {
        const parsed = Number(rawT);
        if (rawT.trim() === '' || !Number.isFinite(parsed) || parsed < 0) {
          json(res, 400, { error: 'bad_replay', message: 't 必须是非负数字' });
          return true;
        }
        requestedT = parsed;
      }
      const summary = h.replay.runs().find((run) => run.runId === runId);
      if (!summary) {
        json(res, 404, { error: 'unknown_run', message: `没有回放记录 ${runId}` });
        return true;
      }
      const queryT = requestedT ?? summary.durationS;
      const frame = h.replay.at(runId, queryT);
      if (!frame) {
        json(res, 404, { error: 'empty_run', message: `回放记录 ${runId} 没有帧` });
        return true;
      }
      h.journal.audit('replay.viewed', {
        transport: 'http', role, accountId, runId, requestedT: queryT, t: frame.t,
      });
      json(res, 200, { at: h.now(), requestedT: queryT, actualT: frame.t, frame });
    } else if (route === 'GET /api/accounts') {
      if (deny('accounts.read')) return true;
      json(res, 200, { accounts: h.auth.accounts(), at: h.now() });
    } else if (route === 'POST /api/accounts') {
      const body = await readBody(req);
      const parsed = AccountCreateInputSchema.safeParse(body);
      if (!parsed.success) {
        json(res, 400, { error: 'bad_account', message: parsed.error.issues[0]?.message ?? '账号参数不合法' });
        return true;
      }
      const result = h.auth.createAccount(parsed.data, accountId ?? 'http');
      if (!result.ok) return failAccount(res, result);
      json(res, 200, {
        ok: true, account: result.account, token: result.token,
        ...(result.totpSecret === undefined ? {} : { totpSecret: result.totpSecret }), at: h.now(),
      });
    } else if (accountUpdate) {
      const body = await readBody(req);
      const id = decodeURIComponent(accountUpdate[1] ?? '');
      const parsed = AccountUpdateInputSchema.safeParse(body);
      if (!parsed.success) {
        json(res, 400, { error: 'bad_account', message: parsed.error.issues[0]?.message ?? '账号参数不合法' });
        return true;
      }
      const patch = {
        ...(parsed.data.name === undefined ? {} : { name: parsed.data.name }),
        ...(parsed.data.role === undefined ? {} : { role: parsed.data.role }),
      };
      const result = h.auth.updateAccount(id, patch, accountId ?? 'http');
      if (!result.ok) return failAccount(res, result);
      // The new role applies from the next hello; sockets that greeted under the old one are closed.
      if (parsed.data.role !== undefined) h.disconnectAccount(id);
      json(res, 200, { ok: true, account: result.account, at: h.now() });
    } else if (accountToken) {
      const id = decodeURIComponent(accountToken[1] ?? '');
      const result = h.auth.rotateAccountToken(id, accountId ?? 'http');
      if (!result.ok) return failAccount(res, result);
      h.disconnectAccount(id);
      json(res, 200, { ok: true, account: result.account, token: result.token, at: h.now() });
    } else if (accountTotp) {
      const body = await readBody(req);
      const id = decodeURIComponent(accountTotp[1] ?? '');
      const parsed = AccountTotpInputSchema.safeParse(body);
      if (!parsed.success) {
        json(res, 400, { error: 'bad_account', message: parsed.error.issues[0]?.message ?? '动态验证码操作不合法' });
        return true;
      }
      const result = h.auth.setAccountTotp(id, parsed.data.action, accountId ?? 'http');
      if (!result.ok) return failAccount(res, result);
      h.disconnectAccount(id);
      json(res, 200, {
        ok: true, account: result.account,
        ...(result.totpSecret === undefined ? {} : { totpSecret: result.totpSecret }), at: h.now(),
      });
    } else if (accountRevoke) {
      const id = decodeURIComponent(accountRevoke[1] ?? '');
      const target = h.auth.accounts().find((account) => account.id === id);
      if (target === undefined) {
        json(res, 404, { error: 'no_such_account', message: `没有账号 ${id}` });
      } else if (target.role === 'owner' && !target.revoked
        && h.auth.accounts().filter((account) => account.role === 'owner' && !account.revoked).length <= 1) {
        json(res, 400, { error: 'last_owner', message: '不能吊销最后一个有效所有者' });
      } else if (!h.revokeAccount(id, accountId ?? 'http')) {
        // The account exists, so a refusal here means the revocation stood but its audit line did not.
        json(res, 500, { error: 'audit_unavailable', message: `账号 ${id} 的令牌已吊销，但审计日志未能写入` });
      } else {
        json(res, 200, { ok: true, account: h.auth.accounts().find((account) => account.id === id), at: h.now() });
      }
    } else if (route === 'GET /api/consents') {
      const consentStatus = h.consents.status(h.plan);
      json(res, 200, {
        at: h.now(), records: h.consents.list(), required: consentStatus.required, missing: consentStatus.missing,
        // True when consent that was given has been taken back: monitoring is paused until it is complete again.
        gated: h.consents.gateClosed,
      });
    } else if (route === 'POST /api/consents') {
      const body = await readBody(req);
      const techIds = body.techIds;
      if (!Array.isArray(techIds) || !techIds.every((id) => typeof id === 'string') || typeof body.grantedBy !== 'string') {
        json(res, 400, { error: 'bad_consent', message: '需要 techIds（字符串数组）与 grantedBy' });
      } else {
        const record = h.consents.grant({
          techIds,
          grantedBy: body.grantedBy,
          ...(typeof body.expiresAt === 'string' ? { expiresAt: body.expiresAt } : {}),
          ...(typeof body.note === 'string' ? { note: body.note } : {}),
        });
        json(res, 200, { ok: true, consent: record, at: h.now() });
      }
    } else if (revoke) {
      const parsed = OperatorInputSchema.safeParse(await readBody(req));
      if (!parsed.success) {
        json(res, 400, { error: 'bad_request', message: '经办人不合法' });
        return true;
      }
      const id = decodeURIComponent(revoke[1] ?? '');
      const record = h.consents.revoke(id, accountId ?? parsed.data.by ?? 'http');
      if (record) json(res, 200, { ok: true, consent: record, at: h.now() });
      else json(res, 404, { error: 'no_such_consent', message: `没有同意记录 ${id}` });
    } else if (route === 'GET /api/retention') {
      const at = h.now();
      const policy = h.retention.policy();
      json(res, 200, {
        policy, at,
        cutoffs: {
          eventsBefore: retentionCutoffIso(at, policy.eventDays),
          auditBefore: retentionCutoffIso(at, policy.auditDays),
          photosBefore: new Date(Date.parse(at) - policy.tempPhotoMinutes * 60_000).toISOString(),
        },
        anchors: h.journal.anchors(),
      });
    } else if (route === 'POST /api/retention/purge') {
      const summary = h.purgeExpired();
      json(res, 200, { ok: true, ...summary });
    } else if (route === 'POST /api/retention') {
      const body = await readBody(req);
      const patch: Record<string, number> = {};
      for (const key of ['eventDays', 'auditDays', 'tempPhotoMinutes'] as const) {
        const value = body[key];
        if (value === undefined) continue;
        if (typeof value !== 'number') {
          json(res, 400, { error: 'bad_retention', message: `${key} 必须是整数` });
          return true;
        }
        patch[key] = value;
      }
      try {
        const policy = h.retention.update(patch);
        json(res, 200, { ok: true, policy, at: h.now() });
      } catch (error) {
        json(res, 400, { error: 'bad_retention', message: error instanceof Error ? error.message : '留存策略不合法' });
      }
    } else if (route === 'GET /api/notifications') {
      json(res, 200, { at: h.now(), policy: h.notify.policy(), deliveries: h.notify.deliveries(undefined, role === 'owner'), availableChannels: h.notify.availableChannels() });
    } else if (route === 'GET /api/notifications/webhook-key') {
      json(res, 200, { at: h.now(), ...h.notify.webhookKeyInfo() });
    } else if (route === 'GET /api/notifications/webhook-key/history') {
      json(res, 200, { at: h.now(), history: h.notify.webhookKeyHistory(20) });
    } else if (route === 'POST /api/notifications/webhook-key/rotate') {
      const body = await readBody(req);
      if (typeof body.secret !== 'string' || body.secret.trim() === ''
        || (body.keyId !== undefined && typeof body.keyId !== 'string')) {
        json(res, 400, { error: 'bad_webhook_key', message: '需要非空 secret 字符串与可选 keyId 字符串' });
      } else {
        try {
          const info = h.notify.setWebhookSecret(body.secret, body.keyId as string | undefined);
          json(res, 200, { ok: true, at: h.now(), ...info });
        } catch (error) {
          json(res, 400, { error: 'bad_webhook_key', message: error instanceof Error ? error.message : 'Webhook 密钥不合法' });
        }
      }
    } else if (route === 'GET /api/notifications/policy/history') {
      json(res, 200, { at: h.now(), history: h.notify.policyHistory(20) });
    } else if (route === 'GET /api/notifications/dead-letters') {
      const rawLimit = url.searchParams.get('limit');
      const rawOffset = url.searchParams.get('offset');
      const limit = rawLimit === null ? 100 : (/^\d+$/.test(rawLimit) ? Number(rawLimit) : Number.NaN);
      const offset = rawOffset === null ? 0 : (/^\d+$/.test(rawOffset) ? Number(rawOffset) : Number.NaN);
      if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100 || !Number.isSafeInteger(offset) || offset < 0) {
        json(res, 400, { error: 'bad_dead_letter_query', message: 'limit 需为 1–100 的整数，offset 需为非负整数' });
      } else {
        const all = h.notify.deadLetters(role === 'owner');
        json(res, 200, { at: h.now(), total: all.length, offset, limit, deadLetters: all.slice(offset, offset + limit) });
      }
    } else if (deadRemove) {
      const id = decodeURIComponent(deadRemove[1] ?? '');
      if (!h.notify.removeDeadLetter(id)) json(res, 404, { error: 'unknown_dead_letter', message: `没有死信 ${id}` });
      else json(res, 200, { ok: true, at: h.now() });
    } else if (deadReplay) {
      const id = decodeURIComponent(deadReplay[1] ?? '');
      if (h.drill() !== null) {
        json(res, 409, { error: 'drill_active', message: '演练中不重放死信，请先结束演练' });
        return true;
      }
      const delivered = await h.notify.replayDeadLetter(id, { drill: false });
      if (delivered === undefined) json(res, 404, { error: 'unknown_dead_letter', message: `没有死信 ${id}` });
      else json(res, 200, { ok: true, at: h.now(), delivered });
    } else if (route === 'POST /api/notifications/policy') {
      const body = await readBody(req);
      try {
        const policy = h.notify.updatePolicy(body);
        json(res, 200, { ok: true, policy, at: h.now() });
      } catch (error) {
        json(res, 400, { error: 'bad_notify_policy', message: error instanceof Error ? error.message : '通知策略不合法' });
      }
    } else if (route === 'POST /api/notifications/check') {
      const fired = await h.escalateNotifications();
      json(res, 200, { ok: true, fired, at: h.now() });
    } else if (route === 'GET /api/audit/verify') {
      const audit = h.journal.verify('audit');
      const alerts = h.journal.verify('alerts');
      json(res, 200, { ok: audit && alerts, audit, alerts });
    } else if (route === 'POST /api/mode') {
      const parsed = Mode.safeParse((await readBody(req)).mode);
      if (!parsed.success) {
        json(res, 400, { error: 'bad_mode', message: '模式只能是 care、night、away 或 privacy' });
      } else {
        const result = h.setMode(parsed.data, { by: accountId ?? role, role });
        if (!result.ok) json(res, result.code === 'bad_mode' ? 400 : 409, { error: result.code ?? 'bad_mode', message: result.message ?? '无法切换模式' });
        else json(res, 200, { ok: true, mode: parsed.data });
      }
    } else if (route === 'POST /api/drill') {
      const body = await readBody(req);
      const drillId = body.drillId;
      const seed = body.seed;
      if (h.mode() === 'privacy') {
        json(res, 409, { error: 'privacy_paused', message: '隐私暂停中，无法启动演练' });
      } else if (typeof drillId !== 'string' || (seed !== undefined && (typeof seed !== 'number' || !Number.isInteger(seed) || seed < 1))) {
        json(res, 400, { error: 'bad_request', message: '需要 drillId，seed 为正整数' });
      } else if (!h.startDrill(drillId, typeof seed === 'number' ? seed : undefined)) {
        json(res, 404, { error: 'unknown_drill', message: `没有演练 ${drillId}` });
      } else {
        json(res, 200, { ok: true, drill: h.drill() });
      }
    } else if (route === 'POST /api/drill/stop') {
      h.stopDrill();
      json(res, 200, { ok: true, drill: null });
    } else if (ack) {
      const parsed = AckInputSchema.safeParse(await readBody(req));
      if (!parsed.success) {
        json(res, 400, { error: 'bad_request', message: '处置备注不合法' });
        return true;
      }
      const id = decodeURIComponent(ack[1] ?? '');
      const record = h.acknowledge(id, accountId ?? parsed.data.by ?? 'http', parsed.data.note);
      if (record) json(res, 200, { ok: true, alert: record });
      else json(res, 404, { error: 'no_such_alert', message: `没有进行中的告警 ${id}` });
    } else {
      json(res, 404, { error: 'not_found', message: `没有接口 ${route}` });
    }
  } catch (error) {
    if (isClientFault(error)) {
      json(res, 400, { error: 'bad_request', message: error instanceof Error ? error.message : '请求无法处理' });
    } else {
      // Anything else is ours: the detail goes to the audit trail, not to the answer.
      h.journal.audit('api.error', { method, path: url.pathname, message: error instanceof Error ? error.message : String(error) });
      json(res, 500, { error: 'internal_error', message: '请求无法处理' });
    }
  }
  return true;
}

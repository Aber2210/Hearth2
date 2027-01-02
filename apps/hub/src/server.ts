// The hub, wired together (F4-01, F8-01, F9-01): simulated home, fusion, alerts, journal, API and state stream.
import { randomBytes } from 'node:crypto';
import { createServer as createSecureServer } from 'node:https';
import { createServer as createHttpServer, type IncomingMessage, type Server as HttpServer, type ServerResponse } from 'node:http';
import { join } from 'node:path';
import { WebSocketServer } from 'ws';
import {
  generateE2eKeyPair, PROTOCOL_VERSION, toWireTrack,
  type AlertRecord, type AnomalyEvent, type ClientMessage, type HubMessage, type Snapshot,
} from '@hearth/protocol';
import { DRILLS } from '@hearth/spec';
import { refuseBadTarget, requestPath } from './httpPath.ts';
import { localHostOf, listenHost } from './listenHost.ts';
import { handleApi, type ApiHandlers } from './api.ts';
import type { HubOptions } from './hubOptions.ts';
import { callApi } from './apiTunnel.ts';
import { createHubAlertContext, type AlertLog } from './alerts.ts';
import { allowed, createAuth, type AuthService } from './auth.ts';
import { createConsentStore, withConsentGate, type ConsentStore } from './consent.ts';
import { createPrivacyPause, type PrivacyPauseController } from './privacyPause.ts';
import { createDriver, type Driver } from './driver.ts';
import { createDrillReportTracker } from './drillReports.ts'; import { drillReportHistoryFile } from './drillReportStore.ts';
import { createRuntimePersister } from './runtimePersist.ts';
import { createJournal, type Journal } from './journal.ts';
import { createNotifyService, type NotifyService } from './notify.ts';
import { createSmartHomeService } from './smartHome.ts'; import { smartHomeStateFile } from './smartHomeState.ts';
import { createOps } from './ops.ts';
import { resolveTraceId, TRACE_ID_HEADER } from './opsTrace.ts';
import { normalizeAutoReplayIntervalMs, runDeadLetterAutoReplayRound } from './notifyAutoReplay.ts';
import { createRelayTunnel, type RelayTunnel } from './relay-tunnel.ts';
import { createReplay, type ReplayLog } from './replay.ts';
import { replayOptionsFromHub } from './replayConfig.ts';
import { createWatchdog, type Watchdog } from './watchdog.ts';
import { createApiRateLimits, type ApiRateLimits } from './apiRateLimit.ts';
import { createRetentionStore, purgeExpired, type PurgeSummary, type RetentionStore } from './retention.ts';
import { createStatic } from './static.ts';
import { createViewers, type Viewer, type Viewers } from './viewers.ts';
export type { HubOptions } from './hubOptions.ts';

export interface RelayInfo {
  readonly url: string;
  readonly channel: string;
  /** The hub's X25519 public key (base64url) the remote viewer must pin. */
  readonly publicKey: string;
}

export interface Hub {
  readonly port: number;
  readonly url: string;
  readonly wsUrl: string;
  readonly host: string;
  readonly token: string | undefined;
  readonly driver: Driver;
  readonly alerts: AlertLog;
  readonly journal: Journal;
  readonly consents: ConsentStore;
  readonly retention: RetentionStore;
  readonly auth: AuthService;
  readonly replay: ReplayLog;
  /** Set when an outbound relay tunnel was configured (F12-02). */
  readonly relay: RelayInfo | undefined;
  /** Alert notification policy, delivery audit and escalation (F7-02/03/05/08). */
  readonly notify: NotifyService;
  /** Advance the home `steps` tenths of a second and tell the viewers what changed. */
  tick(steps?: number): void;
  startDrill(id: string, seed?: number): boolean;
  stopDrill(): void;
  /** Viewers that have said hello. */
  viewers(): number;
  /** Enforce the retention policy now (F12-07); `atIso` overrides the hub clock for tests. */
  purgeExpired(atIso?: string): PurgeSummary;
  /** Feed real/observed anomaly events into the alert ledger, stream and notifications (not a drill). */
  observeAlerts(events: readonly AnomalyEvent[]): AlertRecord[];
  close(): Promise<void>;
}

export async function createHub(options: HubOptions): Promise<Hub> {
  const driver = createDriver(options.scene, options.plan, {
    loop: true,
    ...(options.runtimeThresholds === undefined ? {} : { runtimeThresholds: options.runtimeThresholds }),
  });
  const runtimePersister = options.persistRuntimeAdaptation === true ? createRuntimePersister(driver, options.dataDir) : undefined;
  runtimePersister?.load();
  const { alerts, ...alertCtx } = createHubAlertContext(options.now ?? (() => new Date().toISOString()));
  const now = options.now ?? (() => new Date().toISOString());
  const journal = createJournal(options.dataDir, now);
  const smartHome = createSmartHomeService({ journal, now, ...(options.smartHome ?? {}), ...(options.smartHome === undefined ? {} : { stateFile: smartHomeStateFile(options.dataDir) }) });
  const reports = createDrillReportTracker((kind, data) => journal.audit(kind, data), now, drillReportHistoryFile(options.dataDir));
  const accounts = options.accounts ?? [];
  const legacyToken = options.token === undefined || options.token === '' ? undefined : options.token;
  const auth = createAuth(journal, {
    ...(accounts.length > 0 ? { accounts } : legacyToken === undefined ? {} : { token: legacyToken }),
    ...(accounts.length > 0 ? { credentialsFile: join(options.dataDir, 'credentials.json') } : {}),
    ...(accounts.length > 0 ? { authStateFile: join(options.dataDir, 'auth-state.json') } : {}),
    ...(accounts.length > 0 && options.credentialsKey !== undefined ? { credentialsKey: options.credentialsKey } : {}),
    ...(accounts.length > 0 && options.credentialsOldKeys !== undefined && options.credentialsOldKeys.length > 0
      ? { credentialsOldKeys: options.credentialsOldKeys }
      : {}),
    now,
    ...(options.auth ?? {}),
  });
  const token = accounts.length > 0 ? undefined : legacyToken;
  const consents = withConsentGate(createConsentStore(journal, { now }), journal, { plan: () => options.plan, privacy: () => privacy, ...(options.consentCheckEveryMs === undefined ? {} : { checkEveryMs: options.consentCheckEveryMs }) });
  const retention = createRetentionStore(journal, options.retention);
  const replay = createReplay(options.dataDir, { ...replayOptionsFromHub(options), onRecovery: (outcome, torn, anchorHash) => { journal.audit('replay.recovery', { outcome, torn, anchorHash }); } });
  const limits: ApiRateLimits = createApiRateLimits({
    ...(options.rateLimit === undefined ? {} : { source: options.rateLimit }),
    ...(options.loginRateLimit === undefined ? {} : { login: options.loginRateLimit }),
    ...(options.accountRateLimit === undefined ? {} : { account: options.accountRateLimit }),
    ...(options.writeRateLimit === undefined ? {} : { write: options.writeRateLimit }),
  });
  const runPurge = (atIso?: string): PurgeSummary => purgeExpired(journal, replay, retention, atIso ?? now());
  const notify = createNotifyService({
    journal,
    retryQueueFile: join(options.dataDir, 'notify-retry-queue.json'),
    deadLettersFile: join(options.dataDir, 'notify-dead-letters.json'),
    webhookKeyFile: join(options.dataDir, 'notify-webhook-keys.json'),
    ...(options.notifications?.transports === undefined ? {} : { transports: options.notifications.transports }),
    ...(options.notifications?.fetch === undefined ? {} : { fetch: options.notifications.fetch }),
    ...(options.notifications?.allowPrivateTargets === undefined ? {} : { allowPrivateTargets: options.notifications.allowPrivateTargets }),
    ...(options.notifications?.webhookSecret === undefined ? {} : { webhookSecret: options.notifications.webhookSecret }),
    ...(options.notifications?.webhookKeyId === undefined ? {} : { webhookKeyId: options.notifications.webhookKeyId }),
    ...(options.notifications?.webhookAllowedHosts === undefined ? {} : { webhookAllowedHosts: options.notifications.webhookAllowedHosts }),
    ...(options.notifications?.webhookRetries === undefined ? {} : { webhookRetries: options.notifications.webhookRetries }),
    ...(options.notifications?.webhookRetryDelayMs === undefined ? {} : { webhookRetryDelayMs: options.notifications.webhookRetryDelayMs }),
    ...(options.notifications?.requireWebhookSignature === undefined ? {} : { requireWebhookSignature: options.notifications.requireWebhookSignature }),
    ...(options.notifications?.requireWebhookAck === undefined ? {} : { requireWebhookAck: options.notifications.requireWebhookAck }),
    ...(options.notifications?.maxDeadLetterReplays === undefined ? {} : { maxDeadLetterReplays: options.notifications.maxDeadLetterReplays }),
  });
  // What was open when the hub last stopped can never be closed by the engine now: close it, saying why.
  alerts.restore(journal.alerts());
  const stale = alerts.endOpen(0, '网关重启时未结束');
  for (const record of stale) journal.alert(record);

  const stateEvery = Math.max(1, options.stateEverySteps ?? 2);
  const statics = options.webDir === undefined ? undefined : createStatic(options.webDir);
  const startedAt = Date.now();
  let seq = 0;
  let time = 0;
  let doors: string[] = [];
  let tracks: Snapshot['tracks'] = [];
  let sinceState = 0;
  let tickSteps = 0;
  let lastTickAtMs: number | undefined;
  let watchdog: Watchdog | undefined;

  const snapshot = (): Snapshot => ({ seq, t: time, mode: driver.mode, drill: driver.drill ? { ...driver.drill } : null, doors, tracks });
  const welcome = (viewer: Viewer): HubMessage => ({
    type: 'welcome', version: PROTOCOL_VERSION, snapshot: snapshot(), alerts: alerts.list(), scene: options.scene, plan: options.plan,
    drills: DRILLS.map((d) => ({
      id: d.scenario.id, name: d.scenario.name, description: d.scenario.description, mode: d.scenario.mode,
      durationS: d.scenario.durationS, expectAlert: d.expectAlert,
    })),
    role: viewer.role,
    ...(viewer.session === undefined ? {} : { session: viewer.session }),
  });
  const announce = (changed: readonly AlertRecord[], drill = driver.drill !== undefined): void => {
    if (changed.length === 0) return;
    for (const record of changed) journal.alert(record);
    for (const record of changed) viewers.broadcast({ type: 'alert', alert: record });
    viewers.broadcast({ type: 'alerts', alerts: alerts.list() });
    for (const record of changed) {
      notify.observe(record, { drill, at: now() });
    }
    smartHome.fire(changed, { drill });
  };
  const observeAlerts = (events: readonly AnomalyEvent[]): AlertRecord[] => {
    if (driver.mode === 'privacy') {
      if (events.length > 0) journal.audit('privacy.ingest_blocked', { count: events.length });
      return [];
    }
    const changed = alerts.apply(alertCtx.ingest(events));
    announce(changed);
    return changed;
  };
  const publishState = (): void => {
    seq++;
    sinceState = 0;
    const snap = snapshot();
    viewers.broadcast({ type: 'state', snapshot: snap });
    if (driver.drill && replay.runId !== undefined && driver.mode !== 'privacy') {
      replay.record({
        at: now(), seq: snap.seq, t: snap.t, mode: snap.mode, drill: snap.drill, doors: snap.doors, tracks: snap.tracks,
        alerts: alerts.list(), deliveries: notify.deliveries(500), notifyPolicy: notify.policy(),
      });
    }
  };
  const startDrill = (id: string, seed?: number): boolean => {
    if (driver.mode === 'privacy') return false;
    const hadDrill = driver.drill !== undefined;
    if (!driver.start(id, seed)) return false;
    if (hadDrill) reports.finish('演练切换');
    runtimePersister?.clear();
    announce(alerts.endOpen(time, '演练切换'));
    time = 0;
    doors = [];
    tracks = [];
    replay.begin(id, seed ?? 1, now());
    reports.start(id);
    publishState();
    journal.audit('drill.started', { id, seed: seed ?? 1, runId: replay.runId });
    return true;
  };
  const stopDrill = (reason = '演练结束'): void => {
    if (driver.drill === undefined) return;
    reports.finish(reason);
    driver.stop();
    runtimePersister?.clear();
    replay.end();
    announce(alerts.endOpen(time, reason));
    doors = [];
    tracks = [];
    publishState();
    journal.audit('drill.stopped', { reason });
  };
  let privacy: PrivacyPauseController | undefined;
  const command = (viewer: Viewer, message: ClientMessage): string | undefined => {
    if (!allowed(viewer.role, message.type)) {
      journal.audit('authz.denied', {
        transport: 'ws', viewer: viewer.id, clientId: viewer.clientId, role: viewer.role,
        accountId: viewer.accountId ?? null, action: message.type,
      });
      return `权限不足：${viewer.role} 不能执行 ${message.type}`;
    }
    switch (message.type) {
      case 'mode.set': {
        const result = privacy?.setMode(message.mode, 'ws', { by: viewer.accountId ?? viewer.clientId, role: viewer.role });
        if (result === undefined) return '隐私模块未就绪';
        return result.ok ? undefined : (result.message ?? '无法切换模式');
      }
      case 'drill.start':
        if (driver.mode === 'privacy') return '隐私暂停中，无法启动演练';
        return startDrill(message.drillId, message.seed) ? undefined : `没有演练 ${message.drillId}`;
      case 'drill.stop':
        stopDrill();
        return undefined;
      case 'alert.ack': {
        const record = alerts.acknowledge(message.alertId, time, viewer.accountId ?? message.by ?? viewer.clientId, message.note);
        if (!record) return `没有进行中的告警 ${message.alertId}`;
        announce([record]);
        return undefined;
      }
      default:
        return undefined;
    }
  };

  const viewers: Viewers = createViewers({
    authenticate: (given, code) => auth.startSession(given, code, now()),
    ...(options.wsRateLimit === undefined ? {} : { messageLimit: options.wsRateLimit }),
    welcome: (viewer) => [welcome(viewer)],
    command,
    audit: journal.audit,
  });
  privacy = createPrivacyPause(options.privacySwitch, {
    mode: () => driver.mode, applyMode: (mode) => driver.setMode(mode),
    stopDrill: () => { if (driver.drill !== undefined) stopDrill('隐私暂停'); },
    clearAndPublish: () => {
      tracks = []; doors = []; sinceState = stateEvery;
      const closed = alerts.endOpen(time, '隐私暂停，监测已停止');
      if (closed.length > 0) announce(closed);
      publishState();
    },
    publish: () => publishState(), audit: (kind, data) => journal.audit(kind, data), consentMissing: () => consents.gateMissing(), onDispose: () => consents.stop(),
  });
  let relayTunnel: RelayTunnel | undefined;
  let relayInfo: RelayInfo | undefined;
  let apiHandlers: ApiHandlers | undefined;
  if (options.relay !== undefined) {
    const keyPair = await generateE2eKeyPair();
    relayTunnel = createRelayTunnel({
      ...options.relay,
      keyPair,
      viewers,
      audit: journal.audit,
      now,
      apiRequest: async (request) => apiHandlers === undefined
        ? { status: 503, body: { error: 'unavailable', message: '网关尚未就绪' } }
        : callApi(apiHandlers, request),
    });
    relayInfo = { url: options.relay.url, channel: options.relay.channel, publicKey: relayTunnel.publicKey };
    journal.audit('relay.tunnel_opened', { channel: options.relay.channel, publicKey: relayTunnel.publicKey });
  }

  const tick = (steps = 1): void => {
    const changed: AlertRecord[] = [];
    const drillStep = driver.drill !== undefined;
    for (let i = 0; i < steps; i++) {
      const step = driver.step();
      if (!step) break;
      tickSteps += 1;
      time = step.t;
      doors = [...step.doors];
      tracks = alertCtx.sample(time, step.frame.tracks.map(toWireTrack));
      runtimePersister?.afterStep(step.advisories);
      for (const advisory of step.advisories) {
        journal.audit('runtime.advisory', {
          phase: advisory.phase, zoneId: advisory.zoneId, zoneName: advisory.zoneName,
          baseline: Number(advisory.baseline.toFixed(3)), quality: Number(advisory.quality.toFixed(3)),
          dropRatio: Number(advisory.dropRatio.toFixed(3)), suggestions: advisory.suggestions.map((s) => s.kind),
        });
      }
      // A looping drill began again: what it left open belongs to the last time round, and the replay starts a new run.
      if (step.wrapped) {
        reports.wrap('演练重新开始');
        changed.push(...alerts.endOpen(step.t, '演练重新开始'));
        if (driver.drill) replay.begin(driver.drill.id, driver.drill.seed, now());
      } else reports.observe(step.frame.anomalies, step.t);
      changed.push(...alerts.apply(step.frame.anomalies));
      sinceState++;
      if (step.finished) stopDrill('演练结束');
      else if (sinceState >= stateEvery) publishState();
    }
    lastTickAtMs = Date.now();
    watchdog?.beat();
    announce(changed, drillStep);
  };

  const watchdogSetting = options.watchdog;
  if (watchdogSetting !== false) {
    watchdog = createWatchdog({
      ...(watchdogSetting ?? {}),
      watchTicks: options.clock !== false,
      onStall: (stall) => {
        const action = driver.drill !== undefined ? 'stopped_drill' : 'refreshed_state';
        if (driver.drill !== undefined) stopDrill('看门狗恢复');
        else publishState();
        journal.audit('ops.watchdog_recovered', { reason: stall.reason, elapsedMs: stall.elapsedMs, action });
      },
    });
  }
  const ops = createOps({
    startedAt, now, journal, alerts, replay, retention, consents, notify,
    mode: () => driver.mode,
    drill: () => (driver.drill === undefined ? null : { ...driver.drill }),
    viewers: () => viewers.count(),
    steps: () => tickSteps,
    lastTickAtMs: () => lastTickAtMs,
    watchdog: () => watchdog?.snapshot() ?? null,
  });

  const handlers: ApiHandlers = {
    startedAt,
    limits,
    scene: options.scene,
    plan: options.plan,
    alerts,
    consents,
    retention,
    journal,
    auth,
    replay,
    now,
    revokeAccount: (id, by) => {
      const ok = auth.revokeAccount(id, by); viewers.disconnectAccount(id); return ok;
    },
    disconnectAccount: (id) => { viewers.disconnectAccount(id); },
    drill: () => (driver.drill ? { ...driver.drill } : null),
    drillReport: () => reports.latest(), drillReports: () => reports.history(), drillReportsClear: () => reports.clear(), drillReportsDelete: (index) => reports.remove(index),
    mode: () => driver.mode,
    setMode: (mode, actor) => privacy?.setMode(mode, 'api', { by: actor.by, role: actor.role }) ?? { ok: false, code: 'bad_mode', message: '隐私模块未就绪' },
    startDrill,
    stopDrill: () => stopDrill(),
    acknowledge: (id, by, note) => {
      const record = alerts.acknowledge(id, time, by, note);
      if (record) announce([record]);
      return record;
    },
    notify,
    purgeExpired: () => runPurge(),
    escalateNotifications: () => notify.escalate(alerts.list(), now(), driver.drill !== undefined),
    observeAlerts: (events) => observeAlerts(events),
    runtime: () => ({ views: driver.runtimeViews(), advisories: driver.runtimeAdvisories(), history: driver.runtimeHistory(), map: driver.runtimeMap(), clearHistory: () => { driver.clearRuntimeHistory(); runtimePersister?.flush(); return true; }, removeHistory: (index: number) => { const removed = driver.removeRuntimeHistory(index); if (removed !== null) runtimePersister?.flush(); return removed; } }),
    smartHome, ops, privacySwitch: options.privacySwitch,
  };
  apiHandlers = handlers;
  const handle = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    const tracePath = requestPath(req);
    if (tracePath === undefined) return void refuseBadTarget(res);
    const traceId = resolveTraceId(req.headers[TRACE_ID_HEADER], () => randomBytes(16).toString('hex'));
    res.setHeader(TRACE_ID_HEADER, traceId);
    const traceStartMs = Date.now();
    if (tracePath.startsWith('/api/')) {
      res.once('finish', () => {
        ops.recordTrace({
          traceId, method: req.method ?? 'GET', path: tracePath, status: res.statusCode,
          startedAt: new Date(traceStartMs).toISOString(), durationMs: Math.max(0, Date.now() - traceStartMs),
        });
      });
    }
    try {
      if (await handleApi(req, res, handlers)) return;
      if (statics?.available) {
        statics.serve(tracePath, res);
        return;
      }
      res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
      res.end('这里是 Hearth 网关。开发时请打开 Vite 的地址（默认 http://localhost:5173）。');
    } catch (error) {
      res.writeHead(500, { 'content-type': 'text/plain; charset=utf-8' });
      res.end(error instanceof Error ? error.message : '网关内部错误');
    }
  };

  const onRequest = (req: IncomingMessage, res: ServerResponse): void => {
    void handle(req, res);
  };
  const server = (options.tls
    ? createSecureServer({ cert: options.tls.cert, key: options.tls.key, passphrase: options.tls.passphrase }, onRequest)
    : createHttpServer(onRequest)) as unknown as HttpServer;
  const sockets = new WebSocketServer({ noServer: true });
  server.on('upgrade', (req, socket, head) => {
    if (requestPath(req) !== '/ws') {
      socket.destroy();
      return;
    }
    sockets.handleUpgrade(req, socket, head, (ws) => viewers.attach(ws, req.socket.remoteAddress ?? 'unknown'));
  });
  const host = listenHost(options.host, accounts.length > 0 || token !== undefined);
  const port = options.port ?? 8787;
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, () => {
      server.off('error', reject);
      resolve();
    });
  });
  const address = server.address();
  const actual = typeof address === 'object' && address !== null ? address.port : port;
  const shown = localHostOf(host);
  const timer = options.clock === false ? undefined : setInterval(() => tick(1), 100);
  const purgeEvery = options.purgeEveryMs ?? 3_600_000;
  const purgeTimer = purgeEvery > 0
    ? setInterval(() => {
      try {
        runPurge();
      } catch {
        // Retention trouble must not take the home down; the next run or an explicit call can retry.
      }
    }, purgeEvery)
    : undefined;
  purgeTimer?.unref?.();
  const notifyEvery = options.notifications?.tickMs ?? 15_000;
  const notifyTimer = notifyEvery > 0
    ? setInterval(() => {
      void notify.escalate(alerts.list(), now(), driver.drill !== undefined).catch(() => undefined);
    }, notifyEvery)
    : undefined;
  notifyTimer?.unref?.();
  const autoReplayEvery = normalizeAutoReplayIntervalMs(options.notifications?.autoReplayIntervalMs);
  let autoReplayBusy = false;
  const autoReplayTimer = autoReplayEvery > 0
    ? setInterval(() => {
      if (autoReplayBusy) return;
      autoReplayBusy = true;
      void runDeadLetterAutoReplayRound(notify, driver.drill !== undefined).catch(() => undefined).finally(() => { autoReplayBusy = false; });
    }, autoReplayEvery)
    : undefined;
  autoReplayTimer?.unref?.();

  const scheme = options.tls ? 'https' : 'http';
  const wsScheme = options.tls ? 'wss' : 'ws';
  return {
    port: actual, host,
    url: `${scheme}://${shown}:${actual}`,
    wsUrl: `${wsScheme}://${shown}:${actual}/ws`,
    token,
    driver,
    alerts,
    journal,
    consents,
    retention,
    auth,
    replay,
    relay: relayInfo,
    notify,
    tick,
    startDrill,
    stopDrill: () => stopDrill(),
    viewers: () => viewers.count(),
    purgeExpired: (atIso?: string) => runPurge(atIso),
    observeAlerts: (events) => observeAlerts(events),
    close: async () => {
      watchdog?.stop();
      privacy?.dispose();
      if (timer !== undefined) clearInterval(timer);
      if (purgeTimer !== undefined) clearInterval(purgeTimer);
      if (notifyTimer !== undefined) clearInterval(notifyTimer);
      if (autoReplayTimer !== undefined) clearInterval(autoReplayTimer);
      runtimePersister?.flush();
      await notify.flush();
      relayTunnel?.stop();
      viewers.close();
      sockets.close();
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

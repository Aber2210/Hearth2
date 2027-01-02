// Everything the live page knows (F8-01, F9-01, F9-05, F9-07): the link to the hub or, when the hub cannot be
// reached, the home simulated in this page. One hook, `useSession`, for the whole app.
import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import {
  toWireTrack,
  type AlertRecord, type AnomalyEvent, type ClientMessage, type DrillSummary, type HubMessage, type Role,
  type Snapshot,
} from '@hearth/protocol';
import type { PersonView } from '@hearth/sim';
import { oneBedroomScene, requirementTemplate, type Mode, type Plan, type Scene } from '@hearth/spec';
import { createHubApi } from './hubApi.ts';
import { applyHubMessage } from './hubState.ts';
import { openLink, type LinkConnection } from './link.ts';
import { socketUrlOf, stripCredentialsFromSearch } from './sessionUrl.ts';
import { createLedger, createLocalHome, localDrills, type Ledger, type LocalHome, type LocalStep } from './localHome.ts';
import { planInWorker } from './plannerClient.ts';
import { remoteConfigFromSearch, remoteSummary, validateRemoteConfig, type RemoteConfig } from './remote.ts';
import { accountLabel, mergeAccountNames } from './accounts.ts';
import { offlineAdoptionGate } from './localPlanConsent.ts';
import { stored, store } from './storage.ts';
import type { Link, Session } from './sessionTypes.ts';

export type { Link, Session } from './sessionTypes.ts';

interface Core {
  link: Link;
  socket: LinkConnection | undefined;
  home: LocalHome | undefined;
  ledger: Ledger | undefined;
  token: string | undefined;
  /** TOTP code for accounts with a second factor; kept in memory only. */
  code: string | undefined;
  /** Short-lived session token issued in welcome for TOTP accounts (F12-03); memory only. */
  session: string | undefined;
  remote: RemoteConfig | undefined;
  transport: 'local' | 'relay';
  role: Role | undefined;
  scene: Scene | null;
  plan: Plan | null;
  seq: number;
  snapshot: Snapshot | null;
  alerts: AlertRecord[];
  drills: DrillSummary[];
  people: PersonView[];
  speed: number;
  truth: boolean;
  /** What the engine said on steps not yet shown: an alert is said once, on one step, and several steps can
   *  pass between two readings when the page's own home runs fast. */
  pending: AnomalyEvent[];
  /** Some step not yet shown began a new round of a looping drill. */
  wrapped: boolean;
  refusal: string | undefined;
  notice: string | undefined;
  /** Why the local demo could not start; kept until the hub is back or the demo is retried (WU-279). */
  localFailure: string | undefined;
  /** The last retryable connection failure, shown by the stage instead of a toast that keeps coming back. */
  connectFailure: string | undefined;
  /** Account id → display name, so operator ids read as people (WU-279). */
  accountNames: Record<string, string>;
}

const TOKEN_KEY = 'hearth.token';
/** The simulator's step, in seconds; the same as `STEP_S` in `localHome.ts`, which is only loaded when wanted. */
const STEP_S = 0.1;

const idleSnapshot = (seq: number, mode: Mode, t = 0): Snapshot => ({ seq, t, mode, drill: null, doors: [], tracks: [] });

const SessionContext = createContext<Session | null>(null);

export function SessionProvider({ children }: { children: ReactNode }) {
  const [, bump] = useState(0);
  // A token or code passed in the URL is used once; it must not linger in the address bar or history.
  useEffect(() => {
    const next = stripCredentialsFromSearch(window.location.search, window.location.hash);
    if (next !== window.location.search + window.location.hash) window.history.replaceState(window.history.state, '', next);
  }, []);
  const params = new URLSearchParams(window.location.search);
  const clientId = useRef(`web-${Date.now().toString(36).slice(-6)}`).current;
  const forceOffline = useRef(params.get('offline') === '1').current;
  const [core] = useState<Core>(() => {
    const fromUrl = params.get('token') ?? undefined;
    if (fromUrl !== undefined) store(TOKEN_KEY, fromUrl);
    const offlineByChoice = params.get('offline') === '1';
    const remoteParsed = offlineByChoice ? undefined : remoteConfigFromSearch(window.location.search);
    const remote = remoteParsed?.ok ? remoteParsed.config : undefined;
    const initNotice = remoteParsed !== undefined && !remoteParsed.ok
      ? `远程连接参数有误：${remoteParsed.error}`
      : undefined;
    const codeFromUrl = params.get('code') ?? undefined;
    return {
      link: 'connecting', socket: undefined, home: undefined, ledger: undefined, token: fromUrl ?? stored(TOKEN_KEY),
      code: codeFromUrl === undefined || codeFromUrl === '' ? undefined : codeFromUrl,
      session: undefined,
      remote, transport: remote === undefined ? 'local' : 'relay', role: undefined,
      scene: null, plan: null, seq: 0, snapshot: null, alerts: [], drills: [], people: [],
      speed: 1, truth: false, pending: [], wrapped: false, refusal: undefined, notice: initNotice,
      localFailure: undefined, connectFailure: undefined, accountNames: {},
    };
  });
  const [hubApi] = useState(() => createHubApi({
    base: () => {
      const hub = params.get('hub');
      return hub ? hub.replace(/\/+$/, '') : '';
    },
    token: () => core.session ?? core.token,
    code: () => (core.session === undefined ? core.code : undefined),
    transport: () => core.transport,
    tunnel: (input) => {
      const connection = core.socket;
      if (connection?.request === undefined) return Promise.reject(new Error('远程中继尚未连接'));
      return connection.request(input);
    },
  }));
  const retry = useRef<number | undefined>(undefined);
  const attempts = useRef(0);
  const preparing = useRef(false);

  const emit = (): void => bump((n) => n + 1);
  /** Read afresh each time: the link can change while something is awaited. */
  const online = (): boolean => core.link === 'online';

  const socketUrl = (): string => socketUrlOf(window.location, params.get('hub'));

  /** Open the home in this page, planned once by the planner; only while the hub is out of reach. */
  const goLocal = useCallback((): void => {
    // A demo that failed to start is not restarted on every retry: the stage says why until the hub is back
    // or the user asks for the local demo again (WU-279, audit R1-C-06).
    if (core.home || preparing.current || online() || core.localFailure !== undefined) return;
    preparing.current = true;
    void (async () => {
      try {
        const base = oneBedroomScene();
        const scene: Scene = {
          ...base,
          requirements: requirementTemplate(base, 'both'),
          constraints: { ...base.constraints, budgetCny: 5000 },
        };
        if (online()) return;
        const plan = await planInWorker(scene);
        if (online()) return;
        core.link = 'offline';
        core.scene = scene;
        core.plan = plan;
        core.drills = localDrills();
        core.alerts = [];
        core.home = createLocalHome(scene, plan);
        core.ledger = createLedger();
        core.snapshot = idleSnapshot(0, core.home.mode);
        emit();
      } catch (error) {
        core.localFailure = error instanceof Error ? error.message : '本机演示启动失败';
        core.notice = core.localFailure;
        emit();
      } finally {
        preparing.current = false;
      }
    })();
  }, []);

  /** Hub accounts, remembering their names so operator ids read as people (WU-279); stable for effect deps. */
  const loadAccounts = useCallback(async () => {
    const list = await hubApi.accounts();
    if (mergeAccountNames(core.accountNames, list)) emit();
    return list;
  }, []);

  /** Ask for the local demo again after it failed to start. */
  const retryLocal = useCallback((): void => { core.localFailure = undefined; goLocal(); }, [goLocal]);

  const receive = (message: HubMessage): void => {
    if (message.type === 'welcome') {
      attempts.current = 0;
      window.clearTimeout(retry.current);
      core.localFailure = undefined;
      core.connectFailure = undefined;
      // The owner can list accounts: learn their names so operator ids read as people (WU-279).
      if (message.role === 'owner') void loadAccounts().catch(() => undefined);
    }
    applyHubMessage(core, message);
    emit();
  };

  const connect = useCallback((): void => {
    const previous = core.socket;
    core.socket = undefined;
    previous?.close();
    window.clearTimeout(retry.current);
    core.refusal = undefined;
    core.role = undefined;
    if (core.link !== 'offline') core.link = 'connecting';
    core.transport = core.remote === undefined ? 'local' : 'relay';
    emit();
    const current: { connection: LinkConnection | undefined } = { connection: undefined };
    const opened = openLink({
      localUrl: socketUrl(),
      remote: core.remote,
      clientId,
      token: core.session ?? core.token,
      code: core.session === undefined ? core.code : undefined,
      onMessage: (message) => {
        if (core.socket !== current.connection) return;
        receive(message);
      },
      onClose: () => {
        if (core.socket !== current.connection) return;
        core.socket = undefined;
        if (core.link !== 'offline') core.link = 'connecting';
        emit();
        // A refusal waits for the user to supply credentials instead of retrying with the same ones.
        if (core.refusal === undefined) retryLater();
      },
      onFail: (message, retryable) => {
        if (core.socket !== current.connection) return;
        // A retryable failure only explains the wait on the stage; the page keeps reconnecting by itself.
        if (retryable) core.connectFailure = message;
        else {
          core.notice = message;
          core.refusal = message;
        }
        emit();
      },
    });
    if (!opened.ok) {
      core.notice = opened.error;
      emit();
      retryLater();
      return;
    }
    current.connection = opened.connection;
    core.socket = opened.connection;
  }, [clientId]);

  const retryLater = (): void => {
    attempts.current += 1;
    // Two misses on a local link: the page shows its own home instead of an empty screen. A remote link never
    // falls back to this page's sample home; it keeps retrying the relay.
    if (attempts.current >= 2 && core.remote === undefined) goLocal();
    const delay = Math.min(10_000, 600 * 2 ** (attempts.current - 1));
    retry.current = window.setTimeout(() => {
      if (!core.socket) connect();
    }, delay);
  };

  useEffect(() => {
    if (forceOffline) goLocal();
    else connect();
    return () => {
      window.clearTimeout(retry.current);
      const socket = core.socket;
      core.socket = undefined;
      socket?.close();
      core.home?.stop();
    };
  }, [connect, forceOffline, goLocal, core]);

  /** A drill that was stopped or ran to its end: close what it left open, and show nobody, as the hub does. */
  const finishLocal = (t: number, reason: string): void => {
    const home = core.home;
    const ledger = core.ledger;
    if (!home || !ledger) return;
    home.stop();
    if (ledger.endOpen(t, reason).length > 0) core.alerts = ledger.list();
    core.pending = [];
    core.wrapped = false;
    core.seq += 1;
    core.snapshot = idleSnapshot(core.seq, home.mode, t);
    core.people = [];
    // Stopped from a button, nothing else would tell the page to draw again.
    emit();
  };

  // The page's own home is stepped from the drawing loop: real time times the chosen speed, in whole steps.
  useEffect(() => {
    let raf = 0;
    let last = performance.now();
    let credit = 0;
    let published = 0;
    const loop = (now: number): void => {
      const dt = Math.min(0.25, (now - last) / 1000);
      last = now;
      const home = core.home;
      credit = Math.min(credit + dt * core.speed, 1);
      let step: LocalStep | undefined;
      while (home && credit >= STEP_S) {
        step = home.step();
        credit -= STEP_S;
        if (!step) break;
        core.pending.push(...step.frame.anomalies);
        core.wrapped ||= step.wrapped;
      }
      if (home && step && now - published >= 100) {
        published = now;
        const ledger = core.ledger;
        const run = home.drill;
        core.seq += 1;
        core.snapshot = {
          seq: core.seq, t: step.t, mode: home.mode, drill: run ? { ...run } : null, doors: step.doors,
          tracks: step.frame.tracks.map(toWireTrack),
        };
        core.people = core.truth ? step.people : [];
        if (ledger) {
          // What the last round left open is closed before anything the new round raised is read.
          const closed = core.wrapped ? ledger.endOpen(step.t, '演练重新开始').length : 0;
          const changed = closed + ledger.apply(core.pending).length;
          if (changed > 0) core.alerts = ledger.list();
        }
        core.pending = [];
        core.wrapped = false;
        if (step.finished) finishLocal(step.t, '演练结束');
        bump((n) => n + 1);
      }
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
  }, [core]);

  const send = (message: ClientMessage): void => {
    const socket = core.socket;
    if (core.link === 'online' && socket && socket.readyState === 1) {
      socket.send(JSON.stringify(message));
      return;
    }
    core.notice = '还没有连上网关，这条指令没有送出';
    emit();
  };

  const startDrill = useCallback((id: string, seed?: number): void => {
    if (core.link !== 'offline') {
      send({ type: 'drill.start', drillId: id, seed });
      return;
    }
    const home = core.home;
    const ledger = core.ledger;
    if (!home || !ledger) {
      core.notice = '本机演示还在准备中，请稍候';
      emit();
      return;
    }
    if (!home.start(id, seed)) {
      core.notice = `没有演练「${id}」`;
      emit();
      return;
    }
    if (ledger.endOpen(core.snapshot?.t ?? 0, '演练切换').length > 0) core.alerts = ledger.list();
    core.pending = [];
    core.wrapped = false;
    const run = home.drill;
    core.seq += 1;
    core.snapshot = { seq: core.seq, t: 0, mode: home.mode, drill: run ? { ...run } : null, doors: [], tracks: [] };
    core.notice = undefined;
    emit();
  }, []);

  const stopDrill = useCallback((): void => {
    if (core.link !== 'offline') {
      send({ type: 'drill.stop' });
      return;
    }
    if (core.home?.drill) finishLocal(core.snapshot?.t ?? 0, '演练结束');
  }, []);

  const setMode = useCallback((mode: Mode): void => {
    if (core.link !== 'offline') {
      send({ type: 'mode.set', mode });
      return;
    }
    const home = core.home;
    if (!home) return;
    home.setMode(mode);
    if (core.snapshot) core.snapshot = { ...core.snapshot, mode };
    emit();
  }, []);

  const acknowledge = useCallback((id: string, note?: string): void => {
    if (core.link !== 'offline') {
      send({ type: 'alert.ack', alertId: id, note });
      return;
    }
    const record = core.ledger?.acknowledge(id, core.snapshot?.t ?? 0, '我', note);
    if (!record) core.notice = `没有进行中的告警「${id}」`;
    else core.alerts = core.ledger?.list() ?? core.alerts;
    emit();
  }, []);

  const dismissNotice = useCallback((): void => {
    core.notice = undefined;
    emit();
  }, []);

  const setSpeed = useCallback((speed: number): void => {
    core.speed = speed;
    emit();
  }, []);

  const setTruth = useCallback((on: boolean): void => {
    core.truth = on;
    if (!on) core.people = [];
    emit();
  }, []);

  const adoptPlan = useCallback(async (scene: Scene, plan: Plan, confirmed?: boolean): Promise<boolean> => {
    if (core.link !== 'offline' || !core.home) return false;
    const gate = offlineAdoptionGate(scene, plan, confirmed, new Date().toISOString());
    if (!gate.ok) {
      core.notice = gate.notice ?? '知情同意未确认，方案未采用';
      emit();
      return false;
    }
    core.home.stop();
    core.scene = scene;
    core.plan = plan;
    core.alerts = [];
    core.people = [];
    core.pending = [];
    core.wrapped = false;
    core.home = createLocalHome(scene, plan);
    core.ledger = createLedger();
    core.snapshot = idleSnapshot(core.seq, core.home.mode);
    core.notice = gate.notice;
    emit();
    return true;
  }, []);

  const reconnect = useCallback((token?: string, code?: string): void => {
    core.session = undefined;
    core.connectFailure = undefined;
    if (token !== undefined && token !== '') {
      core.token = token;
      store(TOKEN_KEY, core.token);
    }
    if (code !== undefined) core.code = code === '' ? undefined : code;
    attempts.current = 0;
    connect();
  }, [connect]);

  const connectRemote = useCallback((config: RemoteConfig): boolean => {
    const checked = validateRemoteConfig(config);
    if (!checked.ok) {
      core.notice = `远程连接参数有误：${checked.error}`;
      core.refusal = checked.error;
      emit();
      return false;
    }
    core.remote = checked.config;
    core.transport = 'relay';
    attempts.current = 0;
    core.home?.stop();
    core.home = undefined;
    core.ledger = undefined;
    core.people = [];
    if (core.link === 'offline') core.link = 'connecting';
    core.notice = undefined;
    core.connectFailure = undefined;
    connect();
    return true;
  }, [connect]);

  const useLocal = useCallback((): void => {
    core.remote = undefined;
    core.transport = 'local';
    core.notice = undefined;
    core.connectFailure = undefined;
    attempts.current = 0;
    connect();
  }, [connect]);

  const value: Session = {
    link: core.link, refusal: core.refusal, notice: core.notice, role: core.role, transport: core.transport, localFailure: core.localFailure, connectFailure: core.connectFailure,
    remote: core.remote === undefined ? undefined : remoteSummary(core.remote),
    scene: core.scene, plan: core.plan, snapshot: core.snapshot,
    alerts: core.alerts, drills: core.drills, people: core.people, speed: core.speed, truth: core.truth, byChoice: forceOffline,
    startDrill, stopDrill, setMode, acknowledge, setSpeed, setTruth, adoptPlan, reconnect, connectRemote, useLocal, dismissNotice, retryLocal,
    accountName: (id) => accountLabel(core.accountNames, id),
    replayRuns: hubApi.replayRuns, replayFrame: hubApi.replayFrame, replayVerify: hubApi.replayVerify,
    drillReport: hubApi.drillReport, drillReports: hubApi.drillReports, drillReportsCsv: hubApi.drillReportsCsv,
    clearDrillReports: hubApi.clearDrillReports, removeDrillReport: hubApi.removeDrillReport,
    runtimeAdaptation: hubApi.runtimeAdaptation, clearRuntimeHistory: hubApi.clearRuntimeHistory, removeRuntimeHistory: hubApi.removeRuntimeHistory,
    smartHome: hubApi.smartHome, updateSmartRules: hubApi.updateSmartRules, smartCommand: hubApi.smartCommand,
    resetSmartHome: hubApi.resetSmartHome,
    notifyState: hubApi.notifyState, updateNotifyPolicy: hubApi.updateNotifyPolicy, checkNotifyEscalations: hubApi.checkNotifyEscalations,
    deadLetters: hubApi.deadLetters, replayDeadLetter: hubApi.replayDeadLetter, removeDeadLetter: hubApi.removeDeadLetter,
    policyHistory: hubApi.policyHistory,
    webhookKeyInfo: hubApi.webhookKeyInfo, rotateWebhookKey: hubApi.rotateWebhookKey, webhookKeyHistory: hubApi.webhookKeyHistory,
    accounts: loadAccounts, createAccount: hubApi.createAccount, updateAccount: hubApi.updateAccount,
    rotateAccountToken: hubApi.rotateAccountToken, setAccountTotp: hubApi.setAccountTotp, revokeAccount: hubApi.revokeAccount,
    consentStatus: hubApi.consentStatus, grantConsent: hubApi.grantConsent, revokeConsent: hubApi.revokeConsent,
    opsDiagnostics: hubApi.opsDiagnostics, opsLogs: hubApi.opsLogs,
    opsMetrics: hubApi.opsMetrics, opsTraces: hubApi.opsTraces,
    exportOpsBackup: hubApi.exportOpsBackup, restoreOpsBackup: hubApi.restoreOpsBackup,
  };
  return <SessionContext.Provider value={value}>{children}</SessionContext.Provider>;
}

export function useSession(): Session {
  const session = useContext(SessionContext);
  if (!session) throw new Error('useSession must be used inside <SessionProvider>');
  return session;
}

// The live session's public shape (F8-01, F9-01, F9-05, F9-07, F12-02, F12-03): what components can read and ask
// for, kept apart from the provider implementation so the hook file stays within its size budget.

import type {
  AccountCreateInput, AccountCreateResponse, AccountSummary, AccountTokenResponse, AccountTotpAction, AccountTotpResponse,
  AccountUpdateInput, AlertRecord, ConsentStatusResponse, DrillReportClearResponse, DrillReportDeleteResponse, DrillReportListResponse, DrillReportResponse, DrillSummary, GrantConsentInput, NotifyDeadLetterView, NotifyPolicy, NotifyPolicyHistoryEntry, NotifyStateResponse, NotifyWebhookKeyHistoryEntry, NotifyWebhookKeyInfo, NotifyWebhookKeyRotateResponse,
  OpsDiagnosticsResponse, OpsLogsResponse, OpsRestoreSummary, OpsTracesResponse,
  ReplayFrameResponse, ReplayRun, ReplayVerifyResponse, Role, RuntimeAdaptationResponse, RuntimeHistoryRemoveResponse, SmartCommand, SmartCommandResponse,
  SmartHomeSnapshot, SmartRule, Snapshot,
} from '@hearth/protocol';
import type { PersonView } from '@hearth/sim';
import type { ConsentRecord, Mode, Plan, Scene } from '@hearth/spec';
import type { RemoteConfig, RemoteSummary } from './remote.ts';
import type { DrillReportHistoryFilter, DrillReportTimeWindow } from './drillReport.ts';

export type Link = 'connecting' | 'online' | 'offline';

export interface Session {
  readonly link: Link;
  /** Why the hub would not let this viewer in, when it would not. */
  readonly refusal: string | undefined;
  /** The last thing that did not go as asked. */
  readonly notice: string | undefined;
  dismissNotice(): void;
  /** Why the local demo could not start; the stage keeps saying so until the hub is back (WU-279). */
  readonly localFailure: string | undefined;
  /** The last retryable connection failure, shown by the stage while the page keeps reconnecting. */
  readonly connectFailure: string | undefined;
  /** Ask for the local demo again after it failed to start. */
  retryLocal(): void;
  /** The display name of an account id, or the id itself when no name is known (WU-279). */
  accountName(id: string | undefined): string | undefined;
  /** Role granted by the hub in welcome (F12-03). */
  readonly role: Role | undefined;
  /** Local/lan WebSocket or end-to-end encrypted relay (F12-02). */
  readonly transport: 'local' | 'relay';
  /** The active remote pairing parameters, without any relay shared key. */
  readonly remote: RemoteSummary | undefined;
  readonly scene: Scene | null;
  readonly plan: Plan | null;
  readonly snapshot: Snapshot | null;
  readonly alerts: AlertRecord[];
  readonly drills: DrillSummary[];
  /** What really happened; only the page's own home knows. */
  readonly people: readonly PersonView[];
  /** How fast the page's own home runs; 1 is real time. */
  readonly speed: number;
  /** Whether the overlay of what really happened is shown. */
  readonly truth: boolean;
  /** True when the page was asked not to look for the hub at all (`?offline=1`). */
  readonly byChoice: boolean;
  startDrill(id: string, seed?: number): void;
  stopDrill(): void;
  setMode(mode: Mode): void;
  acknowledge(id: string, note?: string): void;
  setSpeed(speed: number): void;
  setTruth(on: boolean): void;
  /** Run a plan made on the planner page in this page's own home. Does nothing while the hub is in charge; a plan
   * with sensors that need informed consent asks for confirmation first (F12-05). */
  adoptPlan(scene: Scene, plan: Plan, confirmed?: boolean): Promise<boolean>;
  /** Reconnect with a pairing token and/or TOTP code (empty token keeps the saved one). */
  reconnect(token?: string, code?: string): void;
  /** Switch to the end-to-end encrypted relay with these pairing parameters. */
  connectRemote(config: RemoteConfig): boolean;
  /** Leave remote mode and dial the local/LAN gateway again. */
  useLocal(): void;
  /** Recorded drill runs on the hub (F8-06). */
  replayRuns(): Promise<ReplayRun[]>;
  /** The recorded frame at or before `t` for a run, and its access audit (F8-07). */
  replayFrame(runId: string, t: number): Promise<ReplayFrameResponse>;
  /** Verify recorded frame hash chains and rewrite anchors (F8-06, any authenticated role). */
  replayVerify(): Promise<ReplayVerifyResponse>;
  /** Latest ended drill evaluation report, or null when none ended yet (F14-02, any authenticated role). */
  drillReport(): Promise<DrillReportResponse>;
  /** Bounded history of ended drill evaluation reports, newest first (F14-02, any authenticated role). */
  drillReports(): Promise<DrillReportListResponse>;
  /** Filtered drill report history CSV text from the hub (F14-02 / WU-195; WU-207). */
  drillReportsCsv(filter: DrillReportHistoryFilter, drill: string | null, window: DrillReportTimeWindow, query: string): Promise<string>;
  /** Clear all ended drill evaluation reports; owner only (F14-02 / WU-175). */
  clearDrillReports(): Promise<DrillReportClearResponse>;
  /** Delete one ended drill evaluation report by newest-first index; owner only (F14-02 / WU-190). */
  removeDrillReport(index: number): Promise<DrillReportDeleteResponse>;
  /** Per-room runtime adaptation views and open advisories (F3-07, any authenticated role). */
  runtimeAdaptation(): Promise<RuntimeAdaptationResponse>;
  /** Clear runtime advisory history only; owner only (F3-07 / WU-157). */
  clearRuntimeHistory(): Promise<void>;
  /** Remove one runtime advisory history cycle by newest-first index; owner only (F3-07 / WU-192). */
  removeRuntimeHistory(index: number): Promise<RuntimeHistoryRemoveResponse>;
  /** Smart-home simulated devices, rules and recent executions (F15-01, any authenticated role). */
  smartHome(): Promise<SmartHomeSnapshot>;
  /** Replace all smart-home rules; owner only (F15-01). */
  updateSmartRules(rules: SmartRule[]): Promise<SmartHomeSnapshot>;
  /** Send one manual smart-home actuator command; owner only (F15-01). */
  smartCommand(deviceId: string, command: SmartCommand): Promise<SmartCommandResponse>;
  /** Reset simulated smart-home device levels and executions (rules kept); owner only (F15-01 / WU-163). */
  resetSmartHome(): Promise<SmartHomeSnapshot>;
  /** Notification policy and recent delivery attempts (F7-02/03/05). */
  notifyState(): Promise<NotifyStateResponse>;
  /** Merge and save notification policy fields; owner only on the hub. */
  updateNotifyPolicy(patch: Partial<NotifyPolicy>): Promise<NotifyPolicy>;
  /** Run due escalation checks immediately; returns how many steps fired (owner only). */
  checkNotifyEscalations(): Promise<number>;
  /** Exhausted webhook deliveries (dead letters), any authenticated role. */
  deadLetters(options?: { limit?: number; offset?: number }): Promise<NotifyDeadLetterView[]>;
  /** Replay one dead-lettered webhook delivery; owner only. */
  replayDeadLetter(id: string): Promise<boolean>;
  /** Delete one dead-lettered webhook delivery without replaying it; owner only. */
  removeDeadLetter(id: string): Promise<void>;
  /** Recent valid notification policy updates from the audit journal (any authenticated role). */
  policyHistory(): Promise<NotifyPolicyHistoryEntry[]>;
  webhookKeyInfo(): Promise<NotifyWebhookKeyInfo>;
  rotateWebhookKey(secret: string, keyId?: string): Promise<NotifyWebhookKeyRotateResponse>;
  webhookKeyHistory(): Promise<NotifyWebhookKeyHistoryEntry[]>;
  /** Hub accounts; owner only (F12-03). */
  accounts(): Promise<AccountSummary[]>;
  /** Create an account online; returns its generated token and TOTP secret once (owner only). */
  createAccount(input: AccountCreateInput): Promise<AccountCreateResponse>;
  /** Change an account's name and/or role (owner only). */
  updateAccount(id: string, patch: AccountUpdateInput): Promise<AccountSummary>;
  /** Rotate an account's token; returns the new token once (owner only). */
  rotateAccountToken(id: string): Promise<AccountTokenResponse>;
  /** Enable/rotate/disable an account's TOTP (owner only). */
  setAccountTotp(id: string, action: AccountTotpAction): Promise<AccountTotpResponse>;
  /** Revoke an account's tokens; owner only. */
  revokeAccount(id: string): Promise<AccountSummary | undefined>;
  /** Consent records plus required/missing technologies for the active plan (F12-05). */
  consentStatus(): Promise<ConsentStatusResponse>;
  /** Record explicit consent; owner only. */
  grantConsent(input: GrantConsentInput): Promise<ConsentRecord>;
  /** Revoke a consent record; owner only. */
  revokeConsent(id: string): Promise<ConsentRecord>;
  /** Local diagnostics snapshot; owner only (F13-04). */
  opsDiagnostics(): Promise<OpsDiagnosticsResponse>;
  /** Local audit/alert log tail with server-side offset and keyword filter; owner only (F13-04). */
  opsLogs(kind: 'audit' | 'alerts', limit?: number, offset?: number, query?: string): Promise<OpsLogsResponse>;
  /** Prometheus exposition text for local diagnostics; owner only (F13-04). */
  opsMetrics(): Promise<string>;
  /** Recent in-memory HTTP request spans with server-side offset/keyword filter; owner only (F13-04). */
  opsTraces(limit?: number, offset?: number, query?: string): Promise<OpsTracesResponse>;
  /** Non-secret config backup with checksum; owner only (F13-05). */
  exportOpsBackup(): Promise<Record<string, unknown>>;
  /** Restore a config backup; owner only (F13-05). */
  restoreOpsBackup(backup: unknown): Promise<OpsRestoreSummary>;
}
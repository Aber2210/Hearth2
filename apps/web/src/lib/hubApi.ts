// Hub HTTP calls from the page (F8-06 replay, F7-02/03 notifications, F12-03/05 accounts & consents): bearer token
// plus the optional TOTP code. Local/LAN links call HTTP directly; relay links carry the same calls inside the
// end-to-end encrypted API tunnel, so auth, RBAC, validation and audit stay identical.

import {
  AccountCreateResponseSchema, AccountRevokeResponseSchema, AccountsResponseSchema, AccountTokenResponseSchema,
  AccountTotpResponseSchema, AccountUpdateResponseSchema, ConsentStatusResponseSchema, ConsentWriteResponseSchema,
  DrillReportClearResponseSchema, DrillReportDeleteResponseSchema, DrillReportListResponseSchema, DrillReportResponseSchema,
  NotifyCheckResponseSchema, NotifyDeadLetterRemoveResponseSchema, NotifyDeadLetterReplayResponseSchema, NotifyDeadLettersResponseSchema,
  NotifyPolicyHistoryResponseSchema, NotifyPolicyUpdateResponseSchema, NotifyStateResponseSchema,
  NotifyWebhookKeyHistoryResponseSchema, NotifyWebhookKeyInfoSchema, NotifyWebhookKeyRotateResponseSchema,
  OpsBackupResponseSchema, OpsDiagnosticsResponseSchema, OpsLogsResponseSchema, OpsRestoreResponseSchema,
  OpsTracesResponseSchema,
  ReplayFrameResponseSchema, ReplayRunsResponseSchema, ReplayVerifyResponseSchema,
  RuntimeAdaptationResponseSchema, RuntimeHistoryRemoveResponseSchema, SmartCommandResponseSchema, SmartHomeSnapshotSchema,
  type AccountCreateInput, type AccountCreateResponse, type AccountSummary, type AccountTokenResponse,
  type AccountTotpAction, type AccountTotpResponse, type AccountUpdateInput, type ApiTunnelAnswer, type ApiTunnelRequestInput,
  type ConsentStatusResponse, type GrantConsentInput,
  type DrillReportClearResponse, type DrillReportDeleteResponse, type DrillReportListResponse, type DrillReportResponse,
  type NotifyDeadLetterView, type NotifyPolicy, type NotifyPolicyHistoryEntry, type NotifyStateResponse,
  type NotifyWebhookKeyHistoryEntry, type NotifyWebhookKeyInfo, type NotifyWebhookKeyRotateResponse,
  type OpsDiagnosticsResponse, type OpsLogsResponse, type OpsRestoreSummary, type OpsTracesResponse,
  type ReplayFrameResponse, type ReplayRun, type ReplayVerifyResponse,
  type RuntimeAdaptationResponse, type RuntimeHistoryRemoveResponse, type SmartCommand, type SmartCommandResponse, type SmartHomeSnapshot, type SmartRule,
} from '@hearth/protocol';
import type { ConsentRecord } from '@hearth/spec';
import {
  drillReportCsvExportPath, type DrillReportHistoryFilter, type DrillReportTimeWindow,
} from './drillReport.ts';

export interface HubApiOptions {
  /** Base URL prefix for the hub (`?hub=` override or same origin). */
  base(): string;
  token(): string | undefined;
  code(): string | undefined;
  transport(): 'local' | 'relay';
  /** Run one /api call over the encrypted relay session when in remote mode. */
  tunnel(input: ApiTunnelRequestInput): Promise<ApiTunnelAnswer>;
}

export interface HubApi {
  replayRuns(): Promise<ReplayRun[]>;
  replayFrame(runId: string, t: number): Promise<ReplayFrameResponse>;
  /** Frame hash chain and rewrite anchor verification result (any authenticated role). */
  replayVerify(): Promise<ReplayVerifyResponse>;
  /** Latest ended drill evaluation report, or null when none ended yet (F14-02, any authenticated role). */
  drillReport(): Promise<DrillReportResponse>;
  /** Bounded history of ended drill evaluation reports, newest first (F14-02, any authenticated role). */
  drillReports(): Promise<DrillReportListResponse>;
  /** Filtered drill report history CSV text from the hub (F14-02 / WU-195, any authenticated role; WU-207). */
  drillReportsCsv(filter: DrillReportHistoryFilter, drill: string | null, window: DrillReportTimeWindow, query: string): Promise<string>;
  /** Clear all ended drill evaluation reports; owner only (F14-02 / WU-175). */
  clearDrillReports(): Promise<DrillReportClearResponse>;
  /** Delete one ended drill evaluation report by newest-first index; owner only (F14-02 / WU-190). */
  removeDrillReport(index: number): Promise<DrillReportDeleteResponse>;
  /** Runtime adaptation zone views and open advisories (F3-07, any authenticated role). */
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
  notifyState(): Promise<NotifyStateResponse>;
  updateNotifyPolicy(patch: Partial<NotifyPolicy>): Promise<NotifyPolicy>;
  checkNotifyEscalations(): Promise<number>;
  /** Exhausted webhook deliveries (dead letters) for this hub (any authenticated role); optional limit/offset paging. */
  deadLetters(options?: { limit?: number; offset?: number }): Promise<NotifyDeadLetterView[]>;
  /** Replay one dead-lettered webhook delivery; owner only. */
  replayDeadLetter(id: string): Promise<boolean>;
  /** Delete one dead-lettered webhook delivery without replaying it; owner only. */
  removeDeadLetter(id: string): Promise<void>;
  /** Recent valid notification policy updates from the audit journal (any authenticated role). */
  policyHistory(): Promise<NotifyPolicyHistoryEntry[]>;
  /** Metadata about the active webhook signing key (never the secret). */
  webhookKeyInfo(): Promise<NotifyWebhookKeyInfo>;
  /** Rotate the webhook signing key at runtime (owner only); returns metadata only. */
  rotateWebhookKey(secret: string, keyId?: string): Promise<NotifyWebhookKeyRotateResponse>;
  /** Recent webhook key rotation audit entries (metadata only, oldest first). */
  webhookKeyHistory(): Promise<NotifyWebhookKeyHistoryEntry[]>;
  /** Accounts known to the hub; owner only (F12-03). */
  accounts(): Promise<AccountSummary[]>;
  /** Create an account online; returns its generated token and TOTP secret once (owner only). */
  createAccount(input: AccountCreateInput): Promise<AccountCreateResponse>;
  /** Change an account's name and/or role (owner only). */
  updateAccount(id: string, patch: AccountUpdateInput): Promise<AccountSummary>;
  /** Rotate an account's token; returns the new token once (owner only). */
  rotateAccountToken(id: string): Promise<AccountTokenResponse>;
  /** Enable/rotate/disable an account's TOTP; enable/rotate returns the new secret once (owner only). */
  setAccountTotp(id: string, action: AccountTotpAction): Promise<AccountTotpResponse>;
  /** Revoke an account's tokens; owner only. Returns the updated summary when present. */
  revokeAccount(id: string): Promise<AccountSummary | undefined>;
  /** Required/missing consent technologies and every consent record (F12-05). */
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
  /** Recent in-memory HTTP request spans with server-side offset/keyword filter (oldest to newest); owner only (F13-04). */
  opsTraces(limit?: number, offset?: number, query?: string): Promise<OpsTracesResponse>;
  /** Non-secret config backup with checksum; owner only (F13-05). */
  exportOpsBackup(): Promise<Record<string, unknown>>;
  /** Restore a config backup; owner only (F13-05). */
  restoreOpsBackup(backup: unknown): Promise<OpsRestoreSummary>;
}

export function createHubApi(options: HubApiOptions): HubApi {
  const call = async (path: string, method: 'GET' | 'POST', body?: unknown): Promise<unknown> => {
    const token = options.token();
    const code = options.code();
    const hasCode = code !== undefined && code !== '';
    if (options.transport() === 'relay') {
      const answer = await options.tunnel({
        method, path,
        ...(token === undefined ? {} : { token }),
        ...(hasCode ? { code } : {}),
        ...(body === undefined ? {} : { body }),
      });
      if (answer.status < 200 || answer.status >= 300) {
        const info = answer.body !== null && typeof answer.body === 'object'
          ? (answer.body as { message?: unknown })
          : undefined;
        throw new Error(typeof info?.message === 'string' ? info.message : `请求失败（${answer.status}）`);
      }
      return answer.body;
    }
    const headers: Record<string, string> = {};
    if (token !== undefined) headers.authorization = `Bearer ${token}`;
    if (hasCode) headers['x-totp-code'] = code;
    if (body !== undefined) headers['content-type'] = 'application/json';
    const response = await fetch(`${options.base()}${path}`, {
      method, headers, cache: 'no-store',
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const answer = (await response.json().catch(() => ({}))) as { message?: unknown; error?: unknown };
    if (!response.ok) {
      throw new Error(typeof answer.message === 'string' ? answer.message : `请求失败（${response.status}）`);
    }
    return answer;
  };
  // Text responses (Prometheus metrics) are not JSON: direct HTTP reads the body as text, while the encrypted
  // tunnel's adapter wraps non-JSON success bodies as { message: text } because its frames carry JSON.
  const callText = async (path: string): Promise<string> => {
    const token = options.token();
    const code = options.code();
    const hasCode = code !== undefined && code !== '';
    if (options.transport() === 'relay') {
      const answer = await options.tunnel({
        method: 'GET', path,
        ...(token === undefined ? {} : { token }),
        ...(hasCode ? { code } : {}),
      });
      if (answer.status < 200 || answer.status >= 300) {
        const info = answer.body !== null && typeof answer.body === 'object'
          ? (answer.body as { message?: unknown })
          : undefined;
        throw new Error(typeof info?.message === 'string' ? info.message : `请求失败（${answer.status}）`);
      }
      if (typeof answer.body === 'string') return answer.body;
      if (answer.body !== null && typeof answer.body === 'object' && typeof (answer.body as { message?: unknown }).message === 'string') {
        return (answer.body as { message: string }).message;
      }
      throw new Error('网关 Prometheus 指标格式不正确');
    }
    const headers: Record<string, string> = {};
    if (token !== undefined) headers.authorization = `Bearer ${token}`;
    if (hasCode) headers['x-totp-code'] = code;
    const response = await fetch(`${options.base()}${path}`, { method: 'GET', headers, cache: 'no-store' });
    const text = await response.text();
    if (!response.ok) {
      let message: string | undefined;
      try {
        const info = JSON.parse(text) as { message?: unknown };
        if (typeof info.message === 'string') message = info.message;
      } catch {
        // Non-JSON error body: surface the HTTP status instead.
      }
      throw new Error(message ?? `请求失败（${response.status}）`);
    }
    return text;
  };
  return {
    async replayRuns() {
      const parsed = ReplayRunsResponseSchema.safeParse(await call('/api/replay/runs', 'GET'));
      if (!parsed.success) throw new Error('网关回放记录格式不正确');
      return parsed.data.runs;
    },
    async replayFrame(runId, t) {
      const parsed = ReplayFrameResponseSchema.safeParse(
        await call(`/api/replay?run=${encodeURIComponent(runId)}&t=${t}`, 'GET'),
      );
      if (!parsed.success) throw new Error('网关回放帧格式不正确');
      return parsed.data;
    },
    async replayVerify() {
      const parsed = ReplayVerifyResponseSchema.safeParse(await call('/api/replay/verify', 'GET'));
      if (!parsed.success) throw new Error('网关回放校验结果格式不正确');
      return parsed.data;
    },
    async drillReport() {
      const parsed = DrillReportResponseSchema.safeParse(await call('/api/drills/report', 'GET'));
      if (!parsed.success) throw new Error('网关演练评测报告格式不正确');
      return parsed.data;
    },
    async drillReports() {
      const parsed = DrillReportListResponseSchema.safeParse(await call('/api/drills/reports', 'GET'));
      if (!parsed.success) throw new Error('网关演练评测报告历史格式不正确');
      return parsed.data;
    },
    async drillReportsCsv(filter, drill, window, query) {
      return callText(drillReportCsvExportPath(filter, drill, window, query));
    },
    async clearDrillReports() {
      const parsed = DrillReportClearResponseSchema.safeParse(await call('/api/drills/reports/clear', 'POST', {}));
      if (!parsed.success) throw new Error('网关清除演练评测报告历史响应不正确');
      return parsed.data;
    },
    async removeDrillReport(index) {
      const parsed = DrillReportDeleteResponseSchema.safeParse(await call('/api/drills/reports/delete', 'POST', { index }));
      if (!parsed.success) throw new Error('网关删除演练评测报告历史响应不正确');
      return parsed.data;
    },
    async runtimeAdaptation() {
      const parsed = RuntimeAdaptationResponseSchema.safeParse(await call('/api/runtime/adaptation', 'GET'));
      if (!parsed.success) throw new Error('网关运行期自适配数据格式不正确');
      return parsed.data;
    },
    async clearRuntimeHistory() {
      const answer = await call('/api/runtime/adaptation/history/clear', 'POST', {});
      const ok = typeof answer === 'object' && answer !== null && (answer as { ok?: unknown }).ok === true;
      if (!ok) throw new Error('网关清除运行期历史响应不正确');
    },
    async removeRuntimeHistory(index) {
      const parsed = RuntimeHistoryRemoveResponseSchema.safeParse(await call('/api/runtime/adaptation/history/remove', 'POST', { index }));
      if (!parsed.success) throw new Error('网关删除运行期建议历史响应不正确');
      return parsed.data;
    },
    async smartHome() {
      const parsed = SmartHomeSnapshotSchema.safeParse(await call('/api/smarthome', 'GET'));
      if (!parsed.success) throw new Error('网关智能家居状态格式不正确');
      return parsed.data;
    },
    async resetSmartHome() {
      const parsed = SmartHomeSnapshotSchema.safeParse(await call('/api/smarthome/reset', 'POST', {}));
      if (!parsed.success) throw new Error('网关智能家居状态格式不正确');
      return parsed.data;
    },
    async updateSmartRules(rules) {
      const parsed = SmartHomeSnapshotSchema.safeParse(await call('/api/smarthome/rules', 'POST', { rules }));
      if (!parsed.success) throw new Error('网关智能家居规则响应格式不正确');
      return parsed.data;
    },
    async smartCommand(deviceId, command) {
      const parsed = SmartCommandResponseSchema.safeParse(
        await call('/api/smarthome/command', 'POST', { deviceId, command }),
      );
      if (!parsed.success) throw new Error('网关设备指令响应格式不正确');
      return parsed.data;
    },
    async notifyState() {
      const parsed = NotifyStateResponseSchema.safeParse(await call('/api/notifications', 'GET'));
      if (!parsed.success) throw new Error('网关通知状态格式不正确');
      return parsed.data;
    },
    async updateNotifyPolicy(patch) {
      const parsed = NotifyPolicyUpdateResponseSchema.safeParse(await call('/api/notifications/policy', 'POST', patch));
      if (!parsed.success) throw new Error('网关通知策略响应格式不正确');
      return parsed.data.policy;
    },
    async checkNotifyEscalations() {
      const parsed = NotifyCheckResponseSchema.safeParse(await call('/api/notifications/check', 'POST', {}));
      if (!parsed.success) throw new Error('网关升级检查响应格式不正确');
      return parsed.data.fired;
    },
    async deadLetters(options) {
      const query = new URLSearchParams();
      if (options?.limit !== undefined) query.set('limit', String(options.limit));
      if (options?.offset !== undefined) query.set('offset', String(options.offset));
      const suffix = query.toString();
      const parsed = NotifyDeadLettersResponseSchema.safeParse(
        await call(`/api/notifications/dead-letters${suffix === '' ? '' : `?${suffix}`}`, 'GET'),
      );
      if (!parsed.success) throw new Error('网关死信列表格式不正确');
      return parsed.data.deadLetters;
    },
    async replayDeadLetter(id) {
      const parsed = NotifyDeadLetterReplayResponseSchema.safeParse(
        await call(`/api/notifications/dead-letters/${encodeURIComponent(id)}/replay`, 'POST', {}),
      );
      if (!parsed.success) throw new Error('网关死信重放响应格式不正确');
      return parsed.data.delivered;
    },
    async removeDeadLetter(id) {
      const parsed = NotifyDeadLetterRemoveResponseSchema.safeParse(
        await call(`/api/notifications/dead-letters/${encodeURIComponent(id)}/remove`, 'POST', {}),
      );
      if (!parsed.success) throw new Error('网关死信删除响应格式不正确');
    },
    async policyHistory() {
      const parsed = NotifyPolicyHistoryResponseSchema.safeParse(
        await call('/api/notifications/policy/history', 'GET'),
      );
      if (!parsed.success) throw new Error('网关策略修改历史格式不正确');
      return parsed.data.history;
    },
    async webhookKeyInfo() {
      const parsed = NotifyWebhookKeyInfoSchema.safeParse(await call('/api/notifications/webhook-key', 'GET'));
      if (!parsed.success) throw new Error('网关 Webhook 密钥状态格式不正确');
      return parsed.data;
    },
    async rotateWebhookKey(secret, keyId) {
      const parsed = NotifyWebhookKeyRotateResponseSchema.safeParse(
        await call('/api/notifications/webhook-key/rotate', 'POST', {
          secret, ...(keyId === undefined || keyId === '' ? {} : { keyId }),
        }),
      );
      if (!parsed.success) throw new Error('网关 Webhook 密钥轮换响应格式不正确');
      return parsed.data;
    },
    async webhookKeyHistory() {
      const parsed = NotifyWebhookKeyHistoryResponseSchema.safeParse(
        await call('/api/notifications/webhook-key/history', 'GET'),
      );
      if (!parsed.success) throw new Error('网关 Webhook 密钥轮换历史格式不正确');
      return parsed.data.history;
    },
    async accounts() {
      const parsed = AccountsResponseSchema.safeParse(await call('/api/accounts', 'GET'));
      if (!parsed.success) throw new Error('网关账号列表格式不正确');
      return parsed.data.accounts;
    },
    async createAccount(input) {
      const parsed = AccountCreateResponseSchema.safeParse(await call('/api/accounts', 'POST', input));
      if (!parsed.success) throw new Error('网关新建账号响应格式不正确');
      return parsed.data;
    },
    async updateAccount(id, patch) {
      const parsed = AccountUpdateResponseSchema.safeParse(
        await call(`/api/accounts/${encodeURIComponent(id)}/update`, 'POST', patch),
      );
      if (!parsed.success) throw new Error('网关更新账号响应格式不正确');
      return parsed.data.account;
    },
    async rotateAccountToken(id) {
      const parsed = AccountTokenResponseSchema.safeParse(
        await call(`/api/accounts/${encodeURIComponent(id)}/token`, 'POST', {}),
      );
      if (!parsed.success) throw new Error('网关轮换令牌响应格式不正确');
      return parsed.data;
    },
    async setAccountTotp(id, action) {
      const parsed = AccountTotpResponseSchema.safeParse(
        await call(`/api/accounts/${encodeURIComponent(id)}/totp`, 'POST', { action }),
      );
      if (!parsed.success) throw new Error('网关动态验证码响应格式不正确');
      return parsed.data;
    },
    async revokeAccount(id) {
      const parsed = AccountRevokeResponseSchema.safeParse(
        await call(`/api/accounts/${encodeURIComponent(id)}/revoke`, 'POST', {}),
      );
      if (!parsed.success) throw new Error('网关吊销账号响应格式不正确');
      return parsed.data.account;
    },
    async consentStatus() {
      const parsed = ConsentStatusResponseSchema.safeParse(await call('/api/consents', 'GET'));
      if (!parsed.success) throw new Error('网关同意台账格式不正确');
      return parsed.data;
    },
    async grantConsent(input) {
      const parsed = ConsentWriteResponseSchema.safeParse(await call('/api/consents', 'POST', input));
      if (!parsed.success) throw new Error('网关同意登记响应格式不正确');
      return parsed.data.consent;
    },
    async revokeConsent(id) {
      const parsed = ConsentWriteResponseSchema.safeParse(
        await call(`/api/consents/${encodeURIComponent(id)}/revoke`, 'POST', {}),
      );
      if (!parsed.success) throw new Error('网关同意撤销响应格式不正确');
      return parsed.data.consent;
    },
    async opsDiagnostics() {
      const parsed = OpsDiagnosticsResponseSchema.safeParse(await call('/api/ops/diagnostics', 'GET'));
      if (!parsed.success) throw new Error('网关运维诊断格式不正确');
      return parsed.data;
    },
    async opsLogs(kind, limit, offset, query) {
      const params = new URLSearchParams({ kind });
      if (limit !== undefined) params.set('limit', String(limit));
      if (offset !== undefined && offset > 0) params.set('offset', String(offset));
      if (query !== undefined && query !== '') params.set('q', query);
      const parsed = OpsLogsResponseSchema.safeParse(await call(`/api/ops/logs?${params.toString()}`, 'GET'));
      if (!parsed.success) throw new Error('网关运维日志格式不正确');
      return parsed.data;
    },
    async opsMetrics() {
      const text = await callText('/api/ops/metrics');
      if (text.trim() === '') throw new Error('网关 Prometheus 指标格式不正确');
      return text;
    },
    async opsTraces(limit, offset, query) {
      const params = new URLSearchParams();
      if (limit !== undefined) params.set('limit', String(limit));
      if (offset !== undefined && offset > 0) params.set('offset', String(offset));
      if (query !== undefined && query !== '') params.set('q', query);
      const suffix = params.toString();
      const parsed = OpsTracesResponseSchema.safeParse(
        await call(`/api/ops/traces${suffix === '' ? '' : `?${suffix}`}`, 'GET'),
      );
      if (!parsed.success) throw new Error('网关运维链路格式不正确');
      return parsed.data;
    },
    async exportOpsBackup() {
      const parsed = OpsBackupResponseSchema.safeParse(await call('/api/ops/backup', 'GET'));
      if (!parsed.success) throw new Error('网关配置备份格式不正确');
      return parsed.data.backup;
    },
    async restoreOpsBackup(backup) {
      const parsed = OpsRestoreResponseSchema.safeParse(await call('/api/ops/backup/restore', 'POST', backup));
      if (!parsed.success) throw new Error('网关配置恢复响应格式不正确');
      return parsed.data.restored;
    },
  };
}
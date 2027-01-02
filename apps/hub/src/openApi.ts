// Open API catalog and OpenAPI 3.1 document builder (F15-03 / WU-153): one place listing every hub REST route
// with its auth/RBAC policy, request/response notes and query parameters. Served by GET /api/openapi.json to any
// authenticated role; the human-readable companion is docs/specs/open-api.md. No external dependencies.
import { OPS_RESPONSE_SCHEMAS } from './openApiOpsSchemas.ts'; import { SMART_HOME_RESPONSE_SCHEMAS } from './openApiSmartHomeSchemas.ts'; import { ALERT_RESPONSE_SCHEMAS } from './openApiAlertSchemas.ts'; import { RUNTIME_RESPONSE_SCHEMAS } from './openApiRuntimeSchemas.ts'; import { DRILL_RESPONSE_SCHEMAS } from './openApiDrillSchemas.ts'; import { ACCOUNT_RESPONSE_SCHEMAS } from './openApiAccountSchemas.ts';

export type ApiRouteAuth = 'public' | 'authenticated' | 'owner' | 'owner-or-caregiver';
export type ApiRouteMethod = 'GET' | 'POST';

export interface ApiRouteQuery {
  name: string;
  description: string;
  required?: boolean;
  schema?: Record<string, unknown>;
}

export interface ApiRouteDoc {
  method: ApiRouteMethod;
  path: string;
  tag: string;
  auth: ApiRouteAuth;
  summary: string;
  /** RBAC action checked with `allowed(role, action)`; POST actions also take the per-account write limit. */
  action?: string;
  /** Request body description; `requestSchema` names an entry in components.schemas. */
  request?: string;
  requestSchema?: string;
  query?: readonly ApiRouteQuery[];
  response: string;
  responseContentType?: 'application/json' | 'text/plain' | 'text/csv' | 'text/html';
  responseSchema?: string;
  notes?: string;
}

const d = (
  method: ApiRouteMethod,
  path: string,
  tag: string,
  auth: ApiRouteAuth,
  summary: string,
  extra: Partial<Omit<ApiRouteDoc, 'method' | 'path' | 'tag' | 'auth' | 'summary' | 'response'>> & { response: string },
): ApiRouteDoc => ({ method, path, tag, auth, summary, ...extra });

export const OPENAPI_VERSION = '3.1.0';
export const OPENAPI_TITLE = 'Hearth 网关开放 API';
export const OPENAPI_API_VERSION = '1.0.0';

const TAGS = [
  '认证', '状态', '告警', '演练', '运行期', '回放', '通知', '同意与留存', '账号', '运维', '智能家居', '元数据',
] as const;

export const API_ROUTE_DOCS: readonly ApiRouteDoc[] = [
  // 认证
  d('POST', '/api/session', '认证', 'public', '登录并创建会话（TOTP 账号第二因素）', {
    request: '登录请求：`{ token?, code? }`（也兼容 `?token=` 与 `?code=`）', requestSchema: 'SessionLogin',
    response: '`{ ok, session, role, accountId, expiresAt, at }`；无 TOTP 的旧口令直接返回会话', responseSchema: 'SessionResponse',
    notes: '受登录来源 IP 限流（默认 30 次/60 s，可配可关）。',
  }),
  // 状态
  d('GET', '/api/health', '状态', 'authenticated', '网关健康与当前模式/演练状态', {
    response: '`{ ok, startedAt, uptimeS, mode, drill }`',
  }),
  d('GET', '/api/scene', '状态', 'authenticated', '当前户型场景（`Scene`）', { response: '`Scene` JSON（字段见 `@hearth/spec` 的 scene schema）' }),
  d('GET', '/api/plan', '状态', 'authenticated', '当前布点方案（`Plan`）', { response: '`Plan` JSON' }),
  // 告警
  d('GET', '/api/alerts', '告警', 'authenticated', '全部告警记录（进行中优先，其后为最近关闭）', {
    response: '`AlertRecord[]` 数组', responseSchema: 'AlertRecordList',
  }),
  d('POST', '/api/alerts/ingest', '告警', 'owner', '注入外部/真实观察到的异常事件', {
    action: 'alerts.ingest',
    request: '`{ events: AnomalyEvent[] }`（1–50 条，`AnomalyEventSchema`）', requestSchema: 'AlertsIngest',
    response: '`{ ok: true, changed: number, alerts: AlertRecord[] }`', responseSchema: 'AlertsIngestResponse',
    notes: '隐私暂停模式下不处理并写 `privacy.ingest_blocked` 审计；成功写 `alerts.ingested` 审计。',
  }),
  d('POST', '/api/alerts/{id}/ack', '告警', 'owner-or-caregiver', '确认处置一条进行中的告警', {
    action: 'alert.ack',
    request: '`{ by?, note? }`', requestSchema: 'AlertAck',
    response: '`{ ok: true, alert: AlertRecord }`；不存在返回 404 `no_such_alert`', responseSchema: 'AlertAckResponse',
    notes: 'caregiver 唯一允许的写操作。',
  }),
  // 演练
  d('GET', '/api/drills', '演练', 'authenticated', '内置演练剧本列表与期望告警', { response: '`DrillSummary[]`（id/name/description/mode/durationS/expectAlert）', responseSchema: 'DrillSummaryList' }),
  d('GET', '/api/drills/report', '演练', 'authenticated', '最近一次已结束演练的评测报告', { response: '`{ at, report: DrillReport | null }`', responseSchema: 'DrillReportResponse' }),
  d('GET', '/api/drills/reports', '演练', 'authenticated', '最近已结束演练的评测报告历史列表', {
    response: '`{ at, reports: DrillReport[] }`（最近 20 条，最新在前；空历史为 `[]`）', responseSchema: 'DrillReportListResponse',
    notes: '只读，不写审计；历史持久化到网关 `dataDir/drill-report-history.json`（WU-171），重启后恢复，可由 `POST /api/drills/reports/clear` 清除。',
  }),
  d('POST', '/api/drills/reports/clear', '演练', 'owner', '清除演练评测报告历史（保留进行中轮次）', {
    action: 'drill.write',
    response: '`{ ok: true, cleared: number, at }`；历史已空时 `cleared: 0`', responseSchema: 'DrillReportClearResponse',
    notes: '写入 `drill.reports_cleared { cleared, by, role }` 审计；清空内存历史并原子写空历史文件（失败另写 `drill.report_history_write_failed` 不阻断）；进行中轮次不受影响。',
  }),
  d('POST', '/api/drills/reports/delete', '演练', 'owner', '按最新在前索引删除一条已结束演练的评测报告', { action: 'drill.write', request: '`{ index: number }`（最新在前，0 为最新一条，非负整数）', requestSchema: 'DrillReportDelete', response: '`{ ok: true, removed: DrillReport, remaining: number, at }`；非法 index 400 `bad_request`，越界 404 `no_such_report`', responseSchema: 'DrillReportDeleteResponse', notes: '写入 `drill.report_removed { index, drillId, endedAt, remaining, by, role }` 审计并原子写剩余历史；进行中轮次不受影响。' }),
  d('POST', '/api/drill', '演练', 'owner', '启动一个演练（隐私暂停时拒绝）', {
    action: 'drill.start',
    request: '`{ drillId: string, seed?: number(≥1 整数) }`', requestSchema: 'DrillStart',
    response: '`{ ok: true, drill: { id, seed, elapsedS } }`；未知剧本 404 `unknown_drill`，隐私暂停 409 `privacy_paused`', responseSchema: 'DrillStartResponse',
  }),
  d('GET', '/api/drills/reports.csv', '演练', 'authenticated', '导出已结束演练评测报告历史 CSV（最新在前，可筛选）', {
    query: [{ name: 'result', description: '结果筛选 `all`/`pass`/`fail`（默认 `all`）', schema: { type: 'string', enum: ['all', 'pass', 'fail'] } }, { name: 'drill', description: '演练 id（默认全部）', schema: { type: 'string' } }, { name: 'window', description: '时间范围 `all`/`24h`/`7d`（默认 `all`，以网关当前时刻为基准）', schema: { type: 'string', enum: ['all', '24h', '7d'] } }, { name: 'q', description: '关键词（空白分隔全词 AND，不区分大小写）', schema: { type: 'string' } }],
    responseContentType: 'text/csv', response: 'CSV 文本（16 列，RFC 4180 转义，CRLF 行尾，最新在前；不含逐告警明细）', notes: '只读，不写审计；空历史/无匹配仅返回表头行；参数非法 400 `bad_report_query`。',
  }),
  d('POST', '/api/drill/stop', '演练', 'owner', '停止当前演练并关闭进行中告警', {
    action: 'drill.stop',
    response: '`{ ok: true, drill: null }`', responseSchema: 'DrillStopResponse',
  }),
  // 运行期
  d('GET', '/api/runtime/adaptation', '运行期', 'authenticated', '运行期自适配分区视图、未清除建议、历史与点位地图', {
    response: '`RuntimeAdaptationResponse`（zones/advisories/history/map，见 `packages/protocol/src/runtime.ts`）', responseSchema: 'RuntimeAdaptationResponse',
    notes: '只读，不写审计。',
  }),
  d('POST', '/api/runtime/adaptation/history/clear', '运行期', 'owner', '清除运行期建议历史（保留已学基线与未清除建议）', {
    action: 'runtime.write',
    response: '`{ ok: true, at }`；运行期不可用时 503 `runtime_unavailable`', responseSchema: 'RuntimeHistoryClearResponse',
    notes: '写入 `runtime.history_cleared` 审计；成功时若启用运行期持久化会刷新快照文件。',
  }),
  d('POST', '/api/runtime/adaptation/history/remove', '运行期', 'owner', '按最新在前索引删除一条运行期建议历史（保留已学基线与未清除建议）', { action: 'runtime.write', request: '`{ index: number }`（0 为最新一条历史）', requestSchema: 'RuntimeHistoryRemove', response: '`{ ok: true, removed: RuntimeAdvisoryHistory, remaining, at }`；非法 index 400 `bad_request`，越界 404 `no_such_history`，运行期不可用 503 `runtime_unavailable`', responseSchema: 'RuntimeHistoryRemoveResponse', notes: '写入 `runtime.history_removed { index, advisoryId, zoneId, zoneName, raisedAt, cleared, remaining, by, role }` 审计；成功时若启用运行期持久化会刷新快照文件。' }),
  // 回放
  d('GET', '/api/replay/runs', '回放', 'authenticated', '已记录的演练运行列表', {
    response: '`{ at, runs: ReplayRun[] }`',
  }),
  d('GET', '/api/replay/verify', '回放', 'authenticated', '校验回放帧哈希链与重写锚点', {
    query: [{ name: 'archives', description: '为 `1` 时附带活动与归档目录审计（`archives` 字段）；`0`/省略仅校验活动分段', schema: { type: 'string', enum: ['0', '1'] } }],
    response: '`{ at, ...ReplayVerifyResponse, archives? }`（各运行帧/锚点校验状态；`archives=1` 时含离线目录审计收据）',
  }),
  d('GET', '/api/replay', '回放', 'authenticated', '读取一次运行在指定时刻或最后一帧的回放帧', {
    query: [
      { name: 'run', description: '回放运行 id（来自 `GET /api/replay/runs`）', required: true, schema: { type: 'string' } },
      { name: 't', description: '回放时间（秒，非负）；省略时取该运行最后一帧', schema: { type: 'number', minimum: 0 } },
    ],
    response: '`{ at, requestedT, actualT, frame: ReplayFrame }`；缺 run 400 `bad_replay`，未知 run 404 `unknown_run`',
    notes: '读取帧写入 `replay.viewed` 审计。',
  }),
  // 账号
  d('GET', '/api/accounts', '账号', 'owner', '列出全部账号（不返回令牌/密钥）', {
    action: 'accounts.read',
    response: '`{ accounts: AccountSummary[], at }`', responseSchema: 'AccountsResponse',
  }),
  d('POST', '/api/accounts', '账号', 'owner', '创建账号（可含令牌与 TOTP 密钥）', {
    action: 'accounts.write',
    request: '`AccountCreateInputSchema`：id/name/role/token?/totpSecret?',
    response: '`{ ok: true, account: AccountSummary, token, totpSecret?, at }`；令牌/TOTP 密钥仅返回一次', responseSchema: 'AccountCreateResponse',
  }),
  d('POST', '/api/accounts/{id}/update', '账号', 'owner', '修改账号名称或角色（拒绝降级最后一个 owner）', {
    action: 'accounts.write',
    request: '`AccountUpdateInputSchema`：`{ name?, role? }`（`packages/protocol/src/admin.ts`）',
    response: '`{ ok: true, account: AccountSummary, at }`；非法/最后 owner 返回 400', responseSchema: 'AccountUpdateResponse',
  }),
  d('POST', '/api/accounts/{id}/token', '账号', 'owner', '轮换账号令牌并断开其在线连接', {
    action: 'accounts.write',
    response: '`{ ok: true, account, token, at }`（新令牌仅返回一次）', responseSchema: 'AccountTokenResponse',
  }),
  d('POST', '/api/accounts/{id}/totp', '账号', 'owner', '启用/轮换/停用账号 TOTP', {
    action: 'accounts.write',
    request: '`AccountTotpInputSchema`：`{ action: enable | rotate | disable }`',
    response: '`{ ok: true, account, totpSecret?, at }`（启用/轮换时新密钥仅返回一次）', responseSchema: 'AccountTotpResponse',
  }),
  d('POST', '/api/accounts/{id}/revoke', '账号', 'owner', '吊销账号（拒绝吊销最后一个有效 owner）', {
    action: 'accounts.revoke',
    request: '`{ by? }`',
    response: '`{ ok: true, account, at }`；不存在 404 `no_such_account`，最后 owner 400 `last_owner`', responseSchema: 'AccountRevokeResponse',
  }),
  // 同意与留存
  d('GET', '/api/consents', '同意与留存', 'authenticated', '同意记录与当前方案的必需/缺失技术', {
    response: '`{ at, records, required, missing, gated }`；`gated` 为 true 表示方案所需有效同意未齐备（未登记、被撤回或到期），监测已暂停直到补齐',
  }),
  d('POST', '/api/consents', '同意与留存', 'owner', '登记一次显式同意', {
    action: 'consents.write',
    request: '`{ techIds: string[], grantedBy: string, expiresAt?, note? }`',
    response: '`{ ok: true, consent, at }`；参数不合法 400 `bad_consent`',
  }),
  d('POST', '/api/consents/{id}/revoke', '同意与留存', 'owner', '撤回一条同意记录', {
    action: 'consents.write',
    request: '`{ by? }`',
    response: '`{ ok: true, consent, at }`；不存在 404 `no_such_consent`',
  }),
  d('GET', '/api/retention', '同意与留存', 'authenticated', '当前留存策略、截止时间与锚点', {
    response: '`{ policy, at, cutoffs, anchors }`',
  }),
  d('POST', '/api/retention', '同意与留存', 'owner', '修改留存策略字段', {
    action: 'retention.write',
    request: '`{ eventDays?, auditDays?, tempPhotoMinutes? }`（均为数字）', requestSchema: 'RetentionPatch',
    response: '`{ ok: true, policy, at }`；非法 400 `bad_retention`',
  }),
  d('POST', '/api/retention/purge', '同意与留存', 'owner', '立即执行过期留存清理并写锚点', {
    action: 'retention.write',
    response: '`{ ok: true, ...PurgeSummary }`',
  }),
  // 通知
  d('GET', '/api/notifications', '通知', 'authenticated', '通知策略与最近投递记录', {
    response: '`{ at, policy: NotifyPolicy, deliveries: NotifyDelivery[] }`',
  }),
  d('GET', '/api/notifications/webhook-key', '通知', 'authenticated', '当前 Webhook 签名密钥元数据（绝不含密钥）', {
    response: '`{ at, ...NotifyWebhookKeyInfo }`',
  }),
  d('GET', '/api/notifications/webhook-key/history', '通知', 'authenticated', '最近 20 条 Webhook 密钥轮换审计摘要', {
    response: '`{ at, history: NotifyWebhookKeyHistoryEntry[] }`',
  }),
  d('POST', '/api/notifications/webhook-key/rotate', '通知', 'owner', '在线轮换 Webhook 签名密钥', {
    action: 'notifications.write',
    request: '`{ secret: string(非空), keyId?: string }`',
    response: '`{ ok: true, at, ...NotifyWebhookKeyInfo }`；非法 400 `bad_webhook_key`',
  }),
  d('GET', '/api/notifications/policy/history', '通知', 'authenticated', '最近 20 条通知策略修改历史', {
    response: '`{ at, history: NotifyPolicyHistoryEntry[] }`',
  }),
  d('GET', '/api/notifications/dead-letters', '通知', 'authenticated', '死信列表（分页，旧→新）', {
    query: [
      { name: 'limit', description: '每页条数 1–100（默认 100）', schema: { type: 'integer', minimum: 1, maximum: 100 } },
      { name: 'offset', description: '偏移量（非负整数，默认 0）', schema: { type: 'integer', minimum: 0 } },
    ],
    response: '`{ at, total, offset, limit, deadLetters: NotifyDeadLetterView[] }`；参数非法 400 `bad_dead_letter_query`',
  }),
  d('POST', '/api/notifications/dead-letters/{id}/replay', '通知', 'owner', '人工重放一条死信投递', {
    action: 'notifications.write',
    response: '`{ ok: true, at, delivered: boolean }`；不存在 404 `unknown_dead_letter`',
    notes: '受人工重放次数上限约束（默认 3 次）；达上限/策略拒绝时 `delivered:false` 并写 `blocked` 审计。',
  }),
  d('POST', '/api/notifications/dead-letters/{id}/remove', '通知', 'owner', '永久移除一条死信（不重放）', {
    action: 'notifications.write',
    response: '`{ ok: true, at }`；不存在 404 `unknown_dead_letter`',
  }),
  d('POST', '/api/notifications/policy', '通知', 'owner', '合并更新通知策略字段', {
    action: 'notifications.write',
    request: '`NotifyPolicy` 的部分字段（渠道、联系人、升级步骤、免打扰等）',
    response: '`{ ok: true, policy: NotifyPolicy, at }`；非法 400 `bad_notify_policy`',
  }),
  d('POST', '/api/notifications/check', '通知', 'owner', '立即执行到期升级通知检查', {
    action: 'notifications.write',
    response: '`{ ok: true, fired: number, at }`',
  }),
  // 运维
  d('GET', '/api/audit/verify', '运维', 'authenticated', '校验审计日志与告警日志哈希链', {
    response: '`{ ok: boolean, audit: boolean, alerts: boolean }`',
  }),
  d('GET', '/api/ops/metrics', '运维', 'owner', 'Prometheus 文本格式运维指标', {
    action: 'ops.read', responseContentType: 'text/plain', response: 'Prometheus exposition 文本（`text/plain; version=0.0.4`）',
  }),
  d('GET', '/api/ops/traces', '运维', 'owner', '最近的内存 HTTP 请求链路', {
    action: 'ops.read',
    query: [{ name: 'limit', description: '条数 1–100（默认 20）', schema: { type: 'integer', minimum: 1, maximum: 100 } }, { name: 'offset', description: '从最新一条起跳过的条数（非负整数，默认 0）', schema: { type: 'integer', minimum: 0 } }, { name: 'q', description: '关键词（忽略大小写包含匹配，最多 200 字符）', schema: { type: 'string', maxLength: 200 } }],
    response: '`{ ok: true, at, ...OpsTracesResponse }`（含 offset/limit/matched 与筛选后分页 spans）；参数非法 400 `bad_trace_query`', responseSchema: 'OpsTracesResponse',
  }),
  d('GET', '/api/ops/diagnostics', '运维', 'owner', '本地运维诊断快照', {
    action: 'ops.read', response: '`{ ok: true, ...OpsDiagnosticsResponse }`', responseSchema: 'OpsDiagnosticsResponse',
  }),
  d('GET', '/api/ops/logs', '运维', 'owner', '本地审计/告警日志尾部', {
    action: 'ops.read',
    query: [{ name: 'kind', description: '日志类型 `audit` 或 `alerts`（默认 audit）', schema: { type: 'string', enum: ['audit', 'alerts'] } }, { name: 'limit', description: '条数 1–500（默认 100）', schema: { type: 'integer', minimum: 1, maximum: 500 } }, { name: 'offset', description: '从最新一条起跳过的条数（非负整数，默认 0）', schema: { type: 'integer', minimum: 0 } }, { name: 'q', description: '关键词（忽略大小写包含匹配，最多 200 字符）', schema: { type: 'string', maxLength: 200 } }],
    response: '`{ ok: true, at, ...OpsLogsResponse }`（含 offset/limit/matched 与筛选后分页 lines）；参数非法 400 `bad_log_query`', responseSchema: 'OpsLogsResponse',
  }),
  d('GET', '/api/ops/backup', '运维', 'owner', '导出非敏感配置备份（含校验和）', {
    action: 'ops.read', response: '`{ ok: true, at, backup }`（写入审计）', responseSchema: 'OpsBackupResponse',
  }),
  d('POST', '/api/ops/backup/restore', '运维', 'owner', '导入配置备份并校验/应用', {
    action: 'ops.write',
    request: '配置备份对象（`exportConfig` 产物，含校验和；请求体上限 512 KiB）',
    response: '`{ ok: true, at, restored: OpsRestoreSummary }`；不合法 400 `bad_backup`', responseSchema: 'OpsRestoreResponse',
  }),
  // 智能家居
  d('GET', '/api/smarthome', '智能家居', 'authenticated', '智能家居设备状态、规则与最近执行（最新在前）', {
    response: '`SmartHomeSnapshot`（`{ at, driver: "virtual", devices, rules, executions }`）', responseSchema: 'SmartHomeSnapshot',
    notes: '只读，不写审计。',
  }),
  d('POST', '/api/smarthome/rules', '智能家居', 'owner', '整体替换智能家居联动规则', {
    action: 'smarthome.write',
    request: '`{ rules: SmartRule[] }`（最多 64 条，每规则 1–8 个动作；引用必须为已知兼容设备）', requestSchema: 'SmartRulesReplace',
    response: '最新 `SmartHomeSnapshot`；非法 400 `bad_smart_home_rules`', responseSchema: 'SmartHomeSnapshot',
    notes: '请求体上限 64 KiB；经远程中继隧道受 16 KiB 通用上限约束。',
  }),
  d('POST', '/api/smarthome/command', '智能家居', 'owner', '手动执行一条模拟设备指令', {
    action: 'smarthome.write',
    request: '`{ deviceId, command: on | off | open | close }`', requestSchema: 'SmartCommand',
    response: '`{ at, ok: true, device: SmartDevice }`；非法/未知设备/不兼容指令 400 `bad_smart_home_command`', responseSchema: 'SmartCommandResponse',
  }),
  d('POST', '/api/smarthome/reset', '智能家居', 'owner', '重置模拟设备状态并清空执行记录', {
    action: 'smarthome.write',
    response: '最新 `SmartHomeSnapshot`；设备 level 归 0、清 lastCommand/updatedAt 与 executions，规则与执行序号保留', responseSchema: 'SmartHomeSnapshot',
    notes: '同时清空进程内去重与冷却计时；写审计 `smarthome.state_reset` 并落盘；请求体忽略。',
  }),
  // 模式
  d('POST', '/api/mode', '状态', 'owner', '切换运行模式（隐私暂停时可能被锁）', {
    action: 'mode.set',
    request: '`{ mode: care | night | away | privacy }`', requestSchema: 'ModeSet',
    response: '`{ ok: true, mode }`；非法 400 `bad_mode`，物理开关锁定 409 `privacy_locked`，方案所需同意被撤回 409 `consent_required`',
  }),
  d('POST', '/api/privacy/switch', '状态', 'owner', '拨动物理隐私开关（仅网关本机回环、不经代理，供本机硬件适配器调用）', { action: 'privacy.switch', request: '`{ engaged: boolean }`', response: '`{ ok: true, engaged, mode }`；非本机回环 403 `loopback_only`，网关未配开关 404 `no_privacy_switch`' }),
  // 元数据
  d('GET', '/api/openapi.json', '元数据', 'authenticated', '本开放 API 的 OpenAPI 3.1.0 文档', {
    response: 'OpenAPI 3.1.0 文档（`openapi`, `info`, `servers`, `tags`, `paths`, `components`）',
    notes: '只读，不写审计；human-readable 对照见 `docs/specs/open-api.md`。',
  }),
  d('GET', '/api/docs', '元数据', 'authenticated', '开放 API 的 HTML 文档查看器（服务端渲染，无外部依赖）', { responseContentType: 'text/html', response: 'HTML 文档页（按标签分组列出全部路由、权限、动作、请求/响应与备注）', notes: '只读，不写审计；内容与 `GET /api/openapi.json` 同源；不含客户端脚本。' }),
];

const AUTH_LABEL: Record<ApiRouteAuth, string> = {
  public: '无需认证（仅登录路由）',
  authenticated: '任意已认证角色（owner / caregiver / guest）',
  owner: '仅 owner',
  'owner-or-caregiver': 'owner 或 caregiver',
};

const ERROR_CONTENT = {
  'application/json': {
    schema: { $ref: '#/components/schemas/Error' },
  },
};

const REQUEST_SCHEMAS: Record<string, Record<string, unknown>> = {
  SessionLogin: {
    type: 'object',
    properties: {
      token: { type: 'string', description: '账号令牌或旧口令' },
      code: { type: 'string', description: 'TOTP 第二因素码（6 位）' },
    },
    additionalProperties: false,
  },
  SessionResponse: {
    type: 'object',
    required: ['ok', 'role', 'accountId', 'expiresAt', 'at'],
    properties: {
      ok: { type: 'boolean' },
      session: { type: ['string', 'null'] },
      role: { type: 'string', enum: ['owner', 'caregiver', 'guest'] },
      accountId: { type: ['string', 'null'] },
      expiresAt: { type: ['string', 'null'] },
      at: { type: 'string' },
    },
  },
  AlertsIngest: {
    type: 'object',
    required: ['events'],
    properties: {
      events: {
        type: 'array', minItems: 1, maxItems: 50,
        items: { type: 'object', additionalProperties: true, description: 'AnomalyEvent（见 packages/protocol/src/messages.ts）' },
      },
    },
  },
  AlertAck: {
    type: 'object',
    properties: { by: { type: 'string' }, note: { type: 'string' } },
  },
  DrillStart: { type: 'object', required: ['drillId'], properties: { drillId: { type: 'string' }, seed: { type: 'integer', minimum: 1 } } },
  DrillReportDelete: { type: 'object', required: ['index'], properties: { index: { type: 'integer', minimum: 0 } }, additionalProperties: false },
  RuntimeHistoryRemove: { type: 'object', required: ['index'], properties: { index: { type: 'integer', minimum: 0 } }, additionalProperties: false },
  RetentionPatch: {
    type: 'object',
    properties: {
      eventDays: { type: 'number' },
      auditDays: { type: 'number' },
      tempPhotoMinutes: { type: 'number' },
    },
  },
  SmartRulesReplace: {
    type: 'object',
    required: ['rules'],
    properties: {
      rules: {
        type: 'array', maxItems: 64,
        items: { type: 'object', additionalProperties: true, description: 'SmartRule（见 packages/protocol/src/smartHome.ts）' },
      },
    },
  },
  SmartCommand: {
    type: 'object',
    required: ['deviceId', 'command'],
    properties: {
      deviceId: { type: 'string' },
      command: { type: 'string', enum: ['on', 'off', 'open', 'close'] },
    },
  },
  ModeSet: {
    type: 'object',
    required: ['mode'],
    properties: { mode: { type: 'string', enum: ['care', 'night', 'away', 'privacy'] } },
  },
  Error: {
    type: 'object',
    required: ['error', 'message'],
    properties: { error: { type: 'string' }, message: { type: 'string' } },
  },
};

const segment = (part: string): string =>
  part.replace(/[{}]/g, '').split(/[^A-Za-z0-9]+/).filter((word) => word !== '')
    .map((word) => `${word.charAt(0).toUpperCase()}${word.slice(1)}`).join('');

export function operationIdOf(route: ApiRouteDoc): string {
  const rest = route.path.split('/').filter((part) => part !== '' && part !== 'api').map(segment).join('');
  return `${route.method.toLowerCase()}${rest}`;
}

const parametersOf = (route: ApiRouteDoc): Record<string, unknown>[] => {
  const parameters: Record<string, unknown>[] = [];
  for (const match of route.path.matchAll(/\{([^}]+)\}/g)) {
    parameters.push({
      name: match[1], in: 'path', required: true, schema: { type: 'string' },
      description: '路径参数（URL 编码）',
    });
  }
  for (const query of route.query ?? []) {
    parameters.push({
      name: query.name, in: 'query', required: query.required === true, description: query.description,
      ...(query.schema === undefined ? {} : { schema: query.schema }),
    });
  }
  return parameters;
};

function operationOf(route: ApiRouteDoc): Record<string, unknown> {
  const description = [
    route.summary,
    `权限：${AUTH_LABEL[route.auth]}。`,
    ...(route.action === undefined ? [] : [`RBAC 动作：${route.action}。`]),
    ...(route.method === 'POST' && route.auth !== 'public' ? ['写操作在 RBAC 通过后计入每账号写限流（默认 120 次/60 s，可配可关）。'] : []),
    ...(route.notes === undefined ? [] : [route.notes]),
  ].join(' ');
  const parameters = parametersOf(route);
  const body = route.request === undefined ? undefined : {
    required: false,
    description: route.request,
    content: {
      'application/json': {
        schema: route.requestSchema === undefined
          ? { type: 'object', additionalProperties: true }
          : { $ref: `#/components/schemas/${route.requestSchema}` },
      },
    },
  };
  const contentType = route.responseContentType ?? 'application/json';
  const okContent = contentType === 'application/json'
    ? { 'application/json': { schema: route.responseSchema === undefined
      ? { type: 'object', additionalProperties: true } : { $ref: `#/components/schemas/${route.responseSchema}` } } }
    : { [contentType]: { schema: { type: 'string' } } };
  const responses: Record<string, unknown> = {
    '200': { description: route.response, content: okContent },
  };
  if (route.auth !== 'public') {
    responses['401'] = { description: '未认证或令牌/TOTP 无效', content: ERROR_CONTENT };
  }
  if (route.auth === 'owner' || route.auth === 'owner-or-caregiver') {
    responses['403'] = { description: '权限不足（角色不允许该动作）', content: ERROR_CONTENT };
  }
  responses.default = { description: '其他错误（400/404/409/429/500 等）', content: ERROR_CONTENT };
  return {
    operationId: operationIdOf(route),
    tags: [route.tag],
    summary: route.summary,
    description,
    ...(route.auth === 'public' ? { security: [] } : {}),
    'x-hearth-auth': route.auth,
    ...(route.action === undefined ? {} : { 'x-hearth-action': route.action }),
    ...(parameters.length === 0 ? {} : { parameters }),
    ...(body === undefined ? {} : { requestBody: body }),
    responses,
  };
}

/** Build the OpenAPI 3.1.0 document; `origin` becomes the server URL (defaults to the current origin `/`). */
export function buildOpenApiDocument(origin?: string): Record<string, unknown> {
  const paths: Record<string, Record<string, unknown>> = {};
  for (const route of API_ROUTE_DOCS) {
    const item = paths[route.path] ?? (paths[route.path] = {});
    item[route.method.toLowerCase()] = operationOf(route);
  }
  const schemas: Record<string, unknown> = {};
  for (const table of [REQUEST_SCHEMAS, OPS_RESPONSE_SCHEMAS, SMART_HOME_RESPONSE_SCHEMAS, ALERT_RESPONSE_SCHEMAS, RUNTIME_RESPONSE_SCHEMAS, DRILL_RESPONSE_SCHEMAS, ACCOUNT_RESPONSE_SCHEMAS]) { for (const [name, schema] of Object.entries(table)) schemas[name] = schema; }
  return {
    openapi: OPENAPI_VERSION,
    info: {
      title: OPENAPI_TITLE,
      version: OPENAPI_API_VERSION,
      description: [
        'Hearth（安巢）本地优先网关的开放 REST API 文档。',
        '除登录路由 POST /api/session 外，所有 /api/* 接口都要求认证令牌（`Authorization: Bearer <token>`，兼容 `?token=`）；',
        '开启 TOTP 的账号还需以 `x-totp-code` 头或 `?code=` 提供第二因素码。',
        '写操作经 RBAC（`x-hearth-action`）与每账号写限流（默认 120 次/60 s，可配可关）；',
        '请求与响应均为 UTF-8 JSON（Prometheus 指标为 text/plain），错误统一为 `{ error, message }`。',
        '远程中继模式下同一接口经端到端加密隧道转发（通用请求体上限 16 KiB）。',
      ].join(''),
    },
    servers: [{ url: origin ?? '/', description: 'Hearth 网关（本地/LAN、TLS 或经中继隧道）' }],
    tags: TAGS.map((name) => ({ name })),
    security: [{ bearerAuth: [] }],
    paths,
    components: {
      securitySchemes: {
        bearerAuth: {
          type: 'http', scheme: 'bearer', description: '`Authorization: Bearer <会话令牌或账号令牌>`（兼容 `?token=` 查询参数）',
        },
        totpHeader: {
          type: 'apiKey', in: 'header', name: 'x-totp-code',
          description: '可选：开启 TOTP 的账号需同时提供第二因素码（也支持 `?code=` 查询参数）',
        },
      },
      schemas,
    },
  };
}

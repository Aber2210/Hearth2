// @hearth/protocol — what the hub and its clients say to each other (F8-01). Browser-safe.
// Public entry: other packages import from '@hearth/protocol' only.
export {
  PROTOCOL_VERSION, ROLES, Role, AlertRecordSchema, AlertStatus, AnomalyEventSchema, ClientMessageSchema, DrillStatusSchema,
  DrillSummarySchema, HubMessageSchema, SnapshotSchema, TrackState, TrackViewSchema,
} from './messages.ts';
export { AlertSnapshotSchema, AlertSnapshotTrackSchema, VitalTrendSeriesSchema } from './messages.ts';
export { encode, parseClientMessage, parseHubMessage, parseJson, toWireTrack } from './messages.ts';
export type { AlertRecord, AlertSnapshot, ClientMessage, DrillStatus, DrillSummary, HubMessage, Parsed, Snapshot, VitalTrendSeries } from './messages.ts';
export {
  DrillReportAlertSchema, DrillReportClearResponseSchema, DrillReportDeleteInputSchema, DrillReportDeleteResponseSchema,
  DrillReportListResponseSchema, DrillReportResponseSchema, DrillReportSchema,
} from './drillReport.ts';
export type {
  DrillReport, DrillReportAlert, DrillReportClearResponse, DrillReportDeleteInput, DrillReportDeleteResponse,
  DrillReportListResponse, DrillReportResponse,
} from './drillReport.ts';
export {
  ReplayAnchorSummarySchema, ReplayFrameResponseSchema, ReplayFrameSchema, ReplayRunSchema, ReplayRunsResponseSchema,
  ReplayArchiveAuditSchema, ReplayAuditArchiveSchema, ReplayAuditRunSchema,
  ReplayVerifyResponseSchema, ReplayVerifyRunSchema, replaySnapshot,
} from './replay.ts';
export type {
  ReplayAnchorSummary, ReplayArchiveAudit, ReplayAuditArchive, ReplayAuditRun, ReplayFrame, ReplayFrameResponse, ReplayRun,
  ReplayRunsResponse, ReplayVerifyResponse, ReplayVerifyRun,
} from './replay.ts';
export {
  acceptRelayHandshake, base64UrlToBytes, bytesToBase64Url, createRelayHandshake, deriveE2eKey, exportE2ePublicKey,
  generateE2eKeyPair, importE2ePublicKey, openE2eMessage, parseRelayClientMessage, parseRelayHubMessage,
  RELAY_HANDSHAKE_VERSION, RelayAcceptBodySchema, RelayAcceptSchema, RelayAcceptV2Schema, RelayClientSchema,
  RelayCloseSchema, RelayHelloSchema, RelayHubSchema, RelaySealedSchema, sealE2eMessage,
} from './e2e.ts';
export type {
  E2eKey, E2eKeyPair, E2eKeyPurpose, RelayAcceptBody, RelayAcceptResult, RelayClientMessage, RelayHandshake,
  RelayHubMessage, SealedEnvelope,
} from './e2e.ts';
export {
  channelsForSeverity, contactForEscalation, DEFAULT_NOTIFY_POLICY, isQuietMinute, NOTIFY_CHANNEL_KINDS,
  NotifyChannelKindSchema, NotifyChannelSchema, NotifyCheckResponseSchema, NotifyContactSchema, NotifyDeliveryOutcomeSchema,
  NotifyDeadLetterRemoveResponseSchema, NotifyDeadLetterReplayResponseSchema, NotifyDeadLettersResponseSchema, NotifyDeadLetterViewSchema,
  NotifyDeliverySchema, NotifyEscalationStepSchema, NotifyPolicySchema, NotifyPolicyUpdateResponseSchema,
  NotifyPolicyHistoryEntrySchema, NotifyPolicyHistoryResponseSchema, NotifyQuietHoursSchema, NotifyStateResponseSchema,
  NotifyWebhookKeyHistoryEntrySchema, NotifyWebhookKeyHistoryResponseSchema,
  NotifyWebhookKeyInfoSchema, NotifyWebhookKeyRotateResponseSchema, severityRank, SeveritySchema,
} from './notify.ts';
export type {
  NotifyChannel, NotifyChannelKind, NotifyCheckResponse, NotifyContact, NotifyDeadLetterRemoveResponse,
  NotifyDeadLetterReplayResponse, NotifyDeadLettersResponse, NotifyDeadLetterView, NotifyDelivery, NotifyDeliveryOutcome,
  NotifyEscalationStep, NotifyPolicy, NotifyPolicyHistoryEntry, NotifyPolicyHistoryResponse, NotifyPolicyUpdateResponse,
  NotifyQuietHours, NotifySeverity, NotifyStateResponse, NotifyWebhookKeyHistoryEntry,
  NotifyWebhookKeyHistoryResponse, NotifyWebhookKeyInfo, NotifyWebhookKeyRotateResponse,
} from './notify.ts';
export {
  ApiTunnelMethods, ApiTunnelRequestSchema, ApiTunnelResponseSchema, parseApiTunnelMessage,
} from './apiTunnel.ts';
export type {
  ApiTunnelAnswer, ApiTunnelRequest, ApiTunnelRequestInput, ApiTunnelResponse,
} from './apiTunnel.ts';
export {
  AccountCreateInputSchema, AccountCreateResponseSchema, AccountRevokeResponseSchema, AccountsResponseSchema,
  AccountSummarySchema, AccountTokenResponseSchema, AccountTotpInputSchema, AccountTotpResponseSchema,
  AccountUpdateInputSchema, AccountUpdateResponseSchema, ConsentStatusResponseSchema,
  ConsentWriteResponseSchema, GrantConsentInputSchema,
} from './admin.ts';
export type {
  AccountCreateInput, AccountCreateResponse, AccountRevokeResponse, AccountsResponse, AccountSummary,
  AccountTokenResponse, AccountTotpAction, AccountTotpInput, AccountTotpResponse, AccountUpdateInput, AccountUpdateResponse,
  ConsentStatusResponse, ConsentWriteResponse, GrantConsentInput,
} from './admin.ts';
export {
  OpsBackupResponseSchema, OpsCheckSchema, OpsDiagnosticsResponseSchema, OpsLogLineSchema, OpsLogsResponseSchema,
  OpsRestoreResponseSchema, OpsRestoreSummarySchema, OpsRetentionSchema, OpsTraceSpanSchema, OpsTracesResponseSchema,
  WatchdogSnapshotSchema,
} from './ops.ts';
export type {
  OpsBackupResponse, OpsCheck, OpsDiagnosticsResponse, OpsLogLine, OpsLogsResponse, OpsRestoreResponse,
  OpsRestoreSummary, OpsRetention, OpsTraceSpan, OpsTracesResponse, WatchdogSnapshot,
} from './ops.ts';
export {
  RuntimeAdaptationResponseSchema, RuntimeAdvisoryHistorySchema, RuntimeAdvisorySchema, RuntimeHistoryRemoveInputSchema,
  RuntimeHistoryRemoveResponseSchema, RuntimeMapRoomSchema, RuntimeMapSchema, RuntimeSuggestionSchema, RuntimeZoneViewSchema,
} from './runtime.ts';
export type {
  RuntimeAdaptationResponse, RuntimeAdvisoryHistoryRecord, RuntimeAdvisoryRecord, RuntimeHistoryRemoveInput,
  RuntimeHistoryRemoveResponse, RuntimeMapRecord, RuntimeMapRoomRecord, RuntimeSuggestionRecord, RuntimeZoneRecord,
} from './runtime.ts';
export {
  SMART_COMMANDS, SMART_DEVICE_KINDS, SMART_TRIGGER_TYPES, SmartCommandInputSchema, SmartCommandResponseSchema,
  SmartCommandSchema, SmartDeviceConfigSchema, SmartDeviceKindSchema, SmartDeviceSchema, SmartExecutionSchema,
  SmartHomeSnapshotSchema, SmartRuleActionSchema, SmartRuleSchema, SmartRuleTriggerSchema,
  SmartRulesReplaceInputSchema,
} from './smartHome.ts';
export type {
  SmartCommand, SmartCommandInput, SmartCommandResponse, SmartDevice, SmartDeviceConfig, SmartDeviceKind,
  SmartExecution, SmartHomeSnapshot, SmartRule, SmartRuleAction, SmartRulesReplaceInput, SmartRuleTrigger,
  SmartTriggerType,
} from './smartHome.ts';
export type { AnomalyEvent, TrackView } from '@hearth/fusion';

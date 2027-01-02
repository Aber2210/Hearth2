// Replay helpers (F8-06): turn a recorded frame into a drawable snapshot, clamp scrubbed time to a run, and
// format the timeline label. Pure, browser-safe, unit-tested without React.

import {
  ReplayFrameSchema, replaySnapshot, type NotifyDelivery, type NotifyPolicy, type ReplayFrame, type ReplayVerifyResponse, type Snapshot,
} from '@hearth/protocol';

export const REPLAY_STEP_S = 0.1;

export interface ReplayVerifyView {
  ok: boolean;
  text: string;
}

const VERIFY_REASON_LABEL: Record<NonNullable<ReplayVerifyResponse['runs'][number]['reason']>, string> = {
  missing_hash: '缺少哈希',
  broken_link: '链断开',
  bad_hash: '哈希不符',
};

/** Summarize a hub replay verification result into a Chinese status line (F8-06). */
export function describeReplayVerify(result: ReplayVerifyResponse): ReplayVerifyView {
  const badRuns = result.runs.filter((run) => !run.ok);
  const legacy = result.runs.reduce((sum, run) => sum + run.legacy, 0);
  const ignored = result.ignoredLines ?? 0;
  const ignoredNote = ignored > 0 ? `；已忽略 ${ignored} 行无法解析或不合法记录（可能为截断/损坏）` : '';
  const signed = result.anchors.signed ?? result.anchors.count;
  const signNote = `${result.anchors.hmac === true ? `，HMAC 签名 ${signed} 条` : ''}${result.anchors.ed25519 === true ? `，Ed25519 签名 ${signed} 条` : ''}`;
  const anchors = result.anchors.count === 0
    ? '无重写锚点'
    : `重写锚点 ${result.anchors.count} 条${result.anchors.valid ? `（链有效${signNote}）` : '（链损坏）'}`;
  if (result.ok && result.anchors.valid && badRuns.length === 0) {
    const legacyNote = legacy > 0 ? `，旧格式无哈希帧 ${legacy} 帧` : '';
    return { ok: true, text: `回放链校验通过：${result.runs.length} 个回放，${anchors}${legacyNote}${ignoredNote}。` };
  }
  const parts: string[] = [];
  if (badRuns.length > 0) {
    const details = badRuns
      .slice(0, 3)
      .map((run) => {
        const reason = run.reason === undefined ? '校验失败' : VERIFY_REASON_LABEL[run.reason];
        const at = run.brokenAt === undefined ? '' : `@第${run.brokenAt + 1}帧`;
        return `${run.runId}:${reason}${at}`;
      })
      .join('、');
    parts.push(`${badRuns.length} 个回放链异常（${details}${badRuns.length > 3 ? ' 等' : ''}）`);
  }
  if (!result.anchors.valid) parts.push('重写锚点链损坏');
  if (parts.length === 0) parts.push('网关报告校验未通过');
  const anchorNote = result.anchors.valid && (badRuns.length > 0 || result.anchors.count > 0) ? `；${anchors}` : '';
  return { ok: false, text: `回放链校验失败：${parts.join('；')}${anchorNote}${ignoredNote}。` };
}

/** Clamp a requested replay time into [0, durationS], snapped to the 0.1 s frame step. */
export function clampReplayT(t: number, durationS: number): number {
  const max = Number.isFinite(durationS) && durationS > 0 ? durationS : 0;
  if (!Number.isFinite(t)) return 0;
  const clamped = Math.min(Math.max(t, 0), max);
  return Math.round(clamped * 10) / 10;
}

/** mm:ss.s for the scrubber label, e.g. 6 -> 00:06.0, 75.34 -> 01:15.3. */
export function formatReplayTime(t: number): string {
  const safe = Number.isFinite(t) && t > 0 ? t : 0;
  const tenths = Math.round(safe * 10);
  const minutes = Math.floor(tenths / 600);
  const seconds = (tenths % 600) / 10;
  return `${String(minutes).padStart(2, '0')}:${seconds.toFixed(1).padStart(4, '0')}`;
}

/** The snapshot to draw while scrubbing: same shape as a live state message. */
export function toReplaySnapshot(frame: ReplayFrame): Snapshot {
  return replaySnapshot(frame);
}

/** Parse a replay frame that came off the wire; throws on malformed data instead of trusting it. */
export function parseReplayFrame(text: string): ReplayFrame {
  return ReplayFrameSchema.parse(JSON.parse(text) as unknown);
}

/** Deliveries to show: the replay frame's snapshot while scrubbing, otherwise the live delivery list. */
export function shownDeliveries(replay: ReplayFrame | null, live: readonly NotifyDelivery[]): readonly NotifyDelivery[] {
  return replay === null ? live : replay.deliveries;
}

/** Notification policy to show: the replay frame's snapshot while scrubbing, otherwise the live policy. */
export function shownPolicy(replay: ReplayFrame | null, live: NotifyPolicy | undefined): NotifyPolicy | undefined {
  return replay === null ? live : replay.notifyPolicy;
}

export const REPLAY_VERIFY_REPORT_FILE = 'replay-verify-report.json';

export interface ReplayVerifyReport {
  format: 'hearth-replay-verify';
  version: 1;
  verify: ReplayVerifyResponse;
}

/** Deterministic JSON report of the hub's replay chain/anchor verification result (WU-089 limit / WU-208). */
export function serializeReplayVerifyReport(verify: ReplayVerifyResponse): string {
  const report: ReplayVerifyReport = { format: 'hearth-replay-verify', version: 1, verify };
  return JSON.stringify(report, null, 2);
}

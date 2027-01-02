// Offline replay audit (WU-116): verify a copied replay.jsonl + replay-anchors.jsonl without a running hub, and
// compare against a previously exported receipt so truncation, rewrites, extra runs or anchor edits are detected.
// The receipt holds hashes and counts only (never frames or secrets) and can be kept off the device.

import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { ReplayFrameSchema, type ReplayFrame } from '@hearth/protocol';
import {
  REPLAY_ANCHORS_FILE, REPLAY_CHAIN_GENESIS, activeSeedOf, archivesPrunedByAnchors, parseReplayArchiveIndex, pruneAnchorProblems,
  readArchiveText, readReplayAnchors, verifyRun, type ReplayAnchorRecord,
} from './replayChain.ts';

export interface ReplayAuditAnchors {
  count: number;
  valid: boolean;
  head?: string;
  signed: number;
  hmac: boolean;
  /** True when an Ed25519 public key was used to verify anchor signatures (WU-140). */
  ed25519?: boolean;
  /** Signature kinds present among anchors; optional for older receipts (WU-140). */
  signatures?: ('hmac-sha256' | 'ed25519')[];
}

export interface ReplayAuditRun {
  runId: string;
  ok: boolean;
  frames: number;
  hashed: number;
  legacy: number;
  brokenAt?: number;
  reason?: 'missing_hash' | 'broken_link' | 'bad_hash';
  /** Chain hash of the last frame in the run, when it carries one. */
  head?: string;
}

export interface ReplayAuditArchive {
  file: string;
  /** Anchor hash seeding this archive segment's frames, when a matching archive anchor exists. */
  anchor?: string;
  ok: boolean;
  frames: number;
  /** True when an archive anchor names this file but the file is missing on disk. */
  missing?: boolean;
}

export interface ReplayAuditReceipt {
  format: 1;
  generatedAt: string;
  ok: boolean;
  frames: number;
  ignoredLines: number;
  anchors: ReplayAuditAnchors;
  /** Archive segments oldest first (WU-127); empty for logs without rollover. */
  archives: ReplayAuditArchive[];
  runs: ReplayAuditRun[];
}

export interface AuditReplayOptions {
  dir: string;
  anchorKey?: string;
  /** Optional Ed25519 SPKI PEM public key for verifying Ed25519-signed anchors (WU-140). */
  anchorPublicKey?: string;
  /** HMAC key used before a rotation; anchors it signed stay verifiable (WU-278). */
  previousAnchorKey?: string;
  /** Ed25519 SPKI PEM public key used before a rotation (WU-278). */
  previousAnchorPublicKey?: string;
  /** Optional upper bound (ms) on anchor.at accepted under a previous key (WU-285). */
  previousAnchorKeyMaxAtMs?: number;
  now?: () => string;
}

export interface ReplayAuditComparison {
  ok: boolean;
  differences: string[];
}

export const normalizeReplayAnchorKey = (value: string | undefined): string | undefined =>
  value !== undefined && value.length > 0 ? value : undefined;

const isCount = (value: unknown): value is number => typeof value === 'number' && Number.isInteger(value) && value >= 0;
const isHash = (value: unknown): value is string => typeof value === 'string' && /^[0-9a-f]{64}$/.test(value);
const runOrder = (runId: string): number => {
  const match = /^run-(\d+)$/.exec(runId);
  return match ? Number(match[1]) : Number.MAX_SAFE_INTEGER;
};

/** Audit replay files in `dir` (active replay.jsonl plus replay-archive-*.jsonl); missing files count as empty, corrupt lines are counted. */
export function auditReplayDir(options: AuditReplayOptions): ReplayAuditReceipt {
  const key = normalizeReplayAnchorKey(options.anchorKey);
  const publicKey = normalizeReplayAnchorKey(options.anchorPublicKey);
  const previousKey = normalizeReplayAnchorKey(options.previousAnchorKey);
  const previousPublicKey = normalizeReplayAnchorKey(options.previousAnchorPublicKey);
  const anchorState = readReplayAnchors(
    join(options.dir, REPLAY_ANCHORS_FILE), key, publicKey, previousKey, previousPublicKey,
    { ...(options.previousAnchorKeyMaxAtMs === undefined ? {} : { previousKeyMaxAtMs: options.previousAnchorKeyMaxAtMs }) },
  );
  const anchorHead = anchorState.anchors.at(-1)?.hash;
  // Signed anchors cannot be authenticated without the matching key; fail closed instead of ignoring signatures.
  const signedWithoutKey = key === undefined && publicKey === undefined && previousKey === undefined && previousPublicKey === undefined
    && anchorState.signed > 0;
  const anchorsValid = anchorState.valid && !signedWithoutKey && pruneAnchorProblems(anchorState.anchors).length === 0;
  const signatureKinds = new Set<'hmac-sha256' | 'ed25519'>();
  for (const anchor of anchorState.anchors) {
    if (anchor.signature === undefined) continue;
    signatureKinds.add(anchor.signatureAlg === 'ed25519' ? 'ed25519' : 'hmac-sha256');
  }
  const signatures = (['hmac-sha256', 'ed25519'] as const).filter((kind) => signatureKinds.has(kind));
  const anchors: ReplayAuditAnchors = {
    count: anchorState.anchors.length,
    valid: anchorsValid,
    ...(anchorHead === undefined ? {} : { head: anchorHead }),
    signed: anchorState.signed,
    hmac: key !== undefined,
    ...(publicKey === undefined ? {} : { ed25519: true }),
    ...(signatures.length === 0 ? {} : { signatures }),
  };
  const archiveAnchors = new Map<string, ReplayAnchorRecord>();
  const prunedArchives = archivesPrunedByAnchors(anchorState.anchors);
  for (const anchor of anchorState.anchors) {
    if (anchor.reason === 'archive' && anchor.archive !== undefined) archiveAnchors.set(anchor.archive, anchor);
  }
  let archiveFiles: string[] = [];
  try {
    archiveFiles = readdirSync(options.dir).filter((name) => parseReplayArchiveIndex(name) !== undefined);
  } catch {
    // A missing directory behaves like an empty log.
  }
  const archiveIndex = (name: string): number => parseReplayArchiveIndex(name) ?? Number.MAX_SAFE_INTEGER;
  archiveFiles.sort((left, right) => archiveIndex(left) - archiveIndex(right));
  const readFrames = (file: string): { byRun: Map<string, ReplayFrame[]>; ignored: number } => {
    const byRun = new Map<string, ReplayFrame[]>();
    let ignored = 0;
    const replayPath = join(options.dir, file);
    if (!existsSync(replayPath)) return { byRun, ignored };
    let text: string;
    try {
      text = readArchiveText(replayPath);
    } catch (error) {
      throw new Error(`无法读取回放文件：${error instanceof Error ? error.message : String(error)}`);
    }
    for (const line of text.split('\n')) {
      if (line.trim().length === 0) continue;
      let raw: unknown;
      try {
        raw = JSON.parse(line);
      } catch {
        ignored += 1;
        continue;
      }
      const parsed = ReplayFrameSchema.safeParse(raw);
      if (!parsed.success) {
        ignored += 1;
        continue;
      }
      const frame = parsed.data;
      const list = byRun.get(frame.runId);
      if (!list) byRun.set(frame.runId, [frame]);
      else if (frame.t >= (list.at(-1)?.t ?? 0)) list.push(frame);
      else ignored += 1;
    }
    return { byRun, ignored };
  };
  const seedFor = (head: string | undefined): string => (anchorsValid ? head ?? REPLAY_CHAIN_GENESIS : REPLAY_CHAIN_GENESIS);
  const runs: ReplayAuditRun[] = [];
  let frames = 0;
  let ignoredLines = 0;
  const archives: ReplayAuditArchive[] = [];
  const verifySegment = (byRun: Map<string, ReplayFrame[]>, seed: string): number => {
    let count = 0;
    for (const [runId, list] of byRun) {
      count += list.length;
      const verified = verifyRun(runId, list, seed);
      const head = list.at(-1)?.hash;
      runs.push({ ...verified, ...(head === undefined ? {} : { head }) });
    }
    return count;
  };
  for (const file of archiveFiles) {
    if (prunedArchives.has(file)) continue;
    const anchor = archiveAnchors.get(file);
    if (anchor === undefined) {
      archives.push({ file, ok: false, frames: 0 });
      continue;
    }
    let parsed: { byRun: Map<string, ReplayFrame[]>; ignored: number };
    try {
      parsed = readFrames(file);
    } catch {
      archives.push({ file, anchor: anchor.hash, ok: false, frames: 0 });
      continue;
    }
    ignoredLines += parsed.ignored;
    const count = verifySegment(parsed.byRun, seedFor(anchor.hash));
    frames += count;
    archives.push({ file, anchor: anchor.hash, ok: anchorsValid && parsed.ignored === 0, frames: count });
  }
  for (const [file, anchor] of archiveAnchors) {
    if (archiveFiles.includes(file) || prunedArchives.has(file)) continue;
    archives.push({ file, anchor: anchor.hash, ok: false, frames: 0, missing: true });
  }
  archives.sort((left, right) => archiveIndex(left.file) - archiveIndex(right.file));
  const active = readFrames('replay.jsonl');
  ignoredLines += active.ignored;
  frames += verifySegment(active.byRun, seedFor(activeSeedOf(anchorState.anchors)));
  runs.sort((left, right) => runOrder(left.runId) - runOrder(right.runId) || left.runId.localeCompare(right.runId));
  const ok = anchorsValid && ignoredLines === 0 && runs.every((run) => run.ok) && archives.every((archive) => archive.ok);
  const generatedAt = (options.now ?? (() => new Date().toISOString()))();
  return { format: 1, generatedAt, ok, frames, ignoredLines, anchors, archives, runs };
}

/** Validate a receipt read from disk (never trust an unbounded JSON blob). */
export function parseReplayAuditReceipt(raw: unknown): ReplayAuditReceipt {
  function bad(detail: string): never {
    throw new Error(`离机凭证格式不正确：${detail}`);
  }
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) bad('必须是 JSON 对象');
  const body = raw as Record<string, unknown>;
  if (body.format !== 1) bad('format 必须为 1');
  if (typeof body.generatedAt !== 'string' || !Number.isFinite(Date.parse(body.generatedAt))) bad('generatedAt 无效');
  if (typeof body.ok !== 'boolean') bad('ok 必须是布尔值');
  if (!isCount(body.frames) || !isCount(body.ignoredLines)) bad('frames/ignoredLines 必须是非负整数');
  const rawAnchors = body.anchors;
  if (typeof rawAnchors !== 'object' || rawAnchors === null || Array.isArray(rawAnchors)) bad('anchors 必须是对象');
  const anchorsBody = rawAnchors as Record<string, unknown>;
  if (!isCount(anchorsBody.count) || typeof anchorsBody.valid !== 'boolean' || !isCount(anchorsBody.signed) || typeof anchorsBody.hmac !== 'boolean') {
    bad('anchors 字段不完整');
  }
  if (anchorsBody.head !== undefined && !isHash(anchorsBody.head)) bad('anchors.head 不是 64 位十六进制');
  if (anchorsBody.ed25519 !== undefined && typeof anchorsBody.ed25519 !== 'boolean') bad('anchors.ed25519 必须是布尔值');
  let signatures: ('hmac-sha256' | 'ed25519')[] | undefined;
  if (anchorsBody.signatures !== undefined) {
    if (!Array.isArray(anchorsBody.signatures)) bad('anchors.signatures 必须是数组');
    const seen = new Set<string>();
    signatures = [];
    for (const item of anchorsBody.signatures) {
      if (item !== 'hmac-sha256' && item !== 'ed25519') bad('anchors.signatures 含未知签名类型');
      if (seen.has(item)) bad('anchors.signatures 重复');
      seen.add(item);
      signatures.push(item);
    }
  }
  if (!Array.isArray(body.runs)) bad('runs 必须是数组');
  const runs: ReplayAuditRun[] = [];
  for (const item of body.runs) {
    if (typeof item !== 'object' || item === null || Array.isArray(item)) bad('runs 条目必须是对象');
    const run = item as Record<string, unknown>;
    if (typeof run.runId !== 'string' || run.runId.length === 0) bad('runs.runId 缺失');
    if (typeof run.ok !== 'boolean' || !isCount(run.frames) || !isCount(run.hashed) || !isCount(run.legacy)) bad('runs 字段不完整');
    if (run.brokenAt !== undefined && !isCount(run.brokenAt)) bad('runs.brokenAt 无效');
    if (run.reason !== undefined && run.reason !== 'missing_hash' && run.reason !== 'broken_link' && run.reason !== 'bad_hash') {
      bad('runs.reason 无效');
    }
    if (run.head !== undefined && !isHash(run.head)) bad('runs.head 不是 64 位十六进制');
    runs.push({
      runId: run.runId as string, ok: run.ok as boolean, frames: run.frames as number,
      hashed: run.hashed as number, legacy: run.legacy as number,
      ...(run.brokenAt === undefined ? {} : { brokenAt: run.brokenAt as number }),
      ...(run.reason === undefined ? {} : { reason: run.reason as ReplayAuditRun['reason'] }),
      ...(run.head === undefined ? {} : { head: run.head as string }),
    });
  }
  const archives: ReplayAuditArchive[] = [];
  if (body.archives !== undefined) {
    if (!Array.isArray(body.archives)) bad('archives 必须是数组');
    for (const item of body.archives) {
      if (typeof item !== 'object' || item === null || Array.isArray(item)) bad('archives 条目必须是对象');
      const archive = item as Record<string, unknown>;
      if (typeof archive.file !== 'string' || parseReplayArchiveIndex(archive.file) === undefined) bad('archives.file 无效');
      if (typeof archive.ok !== 'boolean' || !isCount(archive.frames)) bad('archives 字段不完整');
      if (archive.anchor !== undefined && !isHash(archive.anchor)) bad('archives.anchor 不是 64 位十六进制');
      if (archive.missing !== undefined && typeof archive.missing !== 'boolean') bad('archives.missing 必须是布尔值');
      archives.push({
        file: archive.file as string, ok: archive.ok as boolean, frames: archive.frames as number,
        ...(archive.anchor === undefined ? {} : { anchor: archive.anchor as string }),
        ...(archive.missing === undefined ? {} : { missing: archive.missing as boolean }),
      });
    }
  }
  return {
    format: 1,
    generatedAt: body.generatedAt as string,
    ok: body.ok as boolean,
    frames: body.frames as number,
    ignoredLines: body.ignoredLines as number,
    anchors: {
      count: anchorsBody.count as number, valid: anchorsBody.valid as boolean,
      ...(anchorsBody.head === undefined ? {} : { head: anchorsBody.head as string }),
      signed: anchorsBody.signed as number, hmac: anchorsBody.hmac as boolean,
      ...(anchorsBody.ed25519 === undefined ? {} : { ed25519: anchorsBody.ed25519 as boolean }),
      ...(signatures === undefined ? {} : { signatures }),
    },
    archives,
    runs,
  };
}

/** Compare current audit output with an off-host receipt; lists every difference (empty means exact match). */
export function compareReplayAudit(current: ReplayAuditReceipt, expected: ReplayAuditReceipt): ReplayAuditComparison {
  const differences: string[] = [];
  if (!current.anchors.valid) differences.push('当前重写锚点链无效或签名不匹配');
  for (const run of current.runs) {
    if (!run.ok) {
      const reason = run.reason === undefined ? '校验失败' : run.reason;
      const at = run.brokenAt === undefined ? '' : `@第${run.brokenAt + 1}帧`;
      differences.push(`${run.runId} 回放链校验失败（${reason}${at}）`);
    }
  }
  if (current.ignoredLines > 0) differences.push(`当前有 ${current.ignoredLines} 行无法解析或不合法记录`);
  if (expected.anchors.hmac && !current.anchors.hmac) differences.push('离机凭证要求使用 --anchor-key 校验锚点签名');
  if (!expected.anchors.hmac && current.anchors.hmac) differences.push('当前启用了锚点 HMAC 校验，但凭证来自未签名数据');
  if (expected.anchors.ed25519 === true && current.anchors.ed25519 !== true) {
    differences.push('离机凭证要求使用 --anchor-public-key-file 校验 Ed25519 锚点签名');
  }
  if (expected.anchors.ed25519 !== true && current.anchors.ed25519 === true) {
    differences.push('当前启用了 Ed25519 锚点公钥校验，但凭证来自未校验证书');
  }
  if (expected.anchors.count !== current.anchors.count) {
    differences.push(`重写锚点数量 ${current.anchors.count} ≠ 凭证 ${expected.anchors.count}`);
  }
  if (expected.anchors.valid !== current.anchors.valid) {
    differences.push(`重写锚点链有效性不一致（当前 ${current.anchors.valid ? '有效' : '无效'}）`);
  }
  if (expected.anchors.head !== current.anchors.head) {
    differences.push(`重写锚点头部 ${current.anchors.head?.slice(0, 12) ?? '无'}… ≠ 凭证 ${expected.anchors.head?.slice(0, 12) ?? '无'}…`);
  }
  if (expected.anchors.signed !== current.anchors.signed) {
    differences.push(`已签名锚点数 ${current.anchors.signed} ≠ 凭证 ${expected.anchors.signed}`);
  }
  if (expected.frames !== current.frames) differences.push(`总帧数 ${current.frames} ≠ 凭证 ${expected.frames}`);
  if (expected.ignoredLines !== current.ignoredLines) {
    differences.push(`忽略行数 ${current.ignoredLines} ≠ 凭证 ${expected.ignoredLines}`);
  }
  const currentById = new Map(current.runs.map((run) => [run.runId, run]));
  const expectedById = new Map(expected.runs.map((run) => [run.runId, run]));
  const currentArchives = current.archives ?? [];
  const expectedArchives = expected.archives ?? [];
  const currentArchivesByFile = new Map(currentArchives.map((archive) => [archive.file, archive]));
  const expectedArchivesByFile = new Map(expectedArchives.map((archive) => [archive.file, archive]));
  for (const [file] of expectedArchivesByFile) {
    const cur = currentArchivesByFile.get(file);
    if (cur === undefined || cur.missing === true) {
      differences.push(`缺少归档 ${file}`);
      continue;
    }
    const exp = expectedArchivesByFile.get(file);
    if (exp === undefined) continue;
    if ((cur.anchor ?? '') !== (exp.anchor ?? '')) {
      differences.push(`归档 ${file} 锚点 ${cur.anchor?.slice(0, 12) ?? '无'}… ≠ 凭证 ${exp.anchor?.slice(0, 12) ?? '无'}…`);
    }
    if (cur.frames !== exp.frames) differences.push(`归档 ${file} 帧数 ${cur.frames} ≠ 凭证 ${exp.frames}`);
    if (cur.ok !== exp.ok) differences.push(`归档 ${file} 校验结果不一致（当前 ${cur.ok ? '通过' : '失败'}）`);
    else if (!cur.ok) differences.push(`归档 ${file} 校验失败`);
  }
  for (const [file, cur] of currentArchivesByFile) {
    if (cur.missing !== true && !expectedArchivesByFile.has(file)) differences.push(`新增归档 ${file}（凭证未包含）`);
  }
  for (const [runId, exp] of expectedById) {
    const cur = currentById.get(runId);
    if (cur === undefined) {
      differences.push(`缺少回放 ${runId}`);
      continue;
    }
    if (cur.frames !== exp.frames) differences.push(`${runId} 帧数 ${cur.frames} ≠ 凭证 ${exp.frames}`);
    if (cur.hashed !== exp.hashed) differences.push(`${runId} 已哈希帧数 ${cur.hashed} ≠ 凭证 ${exp.hashed}`);
    if (cur.legacy !== exp.legacy) differences.push(`${runId} 旧格式帧数 ${cur.legacy} ≠ 凭证 ${exp.legacy}`);
    if ((cur.head ?? '') !== (exp.head ?? '')) {
      differences.push(`${runId} 链头 ${cur.head?.slice(0, 12) ?? '无'}… ≠ 凭证 ${exp.head?.slice(0, 12) ?? '无'}…`);
    }
    if (cur.ok !== exp.ok) differences.push(`${runId} 校验结果不一致（当前 ${cur.ok ? '通过' : '失败'}）`);
  }
  for (const runId of currentById.keys()) {
    if (!expectedById.has(runId)) differences.push(`新增回放 ${runId}（凭证未包含）`);
  }
  return { ok: differences.length === 0, differences };
}

// F8-06 replay offline audit CLI (WU-116): inspect a copied data dir (signed or unsigned anchors), export an
// off-host receipt without frames/secrets, then detect truncation, tampering, extra runs and key mismatches.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { appendFileSync, cpSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import type { AlertRecord } from '@hearth/protocol';
import { createReplay, type ReplayLog } from '../src/replay.ts';
import { REPLAY_ANCHORS_FILE, readReplayAnchors } from '../src/replayChain.ts';
import {
  auditReplayDir, compareReplayAudit, parseReplayAuditReceipt, type ReplayAuditReceipt,
} from '../src/replayAudit.ts';

const ROOT = join(import.meta.dirname, '..', '..', '..');
const CLI = join(ROOT, 'tools', 'replay', 'audit-replay.ts');
const NOW = '2026-12-17T00:00:00.000Z';
const ANCHOR_NOW = '2026-12-17T03:00:00.000Z';
const KEY = 'audit-anchor-key-1';
const freshDir = (): string => mkdtempSync(join(tmpdir(), 'hearth-f8-audit-'));
const alert = (id: string): AlertRecord => ({
  id, type: 'fall', severity: 'severe', status: 'open', recurrences: 0, raisedAt: 1,
  message: '离线审计测试告警', evidence: ['规则'], modalities: ['rf'], suppressed: false,
});
const recordFrame = (log: ReplayLog, t: number, at = NOW): void => {
  log.record({
    at, seq: t, t, mode: 'care', drill: { id: 'fall-living-room', seed: 1, elapsedS: t }, doors: [], tracks: [],
    ...(t % 2 === 0 ? { alerts: [alert(`fall:${t}`)] } : {}),
  });
};
const seedDir = (anchorKey?: string, maxBytes = 1800, frames = 10): string => {
  const dir = freshDir();
  const log = createReplay(dir, { maxBytes, now: () => ANCHOR_NOW, ...(anchorKey === undefined ? {} : { anchorKey }) });
  log.begin('fall-living-room', 1, NOW);
  for (let t = 0; t < frames; t++) recordFrame(log, t);
  log.end();
  return dir;
};
const copyData = (dir: string): string => {
  const dst = join(freshDir(), 'data');
  cpSync(dir, dst, { recursive: true });
  return dst;
};
const cli = (args: string[], env: Record<string, string> = {}) => spawnSync(process.execPath, [CLI, ...args], {
  cwd: ROOT, encoding: 'utf8', env: { ...process.env, HEARTH_REPLAY_ANCHOR_KEY: '', ...env },
});
const nonEmptyLines = (path: string): string[] => readFileSync(path, 'utf8').split('\n').filter((line) => line.trim() !== '');

test('F8-06 replay audit CLI inspects signed anchors, exports an off-host receipt and checks with the key', () => {
  const dir = seedDir(KEY);
  const anchors = readReplayAnchors(join(dir, REPLAY_ANCHORS_FILE), KEY);
  assert.equal(anchors.valid, true);
  assert.ok(anchors.anchors.length >= 1);

  const inspected = cli(['inspect', '--dir', dir, '--anchor-key', KEY]);
  assert.equal(inspected.status, 0, inspected.stderr);
  assert.match(inspected.stdout, /回放离线审计通过：1 个回放 \/ \d+ 帧，重写锚点 \d+ 条（链有效，HMAC 签名 \d+ 条）/);
  assert.equal(inspected.stdout.includes(KEY), false);

  const noKey = cli(['inspect', '--dir', dir]);
  assert.equal(noKey.status, 1);
  assert.match(noKey.stderr, /回放离线审计未通过/);
  assert.match(noKey.stderr, /锚点带 HMAC 签名，需要 --anchor-key 校验/);

  const receiptPath = join(freshDir(), 'receipt.json');
  const exported = cli(['inspect', '--dir', dir, '--anchor-key', KEY, '--out', receiptPath]);
  assert.equal(exported.status, 0, exported.stderr);
  assert.match(exported.stdout, /离机凭证已写入/);
  const receiptText = readFileSync(receiptPath, 'utf8');
  assert.equal(receiptText.includes(KEY), false);
  assert.equal(receiptText.includes('"tracks"'), false);
  assert.equal(receiptText.includes('alerts'), false);
  const receipt = parseReplayAuditReceipt(JSON.parse(receiptText) as unknown);
  assert.equal(receipt.format, 1);
  assert.equal(receipt.ok, true);
  assert.equal(receipt.anchors.hmac, true);
  assert.equal(receipt.anchors.signed, anchors.anchors.length);
  assert.equal(receipt.anchors.count, anchors.anchors.length);
  assert.equal(receipt.anchors.head, anchors.anchors.at(-1)?.hash);
  assert.equal(receipt.runs.length, 1);
  assert.equal(receipt.runs[0]?.ok, true);
  assert.equal(receipt.runs[0]?.hashed, receipt.frames);
  assert.equal(receipt.ignoredLines, 0);

  const checked = cli(['check', '--dir', dir, '--receipt', receiptPath, '--anchor-key', KEY]);
  assert.equal(checked.status, 0, checked.stderr);
  assert.match(checked.stdout, /回放数据与离机凭证一致：1 个回放/);
  const checkedByEnv = cli(['check', '--dir', dir, '--receipt', receiptPath], { HEARTH_REPLAY_ANCHOR_KEY: KEY });
  assert.equal(checkedByEnv.status, 0, checkedByEnv.stderr);
  const checkedNoKey = cli(['check', '--dir', dir, '--receipt', receiptPath]);
  assert.equal(checkedNoKey.status, 1);
  assert.match(checkedNoKey.stderr, /回放数据与离机凭证不一致/);
  assert.match(checkedNoKey.stderr, /离机凭证要求使用 --anchor-key 校验锚点签名/);
  assert.match(checkedNoKey.stderr, /当前重写锚点链无效或签名不匹配/);
});

test('F8-06 replay audit CLI detects tail truncation, tampered frames, extra runs and forged anchors', () => {
  const dir = seedDir(KEY);
  const receiptPath = join(freshDir(), 'receipt.json');
  const exported = cli(['inspect', '--dir', dir, '--anchor-key', KEY, '--out', receiptPath]);
  assert.equal(exported.status, 0, exported.stderr);
  const receipt = parseReplayAuditReceipt(JSON.parse(readFileSync(receiptPath, 'utf8')) as unknown);

  // Tail truncation keeps a syntactically valid shorter chain, so plain inspect passes while the receipt catches it.
  const truncated = copyData(dir);
  const replayPath = join(truncated, 'replay.jsonl');
  const lines = nonEmptyLines(replayPath);
  writeFileSync(replayPath, `${lines.slice(0, -1).join('\n')}\n`);
  const inspectTruncated = cli(['inspect', '--dir', truncated, '--anchor-key', KEY]);
  assert.equal(inspectTruncated.status, 0, inspectTruncated.stderr);
  const checkTruncated = cli(['check', '--dir', truncated, '--receipt', receiptPath, '--anchor-key', KEY]);
  assert.equal(checkTruncated.status, 1);
  assert.match(checkTruncated.stderr, /回放数据与离机凭证不一致/);
  assert.match(checkTruncated.stderr, /总帧数 \d+ ≠ 凭证 \d+/);
  assert.match(checkTruncated.stderr, /run-1 帧数 \d+ ≠ 凭证 \d+/);

  // Appending a valid new run (signed by the same key) is caught as a run missing from the receipt.
  const extra = copyData(dir);
  const writer = createReplay(extra, { maxBytes: 0, anchorKey: KEY, now: () => ANCHOR_NOW });
  writer.begin('apnea-in-bed', 2, NOW);
  recordFrame(writer, 0);
  writer.end();
  const checkExtra = cli(['check', '--dir', extra, '--receipt', receiptPath, '--anchor-key', KEY]);
  assert.equal(checkExtra.status, 1);
  assert.match(checkExtra.stderr, /新增回放 run-2（凭证未包含）/);

  // Editing a frame breaks the hash chain and the receipt comparison.
  const tamperedFrame = copyData(dir);
  const tamperedReplayPath = join(tamperedFrame, 'replay.jsonl');
  const frameLines = nonEmptyLines(tamperedReplayPath);
  const firstFrame = JSON.parse(frameLines[0] ?? '{}') as { seq: number };
  firstFrame.seq += 1;
  frameLines[0] = JSON.stringify(firstFrame);
  writeFileSync(tamperedReplayPath, `${frameLines.join('\n')}\n`);
  const inspectTampered = cli(['inspect', '--dir', tamperedFrame, '--anchor-key', KEY]);
  assert.equal(inspectTampered.status, 1);
  assert.match(inspectTampered.stderr, /run-1:bad_hash@第\d+帧/);
  const checkTampered = cli(['check', '--dir', tamperedFrame, '--receipt', receiptPath, '--anchor-key', KEY]);
  assert.equal(checkTampered.status, 1);
  assert.match(checkTampered.stderr, /run-1 回放链校验失败（bad_hash/);

  // A forged anchor signature fails closed with the key.
  const forgedAnchor = copyData(dir);
  const anchorPath = join(forgedAnchor, REPLAY_ANCHORS_FILE);
  const anchorLines = nonEmptyLines(anchorPath);
  const anchor = JSON.parse(anchorLines[0] ?? '{}') as { signature: string };
  anchor.signature = `${anchor.signature.slice(0, 63)}${anchor.signature.endsWith('0') ? '1' : '0'}`;
  anchorLines[0] = JSON.stringify(anchor);
  writeFileSync(anchorPath, `${anchorLines.join('\n')}\n`);
  const inspectForged = cli(['inspect', '--dir', forgedAnchor, '--anchor-key', KEY]);
  assert.equal(inspectForged.status, 1);
  assert.match(inspectForged.stderr, /重写锚点链无效或签名不匹配/);
  const checkForged = cli(['check', '--dir', forgedAnchor, '--receipt', receiptPath, '--anchor-key', KEY]);
  assert.equal(checkForged.status, 1);
  assert.match(checkForged.stderr, /当前重写锚点链无效或签名不匹配/);

  // Direct module comparison names the missing run and the frame count drift.
  const truncatedReport = auditReplayDir({ dir: truncated, anchorKey: KEY });
  assert.equal(truncatedReport.ok, true, 'truncated tail alone still validates as a shorter log');
  const comparison = compareReplayAudit(truncatedReport, receipt);
  assert.equal(comparison.ok, false);
  assert.ok(comparison.differences.some((item) => item.includes('run-1 帧数')));
  const missingRunReceipt: ReplayAuditReceipt = { ...receipt, runs: [...receipt.runs, { runId: 'run-9', ok: true, frames: 1, hashed: 1, legacy: 0 }] };
  const missing = compareReplayAudit(auditReplayDir({ dir, anchorKey: KEY }), missingRunReceipt);
  assert.equal(missing.ok, false);
  assert.ok(missing.differences.includes('缺少回放 run-9'));
});

test('F8-06 replay audit CLI handles unsigned logs, corrupt lines, bad receipts and argument errors', () => {
  const dir = seedDir(undefined, 0, 3);
  assert.equal(readReplayAnchors(join(dir, REPLAY_ANCHORS_FILE)).anchors.length, 0);
  const unsignedInspect = cli(['inspect', '--dir', dir]);
  assert.equal(unsignedInspect.status, 0, unsignedInspect.stderr);
  assert.match(unsignedInspect.stdout, /重写锚点 0 条（链有效）/);
  assert.equal(unsignedInspect.stdout.includes('HMAC'), false);
  const receiptPath = join(freshDir(), 'unsigned-receipt.json');
  const exported = cli(['inspect', '--dir', dir, '--out', receiptPath]);
  assert.equal(exported.status, 0, exported.stderr);
  const receipt = parseReplayAuditReceipt(JSON.parse(readFileSync(receiptPath, 'utf8')) as unknown);
  assert.equal(receipt.anchors.hmac, false);
  assert.equal(receipt.anchors.signed, 0);
  assert.equal(receipt.anchors.count, 0);
  assert.equal(receipt.anchors.head, undefined);
  assert.equal(cli(['check', '--dir', dir, '--receipt', receiptPath]).status, 0);
  const truncated = copyData(dir);
  const replayPath = join(truncated, 'replay.jsonl');
  writeFileSync(replayPath, `${nonEmptyLines(replayPath).slice(0, -1).join('\n')}\n`);
  const truncatedCheck = cli(['check', '--dir', truncated, '--receipt', receiptPath]);
  assert.equal(truncatedCheck.status, 1);
  assert.match(truncatedCheck.stderr, /run-1 帧数 2 ≠ 凭证 3/);
  const signedDir = seedDir(KEY);
  const signedCheckUnsignedReceipt = cli(['check', '--dir', signedDir, '--receipt', receiptPath, '--anchor-key', KEY]);
  assert.equal(signedCheckUnsignedReceipt.status, 1);
  assert.match(signedCheckUnsignedReceipt.stderr, /当前启用了锚点 HMAC 校验，但凭证来自未签名数据/);

  // Corrupt replay lines make both inspect and the receipt comparison fail with the ignored-line count.
  const corrupt = copyData(dir);
  appendFileSync(join(corrupt, 'replay.jsonl'), '{not json\n');
  const corruptReport = auditReplayDir({ dir: corrupt });
  assert.equal(corruptReport.ok, false);
  assert.equal(corruptReport.ignoredLines, 1);
  const corruptInspect = cli(['inspect', '--dir', corrupt]);
  assert.equal(corruptInspect.status, 1);
  assert.match(corruptInspect.stderr, /已忽略 1 行无法解析或不合法记录/);
  const corruptCheck = cli(['check', '--dir', corrupt, '--receipt', receiptPath]);
  assert.equal(corruptCheck.status, 1);
  assert.match(corruptCheck.stderr, /当前有 1 行无法解析或不合法记录/);
  assert.match(corruptCheck.stderr, /忽略行数 1 ≠ 凭证 0/);

  // Malformed receipts and bad arguments are rejected explicitly.
  const badReceipt = join(freshDir(), 'bad.json');
  writeFileSync(badReceipt, '{}');
  const badCheck = cli(['check', '--dir', dir, '--receipt', badReceipt]);
  assert.equal(badCheck.status, 1);
  assert.match(badCheck.stderr, /离机凭证格式不正确/);
  assert.throws(() => parseReplayAuditReceipt({ ...receipt, format: 2 }), /离机凭证格式不正确：format 必须为 1/);
  assert.throws(() => parseReplayAuditReceipt({ ...receipt, anchors: { ...receipt.anchors, head: 'xyz' } }), /anchors\.head/);
  assert.throws(() => parseReplayAuditReceipt({ ...receipt, runs: [{ ...receipt.runs[0], reason: 'other' }] }), /runs\.reason/);
  assert.throws(() => parseReplayAuditReceipt({ ...receipt, runs: 'nope' }), /runs 必须是数组/);
  const missingReceipt = cli(['check', '--dir', dir, '--receipt', join(freshDir(), 'missing.json')]);
  assert.equal(missingReceipt.status, 1);
  assert.match(missingReceipt.stderr, /无法读取离机凭证/);
  assert.equal(cli(['inspect', '--dir', join(freshDir(), 'missing-dir')]).status, 0, 'a missing directory behaves like an empty log');
  const badCommand = cli(['frobnicate']);
  assert.equal(badCommand.status, 2);
  assert.match(badCommand.stderr, /未知子命令：frobnicate/);
  assert.equal(cli(['inspect']).status, 2);
  assert.equal(cli(['check', '--dir', dir]).status, 2);
  assert.equal(cli(['inspect', '--dir', dir, '--receipt', receiptPath]).status, 2);
  assert.equal(cli(['check', '--dir', dir, '--receipt', receiptPath, '--out', receiptPath]).status, 2);
  assert.equal(cli(['inspect', '--dir', dir, '--weird', 'x']).status, 2);
  assert.equal(cli(['inspect', '--dir']).status, 2);
  const help = cli(['--help']);
  assert.equal(help.status, 0);
  assert.match(help.stdout, /用法：/);
});

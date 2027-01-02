// Hearth replay audit CLI (WU-116 / F8-06): verify a copied replay log without a running hub and compare it
// with a previously exported off-host receipt. Exit codes: 0 ok, 1 audit/compare error, 2 bad arguments.

import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import process from 'node:process';
import {
  auditReplayDir, compareReplayAudit, normalizeReplayAnchorKey, parseReplayAuditReceipt,
  type ReplayAuditReceipt,
} from '../../apps/hub/src/replayAudit.ts';
import {
  REPLAY_ARCHIVE_INDEX_FILE, writeReplayArchiveIndex, type ReplayArchiveIndex,
} from '../../apps/hub/src/replayArchiveIndex.ts';

const USAGE = `用法：
  node tools/replay/audit-replay.ts inspect --dir <数据目录> [--anchor-key <密钥>] [--anchor-public-key-file <公钥 PEM 文件>] [--out <凭证文件>]
  node tools/replay/audit-replay.ts check --dir <数据目录> --receipt <凭证文件> [--anchor-key <密钥>] [--anchor-public-key-file <公钥 PEM 文件>]
  node tools/replay/audit-replay.ts index --dir <数据目录> [--anchor-key <密钥>] [--anchor-public-key-file <公钥 PEM 文件>] [--out <索引文件>]

说明：
  inspect  离线校验 <数据目录>/replay.jsonl、滚动归档 replay-archive-*.jsonl[.gz] 与 replay-anchors.jsonl（含可选 HMAC 或 Ed25519 锚点签名）；通过时可导出
           离机凭证（仅含锚点/归档/各回放摘要与链头，不含帧内容与密钥）到 --out，建议保存在设备之外。
  check    重新审计数据目录并与离机凭证比对：检测尾部截断、整帧/整 run/归档删除、改写、锚点篡改/替换与新增回放。
  index    由锚点与归档文件重建回放归档目录索引（默认写到 <数据目录>/replay-archive-index.json，可用 --out 另存）；
           发现锚点无效、归档缺失或校验失败时仍写出索引并退出 1。
  --anchor-key 也可用环境变量 HEARTH_REPLAY_ANCHOR_KEY；--anchor-public-key-file 也可用 HEARTH_REPLAY_ANCHOR_PUBLIC_KEY_FILE。
  带 HMAC 凭证检查或签名归档索引时必须提供同一密钥；Ed25519 签名锚点只需公钥文件（离线验证无需共享密钥）。
退出码：0 通过/一致/索引通过；1 审计失败或与凭证不一致或索引发现问题；2 参数错误。`;

interface CliArgs {
  command: 'inspect' | 'check' | 'index';
  dir: string;
  anchorKey?: string;
  anchorPublicKeyFile?: string;
  out?: string;
  receipt?: string;
}

function usageError(message: string): never {
  console.error(`${message}\n\n${USAGE}`);
  process.exit(2);
}

function fail(message: string): never {
  console.error(message);
  process.exit(1);
}

function parseArgs(argv: string[]): CliArgs {
  const [command, ...rest] = argv;
  if (command === undefined || command === '--help' || command === '-h' || command === 'help') {
    console.log(USAGE);
    process.exit(0);
  }
  if (command !== 'inspect' && command !== 'check' && command !== 'index') usageError(`未知子命令：${command}`);
  const flags: Record<string, string> = {};
  for (let index = 0; index < rest.length; index += 1) {
    const flag = rest[index] ?? '';
    if (flag === '--help' || flag === '-h') {
      console.log(USAGE);
      process.exit(0);
    }
    if (flag !== '--dir' && flag !== '--anchor-key' && flag !== '--anchor-public-key-file' && flag !== '--out' && flag !== '--receipt') usageError(`未知参数：${flag}`);
    const value = rest[index + 1];
    if (value === undefined || value.startsWith('--')) usageError(`参数 ${flag} 缺少值`);
    flags[flag.slice(2)] = value;
    index += 1;
  }
  if (flags.dir === undefined || flags.dir === '') usageError('缺少 --dir');
  if (command === 'check' && (flags.receipt === undefined || flags.receipt === '')) usageError('check 需要 --receipt <凭证文件>');
  if (command === 'inspect' && flags.receipt !== undefined) usageError('inspect 不支持 --receipt');
  if (command === 'index' && flags.receipt !== undefined) usageError('index 不支持 --receipt');
  if (command === 'check' && flags.out !== undefined) usageError('check 不支持 --out');
  const anchorKey = normalizeReplayAnchorKey(flags['anchor-key'] ?? process.env.HEARTH_REPLAY_ANCHOR_KEY);
  const anchorPublicKeyFile = flags['anchor-public-key-file'] ?? process.env.HEARTH_REPLAY_ANCHOR_PUBLIC_KEY_FILE;
  return {
    command,
    dir: flags.dir,
    ...(anchorKey === undefined ? {} : { anchorKey }),
    ...(anchorPublicKeyFile === undefined || anchorPublicKeyFile === '' ? {} : { anchorPublicKeyFile }),
    ...(flags.out === undefined ? {} : { out: flags.out }),
    ...(flags.receipt === undefined ? {} : { receipt: flags.receipt }),
  };
}

const summarize = (report: ReplayAuditReceipt): string => {
  const signed = report.anchors.signed ?? report.anchors.count;
  const signNotes = `${report.anchors.hmac ? `，HMAC 签名 ${signed} 条` : ''}${report.anchors.ed25519 === true ? `，Ed25519 签名 ${signed} 条` : ''}`;
  const archiveCount = report.archives?.length ?? 0;
  const archiveNote = archiveCount > 0 ? `，归档 ${archiveCount} 个文件` : '';
  return `${report.runs.length} 个回放 / ${report.frames} 帧${archiveNote}，重写锚点 ${report.anchors.count} 条`
    + `（${report.anchors.valid ? '链有效' : '链损坏'}${signNotes}）`;
};

const auditProblems = (report: ReplayAuditReceipt): string[] => {
  const problems: string[] = [];
  if (!report.anchors.valid) {
    if (report.anchors.signed > 0 && !report.anchors.hmac && !report.anchors.ed25519) {
      const kinds = report.anchors.signatures ?? [];
      if (kinds.includes('ed25519') && !kinds.includes('hmac-sha256')) {
        problems.push('锚点带 Ed25519 签名，需要 --anchor-public-key-file 校验');
      } else if (kinds.includes('ed25519')) {
        problems.push('锚点带 HMAC 与 Ed25519 签名，需要 --anchor-key 与 --anchor-public-key-file 校验');
      } else {
        problems.push('锚点带 HMAC 签名，需要 --anchor-key 校验');
      }
    } else {
      problems.push('重写锚点链无效或签名不匹配');
    }
  }
  for (const archive of report.archives ?? []) {
    if (archive.ok) continue;
    if (archive.missing === true) problems.push(`归档 ${archive.file} 文件缺失`);
    else if (archive.anchor === undefined) problems.push(`归档 ${archive.file} 缺少对应锚点`);
    else if (report.anchors.valid) problems.push(`归档 ${archive.file} 校验失败`);
  }
  for (const run of report.runs) {
    if (run.ok) continue;
    const reason = run.reason === undefined ? '校验失败' : run.reason;
    const at = run.brokenAt === undefined ? '' : `@第${run.brokenAt + 1}帧`;
    problems.push(`${run.runId}:${reason}${at}`);
  }
  if (report.ignoredLines > 0) problems.push(`已忽略 ${report.ignoredLines} 行无法解析或不合法记录`);
  return problems;
};

const indexProblems = (index: ReplayArchiveIndex): string[] => {
  const problems: string[] = [];
  if (!index.anchorsValid) problems.push('重写锚点链无效或签名不匹配（已签名锚点需 --anchor-key）');
  for (const archive of index.archives) {
    if (archive.ok) continue;
    if (archive.missing === true) problems.push(`归档 ${archive.file} 文件缺失`);
    else if (archive.anchor === undefined) problems.push(`归档 ${archive.file} 缺少对应锚点`);
    else problems.push(`归档 ${archive.file} 校验失败`);
  }
  return problems;
};

const main = (): void => {
  const args = parseArgs(process.argv.slice(2));
  let anchorPublicKey: string | undefined;
  if (args.anchorPublicKeyFile !== undefined) {
    try {
      anchorPublicKey = readFileSync(args.anchorPublicKeyFile, 'utf8');
    } catch (error) {
      fail(`✗ 无法读取回放锚点公钥文件：${error instanceof Error ? error.message : String(error)}`);
    }
  }
  if (args.command === 'index') {
    const out = args.out ?? join(args.dir, REPLAY_ARCHIVE_INDEX_FILE);
    let index: ReplayArchiveIndex;
    try {
      index = writeReplayArchiveIndex(args.dir, {
        ...(args.anchorKey === undefined ? {} : { anchorKey: args.anchorKey }),
        ...(anchorPublicKey === undefined ? {} : { anchorPublicKey }),
        ...(args.out === undefined ? {} : { file: args.out }),
      });
    } catch (error) {
      fail(`✗ 无法写入回放归档索引：${error instanceof Error ? error.message : String(error)}`);
    }
    const problems = indexProblems(index);
    if (problems.length > 0) {
      console.error(`✗ 回放归档索引已写入但发现问题：${problems.join('；')}（索引：${out}）`);
      process.exit(1);
    }
    console.log(`✓ 回放归档索引已重建：${index.archives.length} 个归档 / ${index.frames} 帧 / ${index.runs} 个回放（索引：${out}）`);
    return;
  }
  const report = auditReplayDir({
    dir: args.dir,
    ...(args.anchorKey === undefined ? {} : { anchorKey: args.anchorKey }),
    ...(anchorPublicKey === undefined ? {} : { anchorPublicKey }),
  });
  if (args.command === 'inspect') {
    if (!report.ok) fail(`✗ 回放离线审计未通过：${summarize(report)}；${auditProblems(report).join('；')}`);
    if (args.out !== undefined) {
      writeFileSync(args.out, `${JSON.stringify(report, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 });
      console.log(`✓ 回放离线审计通过：${summarize(report)}；离机凭证已写入 ${args.out}`);
    } else {
      console.log(`✓ 回放离线审计通过：${summarize(report)}`);
    }
    return;
  }
  let expected: ReplayAuditReceipt;
  try {
    const text = readFileSync(args.receipt ?? '', 'utf8');
    expected = parseReplayAuditReceipt(JSON.parse(text) as unknown);
  } catch (error) {
    fail(`✗ 无法读取离机凭证：${error instanceof Error ? error.message : String(error)}`);
  }
  const comparison = compareReplayAudit(report, expected);
  if (!comparison.ok) {
    console.error(`✗ 回放数据与离机凭证不一致：${summarize(report)}`);
    for (const difference of comparison.differences) console.error(`- ${difference}`);
    process.exit(1);
  }
  console.log(`✓ 回放数据与离机凭证一致：${summarize(report)}（凭证生成于 ${expected.generatedAt}）`);
};

try {
  main();
} catch (error) {
  fail(`执行失败：${error instanceof Error ? error.message : String(error)}`);
}

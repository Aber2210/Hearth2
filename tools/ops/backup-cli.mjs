#!/usr/bin/env node
// Hearth ops CLI (F13-05): export or restore a non-secret config backup through the owner HTTP API.
// Usage: see USAGE below; exits 0 on success, 1 on gateway/transport errors, 2 on bad arguments.

import { readFileSync, writeFileSync } from 'node:fs';
import process from 'node:process';

const USAGE = `用法：
  node tools/ops/backup-cli.mjs export --url <网关地址> --token <owner 令牌> [--out <文件>]
  node tools/ops/backup-cli.mjs restore --url <网关地址> --token <owner 令牌> --in <文件>

说明：
  export  从网关导出非秘密配置备份（留存策略/通知策略/知情同意）并带校验和；未给 --out 时输出到 stdout。
  restore 把备份文件提交给网关恢复；输出恢复摘要。备份文件含校验和，缺失时按旧格式兼容。
退出码：0 成功；1 网关或网络错误；2 参数错误。`;

const fail = (message, code = 1) => {
  console.error(message);
  process.exit(code);
};

const parseArgs = (argv) => {
  const [command, ...rest] = argv;
  if (command === undefined || command === '--help' || command === '-h' || command === 'help') {
    console.log(USAGE);
    process.exit(0);
  }
  if (command !== 'export' && command !== 'restore') fail(`未知子命令：${command}\n\n${USAGE}`, 2);
  const options = {};
  for (let index = 0; index < rest.length; index += 1) {
    const flag = rest[index];
    if (flag === '--help' || flag === '-h') {
      console.log(USAGE);
      process.exit(0);
    }
    if (flag !== '--url' && flag !== '--token' && flag !== '--out' && flag !== '--in') fail(`未知参数：${flag}\n\n${USAGE}`, 2);
    const value = rest[index + 1];
    if (value === undefined || value.startsWith('--')) fail(`参数 ${flag} 缺少值`, 2);
    options[flag.slice(2)] = value;
    index += 1;
  }
  if (options.url === undefined || options.url === '') fail('缺少 --url', 2);
  if (!/^https?:\/\//i.test(options.url)) fail('--url 必须以 http:// 或 https:// 开头', 2);
  if (options.token === undefined || options.token === '') fail('缺少 --token', 2);
  if (command === 'restore' && (options.in === undefined || options.in === '')) fail('restore 需要 --in <文件>', 2);
  if (command === 'export' && options.in !== undefined) fail('export 不支持 --in', 2);
  if (command === 'restore' && options.out !== undefined) fail('restore 不支持 --out', 2);
  return { command, url: options.url.replace(/\/+$/, ''), token: options.token, out: options.out, input: options.in };
};

const readJsonResponse = async (response, action) => {
  const text = await response.text();
  let body;
  try {
    body = JSON.parse(text);
  } catch {
    fail(`${action}失败：网关返回非 JSON（HTTP ${response.status}）`);
  }
  return { body, ok: response.ok };
};

const gatewayMessage = (body) =>
  typeof body === 'object' && body !== null && typeof body.message === 'string' && body.message !== '' ? `：${body.message}` : '';

const main = async () => {
  const args = parseArgs(process.argv.slice(2));
  if (args.command === 'export') {
    const response = await fetch(`${args.url}/api/ops/backup`, {
      headers: { authorization: `Bearer ${args.token}`, accept: 'application/json' },
    });
    const { body, ok } = await readJsonResponse(response, '导出');
    if (!ok || body?.ok !== true || typeof body.backup !== 'object' || body.backup === null) {
      fail(`导出失败：HTTP ${response.status}${gatewayMessage(body)}`);
    }
    const json = `${JSON.stringify(body.backup, null, 2)}\n`;
    if (args.out === undefined) {
      process.stdout.write(json);
      return;
    }
    writeFileSync(args.out, json, { encoding: 'utf8', mode: 0o600 });
    const checksum = typeof body.backup.checksum === 'string' ? `${body.backup.checksum.slice(0, 12)}…` : '无';
    console.log(`已导出配置备份：${args.out}（format ${body.backup.format}，校验和 ${checksum}）`);
    return;
  }
  let raw;
  try {
    raw = readFileSync(args.input, 'utf8');
  } catch (error) {
    fail(`无法读取备份文件：${error instanceof Error ? error.message : String(error)}`);
  }
  let backup;
  try {
    backup = JSON.parse(raw);
  } catch {
    fail('备份文件不是合法 JSON');
  }
  const response = await fetch(`${args.url}/api/ops/backup/restore`, {
    method: 'POST',
    headers: { authorization: `Bearer ${args.token}`, 'content-type': 'application/json', accept: 'application/json' },
    body: JSON.stringify(backup),
  });
  const { body, ok } = await readJsonResponse(response, '恢复');
  if (!ok || body?.ok !== true || typeof body.restored !== 'object' || body.restored === null) {
    fail(`恢复失败：HTTP ${response.status}${gatewayMessage(body)}`);
  }
  const restored = body.restored;
  console.log(
    `配置备份已恢复：新增知情同意 ${restored.consentsAdded} 条（备份含 ${restored.consentsInBackup} 条），` +
    `通知渠道 ${restored.channels} 项、升级步骤 ${restored.escalationSteps} 步，留存事件 ${restored.retention?.eventDays ?? '—'} 天。`,
  );
};

main().catch((error) => {
  fail(`执行失败：${error instanceof Error ? error.message : String(error)}`);
});

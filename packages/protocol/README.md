# @hearth/protocol

## 用途

`@hearth/protocol` 定义网关与客户端彼此“说什么”（`src/index.ts:1`；F8-01），浏览器安全，可直接在 web 里引用：状态流消息、编解码、版本（`package.json` 描述；`docs/architecture/overview.md:81`）。

## 接口（公共入口）

`src/index.ts:3-97` 共 22 条导出语句，命名成对（`X` 类型 + `XSchema` 校验器）；导出名远超 30 个，按源文件只列常用的：

- 状态流（`messages.ts`）：`PROTOCOL_VERSION` `ROLES` `encode` `parseClientMessage` `parseHubMessage` `parseJson` `toWireTrack` `ClientMessage` `HubMessage` `Snapshot` `AlertRecord`
- 远程中继端到端加密（`e2e.ts`）：`createRelayHandshake` `acceptRelayHandshake` `sealE2eMessage` `openE2eMessage` `deriveE2eKey` `parseRelayClientMessage`
- 通知（`notify.ts`）：`DEFAULT_NOTIFY_POLICY` `channelsForSeverity` `isQuietMinute` `severityRank` `NotifyPolicy`
- 回放（`replay.ts`）：`replaySnapshot` `ReplayRun` `ReplayFrame`
- 演练报告（`drillReport.ts`）、运维（`ops.ts`）、账号与同意（`admin.ts`）、运行期（`runtime.ts`）、智能家居（`smartHome.ts`）、API 隧道（`apiTunnel.ts`）：各自成组的 `*Schema` 与同名类型，如 `parseApiTunnelMessage`、`SmartRule`
- 再导出：`AnomalyEvent` `TrackView`（来自 `@hearth/fusion`，`src/index.ts:97`）

其余见 `src/index.ts`。

## 依赖

- 依赖：`@hearth/spec`、`@hearth/fusion`、zod（`package.json` 的 `dependencies`；`devDependencies` 里的 sim 只供测试）。
- 被谁用：`@hearth/hub`、`@hearth/web`（各自的 `package.json` `dependencies`）。

## 不变量

- 行数：`src/` 下 `.ts` / `.mjs` / `.css` 文件 ≤ 499 行内容（`tools/check-boundaries.mjs:11` `MAX_LINES = 500`，`:34` 按 `split('\n').length` 计，`:35` 超出即失败）。
- `packages/` 内不得 import Node 内置模块、跨包只能经 `@hearth/<pkg>` 根入口：`tools/check-boundaries.mjs:39-40`（只查 `packages/*/src` 的 TypeScript，`:36`）；本包的跨包依赖见上（`package.json`）。
- TypeScript：可擦除语法 `tsconfig.base.json:17`（`erasableSyntaxOnly`）、`strict` `:8`、ESM `nodenext` `:6-7` 加 `package.json` 的 `"type": "module"`、相对导入带 `.ts` 扩展名（`:16` `allowImportingTsExtensions`；例 `src/index.ts:7`）。「禁 `any`」是 `AGENTS.md` §5 的规则，`tsconfig` 无对应开关。
- 测试：`node:test`（`test/f8-01-messages.test.ts:3`）；文件名对应需求编号（`f8-01-…` ↔ `docs/requirements/SRS-FR.md:109` 的 F8-01）。

## 测试方法

- `test/`（4 个 `*.test.ts`）：`f8-01-messages`、`f7-02-notify-policy`、`f7-06-alert-advice`、`f12-02-e2e`。
- 运行命令：根目录 `npm test`（`package.json:27`，`node --test`）。测试只在 GitHub Actions 上跑（I-005；`.github/workflows/ci.yml:32`），本机不跑。

## 规格

- 无专属规格文件，按主题分散。`docs/specs/remote-relay.md` — 远程会话端到端加密中继（M4 / M7 · F12-02）：`e2e.ts`、`apiTunnel.ts`。
- `docs/specs/notify.md` — 告警通知、升级链与免打扰（M3 · F7-02 / F7-03 / F7-05 / F7-08）：`notify.ts`。
- `docs/specs/replay.md` — 回放与查看审计（M4 / F8-06、F8-07）：`replay.ts`。
- `docs/specs/ops.md` — 运维自诊断、可观测与配置备份（F13-01 / F13-04 / F13-05）：`ops.ts`。其余 schema 的归属用 `grep -l "packages/protocol/src" docs/specs/*.md` 查（另命中 `drills.md`、`hub-security.md`、`smart-home.md`、`planner.md`）。

> 本卡只做导航，细节以源码与 `docs/specs/` 为准。

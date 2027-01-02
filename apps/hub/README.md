# apps/hub · 网关

## 用途

`@hearth/hub` 是边缘网关：设备接入、值守管线、告警生命周期、本地 API 与状态流（`package.json` 描述），跑在树莓派 5 / 迷你主机上（`docs/architecture/overview.md:28`、`:82`）。`src/main.ts:1-2`：`npm run dev` 不带令牌、不带 web 构建启动；`npm start` 是单端口上的完整产品。`src/server.ts:1`：把模拟家庭、融合、告警、journal、API 与状态流接在一起（F4-01、F8-01、F9-01）。

## 接口（入口与启动）

- 主入口 `src/main.ts`（`createHub` 在 `src/server.ts:77`）；独立中继入口 `src/relay-main.ts:1-2`（F12-02，端到端加密远程查看的哑转发器，不需要网关密钥或家庭数据）。
- 根目录命令（`package.json:29-31`）：`npm run dev` = `node apps/hub/src/main.ts --dev`；`npm start` = `… --watchdog`；`npm run relay` = `node apps/hub/src/relay-main.ts`。
- 常用旗标（解析在 `src/main.ts:171-251`；`--watchdog` / `--no-watchdog` 在 `:97-103`）：`--port` `--host` `--token` `--no-auth` `--data` `--accounts` `--tls-cert` `--tls-key` `--drill` `--session-ttl-ms` `--privacy-switch` `--smart-home` `--relay-url` `--relay-key` `--relay-channel` `--webhook-*` `--notify-*` `--rate-limit-*`；环境变量以 `HEARTH_` 开头（如 `HEARTH_WATCHDOG`，`src/main.ts:97-103`）。
- 与 web 的关系：非 dev 模式托管 `apps/web/dist`（`src/main.ts:410`、`src/static.ts:1-2`）；dev 时 Vite 把 `/api`、`/ws` 代理到网关（`apps/web/vite.config.ts:6`、`:10-13`）。

## 依赖

- 依赖：全部七个 `@hearth/*` 包与 `ws`（`package.json` 的 `dependencies`）；运行时 Node ≥ 22.18（根 `package.json:7-8` 的 `engines`）。
- 被谁用：无包引用它；它是进程入口，浏览器经 HTTP / WS 访问。

## 不变量

- 行数：`src/` 的 `.ts` / `.mjs` / `.css` ≤ 499 行内容（`tools/check-boundaries.mjs:11`、`:34-35`；`apps/*/src` 在 `:48` 的检查组里）。
- Node 内置模块与 `ws` 可以用：边界脚本的 import 规则只查 `packages/*/src`（`tools/check-boundaries.mjs:36`、`:44`）。跨包仍只经 `@hearth/<pkg>` 根入口（`AGENTS.md` §5）。
- 类型检查：`tsconfig.json` 的 `include` 覆盖 `apps/hub/src` 与 `test`，继承 `tsconfig.base.json`（`strict` `:8`、`erasableSyntaxOnly` `:17`、`nodenext` `:6-7`）；相对导入带 `.ts`（例 `src/main.ts:8`）。「禁 `any`」是 `AGENTS.md` §5 的规则。
- 数据目录默认 `apps/hub/data`（`src/main.ts:129` 的 `here('../data')`，`--data` 可改），已被 `.gitignore:11` 忽略。
- 测试：`node:test`（`test/f7-04-alerts.test.ts:3`）；文件名对应需求编号（`f7-04-…` ↔ `docs/requirements/SRS-FR.md:99` 的 F7-04）。

## 测试方法

- `test/` 有 101 个 `*.test.ts`，按需求前缀：f12（安全、认证、中继、隐私暂停、留存、固件）25、f7（告警、通知、Webhook、死信、富内容上下文）28、f8（状态流、回放、锚点密钥切点与审计）17、f13（看门狗、运维、备份、安装）9、f3（运行期与驱动）7、f14（演练报告）7、f15（智能家居、OpenAPI）6、f4（驱动）1、f9（静态托管）1；另有辅助 `client.ts`（测试用 WS 客户端，`:1`）、`hubConsentFixture.ts`（D7 电平同意门控下，在真实 `createHub` 前用真实 `createJournal`/`createConsentStore` 预登记测试方案缺失必需同意的测试夹具，无任何生产跳过开关）与 `fixtures/`（`tls-cert.pem`、`tls-key.pem`）。
- 运行命令：根目录 `npm test`（`package.json:27`，`node --test`）。测试只在 GitHub Actions 上跑（I-005；`.github/workflows/ci.yml:32`），本机不跑。

## 规格

- `docs/specs/hub-security.md` — 网关安全、同意与留存（M7 / F12 / NFR-S、NFR-V）。
- `docs/specs/notify.md` — 告警通知、升级链与免打扰（M3 · F7-02 / F7-03 / F7-05 / F7-08）。
- `docs/specs/remote-relay.md` — 远程会话端到端加密中继（M4 / M7 · F12-02 / NFR-S1 / NFR-S2）。
- `docs/specs/replay.md` — 回放与查看审计（M4 / F8-06、F8-07）。另有 `ops.md`、`ota.md`、`install.md`、`open-api.md`、`smart-home.md`、`drills.md` 以本目录源文件为入口。

> 本卡只做导航，细节以源码与 `docs/specs/` 为准。

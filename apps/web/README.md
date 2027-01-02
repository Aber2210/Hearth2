# apps/web · Web / PWA

## 用途

`@hearth/web` 是 Web / PWA：规划器、实时 3D 全彩重建、告警（`package.json` 描述；`docs/architecture/overview.md:83` 另列回放），Vite + React 19 + Three.js（`package.json`），页名「安巢 Hearth」（`index.html:11`）。顶层两个页面 `live` / `plan`（`src/App.tsx:7`）。

## 接口（入口与启动）

- 入口 `src/main.tsx`：挂载 `App`（`:5-6`）；只在生产构建注册 service worker `/sw.js`（`:9-13`）。
- `npm run dev`（`vite`，`package.json:7`）把 `/api`、`/ws` 代理到 `http://127.0.0.1:8787`（`vite.config.ts:6`、`:10-13`）；`npm run build`（`vite build`；根目录 `npm run build` 即此，根 `package.json:32`）；`npm run preview`。
- 目录：`planner/`（规划器、户型图导入、三维自适应）、`recon/`（体素与实时重建视图）、`capture/`（拍照采集、AR 导入）、`components/`（面板与实时页）、`lib/`（API、会话、本地回退等）、`styles/`、`public/`（`sw.js`、`manifest.webmanifest`）。

## 依赖

- 依赖：全部七个 `@hearth/*` 包，加 `react`、`react-dom`、`three`（`package.json` 的 `dependencies`）；构建工具 Vite（`devDependencies`）。
- 被谁用：无包引用它；构建产物 `apps/web/dist` 由网关托管（`apps/hub/src/main.ts:410`），开发时由 Vite 直接提供页面。

## 不变量

- 行数：`src/` 的 `.ts` / `.tsx` / `.css` ≤ 499 行内容（`tools/check-boundaries.mjs:11`、`:28`、`:34-35`；`apps/*/src` 在 `:48` 的检查组里）。
- TypeScript：`apps/web/tsconfig.json:2` 继承 `tsconfig.base.json`（`strict` `:8`、`erasableSyntaxOnly` `:17` 原样生效），但改为 `module: ESNext` + `moduleResolution: bundler`（`apps/web/tsconfig.json:5-6`）、`jsx: react-jsx`（`:7`）；相对导入带 `.ts` / `.tsx`（例 `src/main.tsx:2-3`）。「禁 `any`」是 `AGENTS.md` §5 的规则。
- 跨包只经 `@hearth/<pkg>` 根入口（`AGENTS.md` §5；边界脚本不查 `apps/`，`tools/check-boundaries.mjs:36`）。
- 构建产物 `apps/web/dist` 已 gitignore（`.gitignore:2`）。
- 测试：`node:test`（`test/f10-01-view-label.test.ts:5`）；文件名对应需求编号（`f10-01-…` ↔ `docs/requirements/SRS-FR.md:133` 的 F10-01）。

## 测试方法

- `test/` 有 92 个 `*.test.ts`，按需求前缀：f3（运行期、对抗叠加、三维自适应与体素）35、f14（演练报告视图）12、f12（账号、会话、远程、同意门控与本机同意台账、隐私）10、f16（户型图、采集、AR 导入）8、f13（运维面板）7、f15（智能家居）6、f7（通知与死信、告警快照与体征趋势视图模型）5、f8（回放视图）4、f9（本地回退、状态文案）2、f2（方案 CSV）2、f10（视图标签）1。
- 运行命令：根目录 `npm test`（`package.json:27`，`node --test`）。测试只在 GitHub Actions 上跑（I-005；`.github/workflows/ci.yml:32`），本机不跑。

## 规格

- `docs/specs/capture.md` — 引导式拍照采集（PWA，F16-02）；`capture/`。
- `docs/specs/ar-import.md` — 原生 AR 扫描导出的场景导入桥接（F16-03）；`capture/arImport.ts`、`ArImportPanel.tsx`。
- `docs/specs/floorplan-import.md` — 户型图导入、本地 2D 校正与位图自动初稿（F16-01 / F16-04 / F16-09）；`planner/underlay*.ts`、`UnderlayEditor.tsx`。
- `docs/specs/spatial3d.md` — 三维体素构造与自适应部署（F3-09 / F10）；`recon/` 与 `planner/adaptive.ts`（`:3`）。其余规格（通知、运维、回放、智能家居、演练、安全、中继）含对应面板的段落。

> 本卡只做导航，细节以源码与 `docs/specs/` 为准。

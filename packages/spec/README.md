# @hearth/spec

## 用途

`@hearth/spec` 是 Hearth 所有**持久化或发送**的数据的 schema 与类型（`src/index.ts:1`）：户型、墙体、家具、干扰、隐私区、住户、监护需求、部署方案、观测帧（`package.json` 描述）；`docs/architecture/overview.md:75` 称其为“所有持久化数据的 schema 与类型”。

## 接口（公共入口）

`src/index.ts:3-14` 是 12 条 `export *`，导出名远超 30 个；按源文件分组，只列常用的：

- 场景（`scene.ts`）：`Scene` `Room` `Wall` `PrivacyZone` `Requirement` `roomById`
- 观测帧（`detection.ts`）：`Detection`
- 方案（`plan.ts`）：`Plan` `Placement` `makePlacement`
- 剧本与事件（`scenario.ts`）：`Scenario` `applyScenarioEvent`
- 场景 JSON 导入导出（`scene-io.ts`）：`parseSceneImport` `serializeScene`
- 隐私与留存（`privacy.ts`）：`ConsentRecord` `requiresConsent`
- 构建器（`build.ts`）：`buildScene`
- 预置与基准（`presets/`、`benchmark/`）：`oneBedroomScene` `twoBedroomScene` `DRILLS` `benchmarkHome`

其余见 `src/index.ts` 与各源文件。

## 依赖

- 依赖：仅 zod（`package.json` 的 `dependencies`）；`src/index.ts:3-14` 全是相对路径再导出，不引用其它 `@hearth/*` 包。
- 被谁用：`@hearth/catalog`、`@hearth/physics`、`@hearth/planner`、`@hearth/sim`、`@hearth/fusion`、`@hearth/protocol`、`@hearth/hub`、`@hearth/web`（各自的 `package.json` `dependencies`）。

## 不变量

- 行数：`src/` 下 `.ts` / `.mjs` / `.css` 文件 ≤ 499 行内容——`tools/check-boundaries.mjs:11` 定 `MAX_LINES = 500`，`:34` 按 `split('\n').length` 计（末尾换行算一行），`:35` 超出即失败。
- `packages/` 内不得 import Node 内置模块、跨包只能经 `@hearth/<pkg>` 根入口（禁 `@hearth/<pkg>/…` 深路径）：`tools/check-boundaries.mjs:39-40`，只对 `packages/*/src` 的 TypeScript 生效（`:36`）。
- TypeScript：可擦除语法 `tsconfig.base.json:17`（`erasableSyntaxOnly`）、`strict` `:8`、ESM `nodenext` `:6-7` 加 `package.json` 的 `"type": "module"`、相对导入带 `.ts` 扩展名（`:16` `allowImportingTsExtensions`；例 `src/index.ts:3`）。「禁 `any`」是 `AGENTS.md` §5 的规则，`tsconfig` 无对应开关。
- 测试：`node:test`（`test/f1-01-scene.test.ts:2`）；文件名对应需求编号（`f1-01-…` ↔ `docs/requirements/SRS-FR.md:12` 的 F1-01）。

## 测试方法

- `test/`（7 个 `*.test.ts`）：`f1-01-scene`、`f1-08-profiles`、`f1-09-benchmark`、`f1-09-generator`、`f1-10-scene-io`、`f12-privacy`、`f14-01-drills`。
- 运行命令：根目录 `npm test`（`package.json:27`，`node --test`）。测试只在 GitHub Actions 上跑（I-005；`.github/workflows/ci.yml:32`），本机不跑。

## 规格

- `docs/specs/scene-benchmark.md` — 通用场景与基准库（F1 / F16）；`benchmark/` 的来源（`:5`）。
- `docs/specs/drills.md` — 演练剧本库（F14-01 / F6-08–F6-10）；`presets/scenarios.ts` 的 `DRILLS`（`:3`）。
- `docs/specs/floorplan-import.md` — 户型图导入（F16-01 / F16-04 / F16-09）；`scene-io.ts`（`:3`）。

> 本卡只做导航，细节以源码与 `docs/specs/` 为准。

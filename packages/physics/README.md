# @hearth/physics

## 用途

`@hearth/physics` 结算传感器与人体之间的链路质量，并生成由它导出的地图（`src/index.ts:1`）：几何、遮挡、菲涅尔区、墙体衰减、干扰场 → 链路质量分（`package.json` 描述；`docs/architecture/overview.md:77`）。

## 接口（公共入口）

- 几何（`geom.ts`）：`segSegHit` `segRectHit` `pointInPolygon` `pointInRect` `distPointSeg` `angleDiffDeg`
- 导航栅格（`grid.ts`）：`buildGrid` `zoneCells` `CELL_WALK` `CELL_BLOCKED` `NavGrid`
- 上下文（`context.ts`）：`buildContext` `privacyMaxAt` `PhysicsContext` `PrivacyMask`
- 射线与链路（`trace.ts` / `link.ts`）：`traceRay` `evaluateLink` `LinkQuality` `PORTAL_RADIUS_M`
- 覆盖图（`coverage.ts`）：`sensorField` `levelMap` `fuseLevels` `privacyExposure` `QUALITY_FLOOR` `CAPABILITY_USES`
- 三维体素（`volume.ts` / `volumeCoverage.ts`）：`buildVolumeModel` `occupancyAt` `volumeSummary` `buildVolumeTargets` `volumeLevelMap` `targetIndicesForRequirement`

其余见 `src/index.ts`。

## 依赖

- 依赖：`@hearth/spec`、`@hearth/catalog`（`package.json` 的 `dependencies`）。
- 被谁用：`@hearth/planner`（`packages/planner/src/index.ts:7-9`）、`@hearth/sim`、`@hearth/hub`、`@hearth/web`（各自的 `package.json` `dependencies`）。

## 不变量

- 行数：`src/` 下 `.ts` / `.mjs` / `.css` 文件 ≤ 499 行内容（`tools/check-boundaries.mjs:11` `MAX_LINES = 500`，`:34` 按 `split('\n').length` 计，`:35` 超出即失败）。
- `packages/` 内不得 import Node 内置模块、跨包只能经 `@hearth/<pkg>` 根入口：`tools/check-boundaries.mjs:39-40`（只查 `packages/*/src` 的 TypeScript，`:36`）；本包的跨包依赖只有 `@hearth/spec`、`@hearth/catalog`（`package.json`）。
- TypeScript：可擦除语法 `tsconfig.base.json:17`（`erasableSyntaxOnly`）、`strict` `:8`、ESM `nodenext` `:6-7` 加 `package.json` 的 `"type": "module"`、相对导入带 `.ts` 扩展名（`:16` `allowImportingTsExtensions`；例 `src/index.ts:3`）。「禁 `any`」是 `AGENTS.md` §5 的规则，`tsconfig` 无对应开关。
- 测试：`node:test`（`test/f2-04-link.test.ts:2`）；文件名对应需求编号（`f2-04-…` ↔ `docs/requirements/SRS-FR.md:30` 的 F2-04）。

## 测试方法

- `test/`（2 个 `*.test.ts`）：`f2-04-link`、`f3-09-volume`。
- 运行命令：根目录 `npm test`（`package.json:27`，`node --test`）。测试只在 GitHub Actions 上跑（I-005；`.github/workflows/ci.yml:32`），本机不跑。

## 规格

- 无专属规格文件。`docs/specs/spatial3d.md` 三维体素构造与自适应部署（F3-09 / F10）：`volume.ts`、`volumeCoverage.ts`（`:3`、`:13`、`:25`）。
- `docs/specs/planner.md`（F2 / F3）：规划器用本包 `buildContext`、`sensorField` 等结算覆盖与隐私（`packages/planner/src/index.ts:7-9`）。
- `docs/specs/sim.md`（F4-02 / F14）：仿真观测模型用 `evaluateLink`（`:29`）。
- 需求条目：`docs/requirements/SRS-FR.md:30`（F2-04 物理可达性结算）。

> 本卡只做导航，细节以源码与 `docs/specs/` 为准。

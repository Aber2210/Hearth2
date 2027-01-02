# @hearth/planner

## 用途

`@hearth/planner` 为一个家庭选择感知技术与安装位置（`src/index.ts:1`；F2、F3）：技术选型与布点优化，带约束的多目标（`package.json` 描述；`docs/architecture/overview.md:78`）。

## 接口（公共入口）

直接导出在 `src/index.ts:17-269`，另有 11 条 `export *`（`:271-281`）；导出名远超 30 个，按主题只列常用的：

- 主流程：`plan` `PlanOptions` `PlanResult` `settle` `eligibleTechnologies`
- 候选位（`candidates.ts`）：`Candidate` `CandidatePlacement`
- 方案族与论证（`families.ts` / `argument.ts`）：`FAMILIES` `familyEligibility` `topPlansForFamily` `compareFamilies` `sensitivityReport`
- 模态专项模型：`cameraCoverageReport`（`camera-model.ts`）`throughWallReport`（`through-wall.ts`）`fusionReport`（`fusion-model.ts`）
- 部署卡与验收（`deployment.ts`）：`deploymentCard` `evaluateAcceptance`
- 对抗评估（`adversary.ts`）：`adversaryReport` `ADVERSARY_PROFILES`
- 运行期自适配（`runtime.ts` / `runtimeSnapshot.ts`）：`createRuntimeAdaptation` `RuntimeAdaptation`
- 三维自适应（`adaptive3d.ts`）：`planAdaptive3D`

其余见 `src/index.ts`。

## 依赖

- 依赖：`@hearth/spec`、`@hearth/catalog`、`@hearth/physics`（`package.json` 的 `dependencies`；`src/index.ts:3-13`）。
- 被谁用：`@hearth/hub`、`@hearth/web`（各自的 `package.json` `dependencies`）；`@hearth/fusion` 只在 `devDependencies` 里列了它（测试用）。

## 不变量

- 行数：`src/` 下 `.ts` / `.mjs` / `.css` 文件 ≤ 499 行内容（`tools/check-boundaries.mjs:11` `MAX_LINES = 500`，`:34` 按 `split('\n').length` 计，`:35` 超出即失败）。
- `packages/` 内不得 import Node 内置模块、跨包只能经 `@hearth/<pkg>` 根入口：`tools/check-boundaries.mjs:39-40`（只查 `packages/*/src` 的 TypeScript，`:36`）；本包的跨包依赖见上（`package.json`）。
- TypeScript：可擦除语法 `tsconfig.base.json:17`（`erasableSyntaxOnly`）、`strict` `:8`、ESM `nodenext` `:6-7` 加 `package.json` 的 `"type": "module"`、相对导入带 `.ts` 扩展名（`:16` `allowImportingTsExtensions`；例 `src/index.ts:14`）。「禁 `any`」是 `AGENTS.md` §5 的规则，`tsconfig` 无对应开关。
- 测试：`node:test`（`test/f2-03-planner.test.ts:4`）；文件名对应需求编号（`f2-03-…` ↔ `docs/requirements/SRS-FR.md:29` 的 F2-03）。

## 测试方法

- `test/`（15 个 `*.test.ts`）：`f1-05-constraints`、`f1-06-privacy-strip-rescan`、`f16-05-argument`、`f16-06-modals`、`f16-07-deployment`、`f2-03-planner`、`f2-07-calibration-plan`、`f3-01-candidates`、`f3-07-runtime`、`f3-07-runtime-history-clear`、`f3-07-runtime-snapshot`、`f3-08-adversary`、`f3-08-adversary-joint`、`f3-08-adversary-topn`、`f3-09-adaptive3d`。
- 运行命令：根目录 `npm test`（`package.json:27`，`node --test`）。测试只在 GitHub Actions 上跑（I-005；`.github/workflows/ci.yml:32`），本机不跑。

## 规格

- `docs/specs/planner.md` — @hearth/planner（F2 / F3）：流程、候选位、评分、搜索、隐私、输出、标定（§10）、运行期自适配（§11）。
- `docs/specs/argumentation.md` — 方案族论证、模态专项模型与部署卡（F16-05 / F16-06 / F16-07）。
- `docs/specs/spatial3d.md` — 三维体素构造与自适应部署（F3-09 / F10）；`adaptive3d.ts` 的 `planAdaptive3D`（`:3`）。
- `docs/specs/scene-benchmark.md` §5 与模态方案的关系（`:220`）。

> 本卡只做导航，细节以源码与 `docs/specs/` 为准。

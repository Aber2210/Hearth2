# @hearth/fusion

## 用途

`@hearth/fusion` 把多个传感器合成一张“谁在哪里、哪里不对”的图（`src/index.ts:1`；F5、F6）：数据关联、跟踪、姿态、体征、异常事件（`package.json` 描述；`docs/architecture/overview.md:80`）。

## 接口（公共入口）

`src/index.ts:3-19` 的导出按源文件分组：

- 引擎（`engine.ts`）：`createFusion` `Fusion` `FusionOptions`
- 帧与轨迹类型（`types.ts`）：`FusionFrame` `TrackState` `TrackView` `AnomalyEvent` `AnomalyType` `AnomalyPhase` `Severity` `ANOMALY_TYPES` `SEVERITIES` `neverAgoS`
- 异常规则（`anomaly.ts`）：`createAnomalyMonitor` `DEFAULT_THRESHOLDS` `FusionThresholds` `SensorBrief`
- 传感器健康（`health.ts`）：`createSensorHealthMonitor` `DEFAULT_HEALTH_THRESHOLDS` `isMalformedReport` `SensorHealthView`
- 作息基线（`routine.ts`）：`createRoutineBaseline` `DEFAULT_ROUTINE_THRESHOLDS` `RoutineBaselineView`
- 关联（`associate.ts`）：`assignRows`

## 依赖

- 依赖：`@hearth/spec`、`@hearth/catalog`（`package.json` 的 `dependencies`；`devDependencies` 里的 planner、sim 只供测试）。
- 被谁用：`@hearth/protocol`（`packages/protocol/src/index.ts:97` 再导出其 `AnomalyEvent`、`TrackView`）、`@hearth/hub`、`@hearth/web`（各自的 `package.json` `dependencies`）。

## 不变量

- 行数：`src/` 下 `.ts` / `.mjs` / `.css` 文件 ≤ 499 行内容（`tools/check-boundaries.mjs:11` `MAX_LINES = 500`，`:34` 按 `split('\n').length` 计，`:35` 超出即失败）。
- `packages/` 内不得 import Node 内置模块、跨包只能经 `@hearth/<pkg>` 根入口：`tools/check-boundaries.mjs:39-40`（只查 `packages/*/src` 的 TypeScript，`:36`）；本包的跨包依赖见上（`package.json`）。
- TypeScript：可擦除语法 `tsconfig.base.json:17`（`erasableSyntaxOnly`）、`strict` `:8`、ESM `nodenext` `:6-7` 加 `package.json` 的 `"type": "module"`、相对导入带 `.ts` 扩展名（`:16` `allowImportingTsExtensions`；例 `src/index.ts:3`）。「禁 `any`」是 `AGENTS.md` §5 的规则，`tsconfig` 无对应开关。
- 测试：`node:test`（`test/f5-01-count.test.ts:3`）；文件名对应需求编号（`f5-01-…` ↔ `docs/requirements/SRS-FR.md:64` 的 F5-01）。

## 测试方法

- `test/`（16 个 `*.test.ts` + 公共夹具 `drills.ts`，`:1-2`）：`f5-01-count`、`f5-02-tracking`、`f5-03-associate`、`f5-04-identity`、`f5-07-routine-baseline`、`f5-08-multiperson`、`f5-08-nonhuman`、`f5-09-sensor-health`、`f6-04-anomaly`、`f6-06-apnea`、`f6-10-routine`、`f7-01-severity`、`f7-06-alert-advice`、`f7-07-evidence`、`f12-06-privacy-pause`、`f14-01-drill-alerts`。
- 运行命令：根目录 `npm test`（`package.json:27`，`node --test`）。测试只在 GitHub Actions 上跑（I-005；`.github/workflows/ci.yml:32`），本机不跑。

## 规格

- `docs/specs/fusion.md` — @hearth/fusion（F5 / F6 / F7-01 / F7-07）：入口、源文件职责、§12 健康管理、§13 作息基线。
- `docs/specs/drills.md` — 演练剧本库（F14-01 / F6-08–F6-10）；引用 `packages/fusion/src`。
- `docs/specs/scene-benchmark.md` — 通用场景与基准库（F1 / F16）；`@hearth/fusion` 列为下游（`:5`）。

> 本卡只做导航，细节以源码与 `docs/specs/` 为准。

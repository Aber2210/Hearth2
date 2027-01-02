# @hearth/sim

## 用途

`@hearth/sim` 是数字孪生：按剧本行动的人，以及每个已规划的传感器会就他们报告什么（`src/index.ts:1`；F4-02）。`package.json` 描述为“人员运动/姿态/体征 + 各技术传感器观测模型”的仿真；`docs/architecture/overview.md:79`。

## 接口（公共入口）

`src/index.ts:3-10` 的导出全部列出：

- 编排（`simulation.ts`）：`createSimulation` `Simulation` `SimFrame` `SimOptions` `DT_S`
- 传感器观测（`sensors.ts`）：`createSensors` `observe` `tagAdherenceOf` `SimSensor` `MOTION_THRESHOLD_MPS` `VITAL_WINDOW_S`
- 人员（`people.ts`）：`createPeople` `stepPeople` `findPath` `meanVitals` `viewOf` `PersonState` `PersonView`
- 种子随机（`rng.ts`）：`createRng` `hashSeed` `Rng`

## 依赖

- 依赖：`@hearth/spec`、`@hearth/catalog`、`@hearth/physics`（`package.json` 的 `dependencies`）。
- 被谁用：`@hearth/hub`、`@hearth/web`（各自的 `package.json` `dependencies`）；`@hearth/protocol` 只在 `devDependencies` 里列了它（测试用）。

## 不变量

- 行数：`src/` 下 `.ts` / `.mjs` / `.css` 文件 ≤ 499 行内容（`tools/check-boundaries.mjs:11` `MAX_LINES = 500`，`:34` 按 `split('\n').length` 计，`:35` 超出即失败）。
- `packages/` 内不得 import Node 内置模块、跨包只能经 `@hearth/<pkg>` 根入口：`tools/check-boundaries.mjs:39-40`（只查 `packages/*/src` 的 TypeScript，`:36`）；本包的跨包依赖见上（`package.json`）。
- TypeScript：可擦除语法 `tsconfig.base.json:17`（`erasableSyntaxOnly`）、`strict` `:8`、ESM `nodenext` `:6-7` 加 `package.json` 的 `"type": "module"`、相对导入带 `.ts` 扩展名（`:16` `allowImportingTsExtensions`；例 `src/index.ts:3`）。「禁 `any`」是 `AGENTS.md` §5 的规则，`tsconfig` 无对应开关。
- 随机性带种子（`AGENTS.md` §5）：`createRng` / `hashSeed`（`src/index.ts:9`）。测试用 `node:test`（`test/f4-02-sim.test.ts:3`）；文件名对应需求编号（`f4-02-…` ↔ `docs/requirements/SRS-FR.md:54` 的 F4-02）。

## 测试方法

- `test/`（3 个 `*.test.ts`）：`f1-04-events`、`f4-02-sim`、`f5-08-pets`。
- 运行命令：根目录 `npm test`（`package.json:27`，`node --test`）。测试只在 GitHub Actions 上跑（I-005；`.github/workflows/ci.yml:32`），本机不跑。

## 规格

- `docs/specs/sim.md` — @hearth/sim（F4-02 / F14）：入口、源文件与测试。
- `docs/specs/drills.md` — 演练剧本库（F14-01 / F6-08–F6-10）；`simulation.ts` 按剧本逐步推进（`:3`）。
- `docs/specs/scene-benchmark.md` — 通用场景与基准库（F1 / F16）；`@hearth/sim` 列为下游（`:5`）。

> 本卡只做导航，细节以源码与 `docs/specs/` 为准。

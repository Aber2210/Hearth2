# @hearth/catalog

## 用途

`@hearth/catalog` 是室内成像与感知技术库（31 种）加上它依赖的墙体材料衰减表与干扰表（`src/index.ts:1`；`package.json` 描述；`docs/architecture/overview.md:76`）。

## 接口（公共入口）

- 技术库（`registry.ts`，经 `src/index.ts:13` 导出）：`TECHS` `getTech` `availableTechs`（F2-02 可得性过滤，`src/index.ts:22-26`）`unitCostMid` `economyOf` `radarOf`
- 技术类型（`types.ts`）：`Tech`（zod schema，`src/types.ts:55`；同名类型 `:99`，入口里别名为 `TechType`，`src/index.ts:15`）`Modality` `Wave` `CoverageModel` `CalibrationParameter`
- 材料与干扰（`materials.ts` / `interference.ts`）：`MATERIALS` `RF_BANDS` `wallAttenuationDb` `furnitureRfDb` `obliquityFactor` `INTERFERENCE_INFO` `interferenceDb` `radioBandFactor`
- 射频合规（`rfCompliance.ts`，`src/index.ts:19` 整文件再导出）：`RF_MODULE_POLICY` `needsCertifiedRadioModule` `isRadioTransmitter`
- 参数标定（`calibration.ts`，`src/index.ts:20` 整文件再导出）：`calibrate` `applyCalibration` `supportsCalibrationParameter` `CalibrationRecord` `CalibrateOptions`

其余见 `src/index.ts`。

## 依赖

- 依赖：`@hearth/spec`、zod（`package.json` 的 `dependencies`）。
- 被谁用：`@hearth/physics`、`@hearth/planner`、`@hearth/sim`、`@hearth/fusion`、`@hearth/hub`、`@hearth/web`（各自的 `package.json` `dependencies`）。

## 不变量

- 行数：`src/` 下 `.ts` / `.mjs` / `.css` 文件 ≤ 499 行内容（`tools/check-boundaries.mjs:11` `MAX_LINES = 500`，`:34` 按 `split('\n').length` 计，`:35` 超出即失败）。
- `packages/` 内不得 import Node 内置模块、跨包只能经 `@hearth/<pkg>` 根入口：`tools/check-boundaries.mjs:39-40`（只查 `packages/*/src` 的 TypeScript，`:36`）；本包的跨包依赖只有 `@hearth/spec`（`package.json`）。
- TypeScript：可擦除语法 `tsconfig.base.json:17`（`erasableSyntaxOnly`）、`strict` `:8`、ESM `nodenext` `:6-7` 加 `package.json` 的 `"type": "module"`、相对导入带 `.ts` 扩展名（`:16` `allowImportingTsExtensions`；例 `src/index.ts:3`）。「禁 `any`」是 `AGENTS.md` §5 的规则，`tsconfig` 无对应开关。
- 测试：`node:test`（`test/f2-01-catalog.test.ts:2`）；文件名对应需求编号（`f2-01-…` ↔ `docs/requirements/SRS-FR.md:27` 的 F2-01）。

## 测试方法

- `test/`（3 个 `*.test.ts`）：`f2-01-catalog`、`f2-07-calibration`、`f12-10-rf-compliance`。
- 运行命令：根目录 `npm test`（`package.json:27`，`node --test`）。测试只在 GitHub Actions 上跑（I-005；`.github/workflows/ci.yml:32`），本机不跑。

## 规格

- 无专属规格文件。`docs/specs/planner.md` §10 技术参数标定（F2-07 / F16-08）以本包 `calibration.ts` 为模块（`:89-91`）。
- `docs/specs/hub-security.md` F12-10 射频合规模块清单 `rfCompliance.ts`（`:335`）；配套文档 `docs/compliance/rf-compliance.md`。
- `docs/specs/scene-benchmark.md` §3 参数包络：墙体有效衰减默认来自本包参数表（`:110`）。
- 需求条目：`docs/requirements/SRS-FR.md:27`（F2-01 技术库）、`:28`（F2-02 可得性过滤）、`:33`（F2-07 参数标定）、`:167`（F12-10）。

> 本卡只做导航，细节以源码与 `docs/specs/` 为准。

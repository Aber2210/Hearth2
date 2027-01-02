// `npm run bench:weekly` — seeded benchmark soak (the multi-day false-alarm run plugs in at WU-021+).
import { generateCase, HOME_IDS, interiorAreaM2, validateScenarioEvents } from '@hearth/spec';

const args = process.argv.slice(2);
const seedsArg = args.indexOf('--seeds');
const seeds = seedsArg >= 0 ? Number(args[seedsArg + 1]) : 50;
if (!Number.isInteger(seeds) || seeds < 1) {
  console.error('usage: node tools/bench/run-weekly.mjs [--seeds N]');
  process.exit(1);
}
const started = performance.now();
const homes = new Set();
const overlays = new Set();
const environments = new Set();
const people = new Set();
let events = 0;
let areaSum = 0;

for (let seed = 1; seed <= seeds; seed++) {
  const c = generateCase({ seed });
  validateScenarioEvents(c.scene, c.scenario.events);
  homes.add(c.homeId);
  overlays.add(c.material);
  environments.add(c.environment);
  people.add(c.scenario.actors.length);
  events += c.scenario.events.length;
  areaSum += interiorAreaM2(c.scene);
}

const elapsed = performance.now() - started;
const missingHomes = HOME_IDS.filter((id) => !homes.has(id));
console.log(`基准种子批跑：${seeds} 个 seed，耗时 ${elapsed.toFixed(0)} ms`);
console.log(`覆盖：户型 ${homes.size}/${HOME_IDS.length}，材料 ${overlays.size}/5，环境 ${environments.size}/8，目标档 ${people.size}/9（0–8），事件 ${events} 条`);
console.log(`平均建模面积：${(areaSum / seeds).toFixed(1)} m²`);
if (missingHomes.length > 0) console.log(`未覆盖户型：${missingHomes.join(', ')}（增加 --seeds 或显式指定）`);
console.log('说明：本脚本当前是种子/场景/事件批跑；连续多日（7–14 天）误报长跑与融合评测待接入多日基线场景（F5/F6 后续 WU）。');

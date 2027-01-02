// `npm run bench:multiday` — accelerated multi-day false-alarm baseline (F5-08).
// NOTE: this is a compressed day/night window sample (10 s per window, 2 windows per day), not a continuous
// 24 h real-time soak: it compares pet vs no-pet false alarms with suppression on/off under identical seeds.
import { benchmarkHome, targetScenario, validateScenarioEvents } from '@hearth/spec';
import { plan } from '@hearth/planner';
import { createSimulation } from '@hearth/sim';
import { createFusion } from '@hearth/fusion';

const args = process.argv.slice(2);
const arg = (name, fallback) => {
  const at = args.indexOf(name);
  return at >= 0 ? Number(args[at + 1]) : fallback;
};
const seeds = arg('--seeds', 3);
const days = arg('--days', 7);
const windowS = arg('--window', 10);
if (!Number.isInteger(seeds) || seeds < 1 || !Number.isInteger(days) || days < 1 || !(windowS > 0)) {
  console.error('usage: node tools/bench/run-multiday.mjs [--seeds N] [--days N] [--window S]');
  process.exit(1);
}

const started = performance.now();
const planCache = new Map();
function planFor(scene) {
  if (!planCache.has(scene.id)) planCache.set(scene.id, plan(scene, { coarseCellM: 1, fineCellM: 0.5 }).plan);
  return planCache.get(scene.id);
}

function runWindow(scene, windowPlan, scenario, seed, suppressNonHuman) {
  validateScenarioEvents(scene, scenario.events);
  const sim = createSimulation(scene, windowPlan, scenario, seed, { loop: false });
  const fusion = createFusion(scene, windowPlan, { mode: scenario.mode, suppressNonHuman });
  const raised = [];
  let nonHumanViews = 0;
  while (!sim.finished) {
    const frame = sim.step();
    const out = fusion.step(frame.detections, frame.t);
    for (const track of out.tracks) if (track.nonHuman) nonHumanViews++;
    for (const anomaly of out.anomalies) if (anomaly.phase === 'raised') raised.push(anomaly.type);
  }
  return { raised, nonHumanViews };
}

const totals = {
  control: { windows: 0, anomalies: 0, nonHumanViews: 0, raised: [] },
  pets: { windows: 0, anomalies: 0, nonHumanViews: 0, raised: [] },
  naive: { windows: 0, anomalies: 0, nonHumanViews: 0, raised: [] },
};
const perDayPets = new Map();

for (let seed = 1; seed <= seeds; seed++) {
  const homeId = seed % 2 === 0 ? 'H1' : 'H0';
  const scene = benchmarkHome(homeId);
  const sensorPlan = planFor(scene);
  const people = 1 + (seed % 2);
  const pets = 1 + (seed % 2);
  for (let day = 1; day <= days; day++) {
    let dayPetAnomalies = 0;
    for (let phase = 0; phase < 2; phase++) {
      const mode = phase === 0 ? 'care' : 'night';
      const ws = seed * 10000 + day * 10 + phase;
      const base = targetScenario(scene, people, ws, 0);
      const windowScenario = (petCount) => ({
        ...base, id: `multiday-${ws}-p${petCount}-${mode}`, name: `多日窗口 ${ws}`, mode, durationS: windowS,
        description: `加速多日误报窗口（pets=${petCount}, ${mode}, ${windowS}s）`,
        actors: petCount === 0 ? base.actors : targetScenario(scene, people, ws, petCount).actors,
      });
      const controlScn = windowScenario(0);
      const petScn = windowScenario(pets);
      const control = runWindow(scene, sensorPlan, controlScn, ws, true);
      const pet = runWindow(scene, sensorPlan, petScn, ws, true);
      const naive = runWindow(scene, sensorPlan, petScn, ws, false);
      totals.control.windows++; totals.control.anomalies += control.raised.length;
      totals.control.nonHumanViews += control.nonHumanViews; totals.control.raised.push(...control.raised);
      totals.pets.windows++; totals.pets.anomalies += pet.raised.length;
      totals.pets.nonHumanViews += pet.nonHumanViews; totals.pets.raised.push(...pet.raised);
      totals.naive.windows++; totals.naive.anomalies += naive.raised.length;
      totals.naive.nonHumanViews += naive.nonHumanViews; totals.naive.raised.push(...naive.raised);
      dayPetAnomalies += pet.raised.length;
    }
    perDayPets.set(`${homeId}/seed${seed}/day${day}`, dayPetAnomalies);
  }
}

const rate = (entry) => (entry.windows === 0 ? 0 : entry.anomalies / entry.windows);
const elapsed = performance.now() - started;
const windowCount = totals.control.windows;
console.log(`加速多日误报基线：seeds=${seeds}, days=${days}, 每户每日 2 个 ${windowS}s 昼夜窗口，共 ${windowCount} 窗口，耗时 ${elapsed.toFixed(0)} ms`);
console.log(`无宠对照：误报事件 ${totals.control.anomalies}（${rate(totals.control).toFixed(3)} / 窗口）${totals.control.anomalies ? ` [${totals.control.raised.join(',')}]` : ''}`);
console.log(`有宠（非人抑制开）：误报事件 ${totals.pets.anomalies}（${rate(totals.pets).toFixed(3)} / 窗口），非人轨迹观测 ${totals.pets.nonHumanViews} 次`);
console.log(`有宠（抑制关，对照）：误报事件 ${totals.naive.anomalies}（${rate(totals.naive).toFixed(3)} / 窗口）${totals.naive.anomalies ? ` [${totals.naive.raised.slice(0, 6).join(',')}]` : ''}`);
const byDay = new Map();
for (const [key, count] of perDayPets) {
  const day = key.split('/day')[1];
  byDay.set(day, (byDay.get(day) ?? 0) + count);
}
console.log(`按日（有宠，抑制开）：${[...byDay.entries()].map(([day, count]) => `D${day}=${count}`).join(' ')}`);
const tolerance = Math.max(0, Math.ceil(windowCount * 0.02));
if (totals.pets.anomalies > totals.control.anomalies + tolerance) {
  console.error(`✗ F5-08 失败：有宠误报显著高于无宠（${totals.pets.anomalies} > ${totals.control.anomalies} + ${tolerance}）`);
  process.exit(1);
}
console.log('✓ F5-08：有宠误报未显著高于无宠（抑制开）；脚本为压缩昼夜窗口抽样，非连续 24 h 实时长跑。');

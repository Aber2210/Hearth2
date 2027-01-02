// F3-08 / F14-03 adversarial evaluation: minimum-exposure paths for four evader profiles, numbers + advice.
import assert from 'node:assert/strict';
import test from 'node:test';
import { pointInPolygon } from '@hearth/physics';
import { adversaryReport, compareFamilies, plan } from '@hearth/planner';
import { benchmarkHome } from '@hearth/spec';

const FAST = { coarseCellM: 1, fineCellM: 0.5 } as const;
const PROFILES = ['hug-wall', 'crawl', 'still', 'detour'] as const;

test('F3-08 adversary report computes entry→key-zone worst paths for all profiles with advice and is deterministic', () => {
  const scene = benchmarkHome('H1');
  const result = plan(scene, FAST).plan;
  assert.ok(result.placements.length > 0);
  const report = adversaryReport(scene, result, { cellM: 0.5 });
  assert.equal(report.cellM, 0.5);
  assert.deepEqual(report.profiles, PROFILES);

  const requirementZones = new Set(scene.requirements.map((req) => req.zoneId));
  const targetRooms = scene.rooms.filter((room) => requirementZones.has(room.id));
  assert.ok(targetRooms.length >= 3);
  assert.equal(report.routes.length, scene.entries.length * targetRooms.length);
  assert.ok(report.routes.length > 0);
  assert.ok(report.worst);

  for (const route of report.routes) {
    assert.ok(route.entryIndex >= 0 && route.entryIndex < scene.entries.length);
    const room = targetRooms.find((item) => item.id === route.targetRoomId);
    assert.ok(room);
    assert.equal(route.targetRoomName, room.name);
    assert.equal(route.reachable, true, `${route.targetRoomId} should be reachable`);
    assert.ok(route.path.length >= 1);
    const first = route.path[0];
    const last = route.path[route.path.length - 1];
    assert.ok(first && last);
    const entry = scene.entries[route.entryIndex];
    assert.ok(entry);
    assert.ok(Math.hypot(first[0] - entry[0], first[1] - entry[1]) <= 0.75, 'path starts at the entry cell');
    assert.ok(pointInPolygon(last[0], last[1], room.polygon), 'path ends inside the key room');
    assert.equal(route.profiles.length, PROFILES.length);
    assert.ok(route.profiles.every((profile) => profile.reachable));
    for (const profile of route.profiles) {
      assert.ok(profile.exposureScore >= 0);
      assert.ok(profile.meanExposure >= 0 && profile.meanExposure <= 1);
      assert.ok(profile.maxExposure >= 0 && profile.maxExposure <= 1);
      assert.ok(profile.pathLengthM > 0);
      assert.ok(profile.blindRunM >= 0);
    }
    const candidates = route.profiles
      .slice()
      .sort((a, b) => a.exposureScore - b.exposureScore || a.pathLengthM - b.pathLengthM || PROFILES.indexOf(a.profile) - PROFILES.indexOf(b.profile));
    assert.equal(route.worstProfile, candidates[0]?.profile);
    assert.equal(route.worstProfileLabel, candidates[0]?.label);
    assert.equal(route.exposureScore, candidates[0]?.exposureScore);
    assert.ok(route.meanExposure >= 0 && route.meanExposure <= 1);
    assert.ok(route.maxExposure >= 0 && route.maxExposure <= 1);
    assert.ok(route.pathLengthM > 0);
    assert.ok(Math.abs(route.exposureScore - route.meanExposure * route.pathLengthM) <= 0.06);
    assert.ok(route.suggestions.length >= 1 && route.suggestions.length <= 3);
    for (const suggestion of route.suggestions) {
      assert.ok(suggestion.roomName.length > 0);
      assert.ok(suggestion.pos[0] >= 0 && suggestion.pos[0] <= scene.size[0]);
      assert.ok(suggestion.pos[1] >= 0 && suggestion.pos[1] <= scene.size[1]);
      assert.ok(suggestion.alongPathM >= 0 && suggestion.alongPathM <= route.pathLengthM + 0.01);
      assert.ok(suggestion.segmentExposure >= 0 && suggestion.segmentExposure <= 1);
      assert.match(suggestion.note, /补装/);
      assert.match(suggestion.note, /盲段|最薄弱点/);
    }
  }

  const stealthiest = report.routes
    .filter((route) => route.reachable)
    .slice()
    .sort((a, b) => a.exposureScore - b.exposureScore || a.pathLengthM - b.pathLengthM || a.entryIndex - b.entryIndex)[0];
  assert.ok(stealthiest);
  assert.equal(report.worst.exposureScore, stealthiest.exposureScore);
  assert.equal(report.worst.pathLengthM, stealthiest.pathLengthM);
  assert.equal(report.worst.entryIndex, stealthiest.entryIndex);
  assert.match(report.summary, /最差路径暴露度/);
  assert.match(report.summary, /平均暴露 .*累计暴露 .*最长盲段 .*补点建议/);
  assert.match(report.note, /估算/);
  assert.match(report.note, /不等同实测/);
  assert.deepEqual(adversaryReport(scene, result, { cellM: 0.5 }), report, 'same inputs reproduce the report');
});

test('F14-03 profiles, target options, tagged sensors and blind homes behave as specified', () => {
  const scene = benchmarkHome('H1');
  const result = plan(scene, FAST).plan;

  const subset = adversaryReport(scene, result, { cellM: 0.5, targetRoomIds: ['bedroom'], profileIds: ['crawl', 'detour'] });
  assert.deepEqual(subset.profiles, ['crawl', 'detour']);
  assert.equal(subset.routes.length, scene.entries.length);
  assert.ok(subset.routes.every((route) => route.targetRoomId === 'bedroom' && route.profiles.length === 2));

  // Wall-hugging is cheaper when the wall-cover factor is lower (numbers never increase).
  const wallOff = adversaryReport(scene, result, { cellM: 0.5, targetRoomIds: ['bedroom'], profileIds: ['hug-wall'], wallCoverFactor: 1 });
  const wallOn = adversaryReport(scene, result, { cellM: 0.5, targetRoomIds: ['bedroom'], profileIds: ['hug-wall'], wallCoverFactor: 0.5 });
  assert.ok(wallOff.worst);
  assert.ok(wallOn.worst);
  assert.ok(wallOn.worst.exposureScore <= wallOff.worst.exposureScore + 1e-9);
  assert.ok(wallOn.routes.every((route, index) => route.exposureScore <= (wallOff.routes[index]?.exposureScore ?? 0) + 1e-9));

  // A tag-dependent device cannot see an intruder wearing no tag: exposure stays zero.
  const firstPlacement = result.placements[0];
  assert.ok(firstPlacement);
  const taggedOnly = adversaryReport(scene, { placements: [{ ...firstPlacement, id: 'tag-only', techId: 'ble-aoa' }] }, {
    cellM: 0.5, targetRoomIds: ['bedroom'], profileIds: ['detour'],
  });
  assert.equal(taggedOnly.worst?.exposureScore, 0);
  assert.equal(taggedOnly.worst?.maxExposure, 0);
  assert.ok((taggedOnly.worst?.blindRunM ?? 0) > 0);

  // No sensors at all: every path is blind, still reports numbers and advice.
  const blind = adversaryReport(scene, { placements: [] }, { cellM: 0.5, targetRoomIds: ['bedroom'], profileIds: ['detour'] });
  assert.equal(blind.worst?.exposureScore, 0);
  assert.ok((blind.worst?.blindRunM ?? 0) > 0);
  assert.ok((blind.worst?.suggestions.length ?? 0) >= 1);
  assert.match(blind.worst?.suggestions[0]?.note ?? '', /盲段|最薄弱点/);

  // No entries: nothing to evaluate.
  const noEntry = adversaryReport({ ...scene, entries: [] }, result, { cellM: 0.5 });
  assert.equal(noEntry.routes.length, 0);
  assert.equal(noEntry.worst, undefined);
  assert.match(noEntry.summary, /没有可评估/);
});

test('F3-08 argument report attaches adversary exposure to the recommended plan and can opt out', () => {
  const scene = benchmarkHome('H1');
  const options = { topN: 1, planOptions: FAST, includeModal: false, includeSensitivity: false } as const;
  const report = compareFamilies(scene, options);
  assert.ok(report.adversary?.worst);
  assert.ok(report.adversary.routes.length >= 1);
  assert.ok(report.reasoning.some((line) => line.includes('对抗评估') && line.includes('最差规避路径') && line.includes('补点建议')));
  assert.ok(report.reasoning.some((line) => line.includes(report.adversary?.worst?.worstProfileLabel ?? '?') && line.includes(report.adversary?.worst?.targetRoomName ?? '?')));
  assert.deepEqual(compareFamilies(scene, options), report, 'report with adversary is deterministic');

  const without = compareFamilies(scene, { ...options, includeAdversary: false });
  assert.equal(without.adversary, undefined);
  assert.equal(without.reasoning.some((line) => line.includes('对抗评估')), false);
  assert.ok(without.families.length === report.families.length);
});

test('F3-08 suggestion gains estimate same-profile exposure increase for a simulated add-on sensor', () => {
  const scene = benchmarkHome('H1');
  const blind = adversaryReport(scene, { placements: [] }, {
    cellM: 0.5, targetRoomIds: ['bedroom'], profileIds: ['detour'],
  });
  const worst = blind.worst;
  assert.ok(worst);
  assert.equal(worst.exposureScore, 0);
  assert.ok(worst.suggestions.length >= 1);
  for (const suggestion of worst.suggestions) {
    const gain = suggestion.gain;
    assert.ok(gain, 'default gains are attached');
    assert.equal(gain.techId, 'mmwave-fmcw');
    assert.match(gain.techName, /毫米波/);
    assert.equal(gain.profile, 'detour');
    assert.equal(gain.exposureScoreBefore, 0);
    assert.ok(gain.exposureScoreAfter >= 0);
    assert.ok(gain.objectiveCostBefore >= 0);
    assert.ok(gain.objectiveCostAfter >= gain.objectiveCostBefore - 1e-9);
    assert.ok(gain.objectiveCostGain >= 0);
    assert.ok(Math.abs(gain.objectiveCostGain - Math.max(0, gain.objectiveCostAfter - gain.objectiveCostBefore)) <= 0.002);
    assert.ok(gain.meanExposureBefore >= 0 && gain.meanExposureBefore <= 1);
    assert.ok(gain.meanExposureAfter >= 0 && gain.meanExposureAfter <= 1);
    assert.ok(gain.blindRunBeforeM >= 0 && gain.blindRunAfterM >= 0);
    assert.ok(gain.pathLengthBeforeM > 0 && gain.pathLengthAfterM > 0);
  }
  assert.deepEqual(adversaryReport(scene, { placements: [] }, {
    cellM: 0.5, targetRoomIds: ['bedroom'], profileIds: ['detour'],
  }), blind, 'gain estimation is deterministic');

  const options = { cellM: 0.5, targetRoomIds: ['bedroom'], profileIds: ['detour'] } as const;
  const without = adversaryReport(scene, { placements: [] }, { ...options, includeGains: false });
  assert.ok(without.worst);
  assert.ok(without.worst.suggestions.every((suggestion) => suggestion.gain === undefined));
  assert.equal(without.worst.exposureScore, worst.exposureScore);
  assert.equal(without.summary, blind.summary);

  const pir = adversaryReport(scene, { placements: [] }, { ...options, suggestionTechId: 'pir' });
  assert.equal(pir.worst?.suggestions[0]?.gain?.techId, 'pir');
  assert.match(pir.worst?.suggestions[0]?.gain?.techName ?? '', /红外/);
  assert.ok((pir.worst?.suggestions[0]?.gain?.exposureScoreAfter ?? -1) >= 0);
  assert.ok((pir.worst?.suggestions[0]?.gain?.objectiveCostGain ?? -1) >= 0);
  const tagged = adversaryReport(scene, { placements: [] }, { ...options, suggestionTechId: 'ble-aoa' });
  assert.equal(tagged.worst?.suggestions.every((suggestion) => suggestion.gain === undefined), true);
  const unknown = adversaryReport(scene, { placements: [] }, { ...options, suggestionTechId: 'no-such-tech' });
  assert.equal(unknown.worst?.suggestions.every((suggestion) => suggestion.gain === undefined), true);

  const result = plan(scene, FAST).plan;
  const report = adversaryReport(scene, result, { cellM: 0.5 });
  let positiveGains = 0;
  for (const route of report.routes) {
    for (const suggestion of route.suggestions) {
      if (suggestion.gain === undefined) continue;
      assert.equal(suggestion.gain.profile, route.worstProfile);
      assert.ok(suggestion.gain.objectiveCostAfter >= suggestion.gain.objectiveCostBefore - 1e-9);
      assert.ok(suggestion.gain.objectiveCostGain >= 0);
      if (suggestion.gain.objectiveCostGain > 0) positiveGains += 1;
    }
  }
  assert.ok(positiveGains >= 1, 'at least one suggested add-on sensor raises the same-profile worst-path score');
  const compare = compareFamilies(scene, { topN: 1, planOptions: FAST, includeModal: false, includeSensitivity: false });
  assert.ok(compare.reasoning.some((line) => line.includes('补点增益') && line.includes('mmwave-fmcw') && line.includes('单点估算')));
  const noAdversary = compareFamilies(scene, {
    topN: 1, planOptions: FAST, includeModal: false, includeSensitivity: false, includeAdversary: false,
  });
  assert.equal(noAdversary.reasoning.some((line) => line.includes('补点增益')), false);
});

test('F3-08/F14-03 adversary comparison ranks each family recommended plan by worst-path exposure (WU-120)', () => {
  const scene = benchmarkHome('H1');
  const options = { topN: 1, planOptions: FAST, includeModal: false, includeSensitivity: false } as const;
  const report = compareFamilies(scene, options);
  const families = report.adversaryFamilies;
  assert.ok(families && families.length >= 2);
  const withRecommended = report.families.filter((family) => family.recommendedPlanId !== undefined);
  assert.equal(families.length, withRecommended.length);
  assert.deepEqual(families.map((item) => item.family).sort(), withRecommended.map((family) => family.family).sort());
  assert.deepEqual(families.map((item) => item.rank), families.map((_, index) => index + 1));
  for (let index = 1; index < families.length; index += 1) {
    const prev = families[index - 1];
    const cur = families[index];
    assert.ok(prev && cur);
    const ordered = prev.exposureScore > cur.exposureScore
      || (prev.exposureScore === cur.exposureScore && (prev.meanExposure > cur.meanExposure
        || (prev.meanExposure === cur.meanExposure && prev.blindRunM <= cur.blindRunM)));
    assert.ok(ordered, `family ${prev.family} should rank before ${cur.family}`);
  }
  for (const item of families) {
    const family = report.families.find((candidate) => candidate.family === item.family);
    assert.ok(family);
    assert.equal(family.label, item.label);
    assert.equal(family.recommendedPlanId, item.planId);
    const entry = family.plans.find((planCandidate) => planCandidate.id === item.planId);
    assert.ok(entry);
    const direct = adversaryReport(scene, { placements: entry.plan.placements }, { cellM: 0.5 });
    assert.equal(item.routeCount, direct.routes.length);
    assert.equal(item.reachableRoutes, direct.routes.filter((route) => route.reachable).length);
    assert.equal(item.exposureScore, direct.worst?.exposureScore ?? 0);
    assert.equal(item.meanExposure, direct.worst?.meanExposure ?? 0);
    assert.equal(item.maxExposure, direct.worst?.maxExposure ?? 0);
    assert.equal(item.blindRunM, direct.worst?.blindRunM ?? 0);
    assert.equal(item.pathLengthM, direct.worst?.pathLengthM ?? 0);
    assert.equal(item.suggestionCount, direct.worst?.suggestions.length ?? 0);
    assert.equal(item.worstProfile, direct.worst?.worstProfile);
    const gains = (direct.worst?.suggestions ?? [])
      .map((suggestion) => suggestion.gain?.objectiveCostGain)
      .filter((gain): gain is number => gain !== undefined);
    assert.equal(item.suggestionsWithGain, gains.length);
    assert.ok(Math.abs(item.bestSuggestionGain - Math.max(0, ...gains)) <= 0.002);
    if (item.family === report.recommendedFamily) {
      assert.equal(item.planId, report.recommendedPlanId);
      assert.equal(item.exposureScore, report.adversary?.worst?.exposureScore ?? -1);
    }
  }
  const top = families[0];
  assert.ok(top);
  const recommended = families.find((item) => item.family === report.recommendedFamily);
  assert.ok(recommended);
  const comparisonLine = report.reasoning.find((line) => line.includes('对抗暴露逐族对比'));
  assert.ok(comparisonLine);
  assert.ok(comparisonLine.includes(`对抗防护最优为「${top.label}」${top.planId}`));
  assert.ok(comparisonLine.includes(`综合推荐「${recommended.label}」${recommended.planId} 排第 ${recommended.rank}`));
  assert.ok(comparisonLine.includes('#1'));
  assert.deepEqual(compareFamilies(scene, options), report, 'family comparison is deterministic');

  const agentOnly = compareFamilies(scene, { ...options, includeAdversaryFamilies: false });
  assert.ok(agentOnly.adversary?.worst);
  assert.equal(agentOnly.adversaryFamilies, undefined);
  assert.equal(agentOnly.reasoning.some((line) => line.includes('对抗暴露逐族对比')), false);
  assert.equal(agentOnly.reasoning.some((line) => line.includes('对抗评估')), true);

  const off = compareFamilies(scene, { ...options, includeAdversary: false });
  assert.equal(off.adversary, undefined);
  assert.equal(off.adversaryFamilies, undefined);
  assert.equal(off.reasoning.some((line) => line.includes('对抗暴露逐族对比')), false);

  const noEntries = compareFamilies({ ...scene, entries: [] }, options);
  assert.ok(noEntries.adversaryFamilies && noEntries.adversaryFamilies.length >= 2);
  assert.ok(noEntries.adversaryFamilies.every((item) => item.exposureScore === 0 && item.reachableRoutes === 0 && item.worstProfile === undefined));
  assert.deepEqual(noEntries.adversaryFamilies.map((item) => item.rank), noEntries.adversaryFamilies.map((_, index) => index + 1));
});

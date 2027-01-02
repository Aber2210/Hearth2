// 3D voxel/coverage overlay legend browser E2E scenario (WU-189 / WU-203 / WU-233 / WU-246 / WU-254): on the offline
// live page, toggle 3D voxels, wait for the worker overlay, check legend counts, palette/filters, and downloads;
// WU-254 repeats the overlay and export on the online owner page against the running hub.
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { assert, clickCheckboxByLabel, clickEnabledButton, waitFor, waitForText } from '../smoke-helpers.mjs';

const setSelect = (page, label, value) => page.evaluate(`(() => {
  const select = Array.from(document.querySelectorAll('select')).find((node) => node.getAttribute('aria-label') === ${JSON.stringify(label)});
  if (!select) return false;
  const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set;
  setter.call(select, ${JSON.stringify(value)});
  select.dispatchEvent(new Event('change', { bubbles: true }));
  return true;
})()`);

const legendInfo = (page) => page.evaluate(`(() => {
  const legend = document.querySelector('.voxel-legend');
  if (!legend) return null;
  const hint = Array.from(document.querySelectorAll('span.hint')).map((node) => node.innerText || '').find((text) => text.includes('体素') && text.includes('3D 目标'))?.trim() || '';
  const chips = Array.from(legend.querySelectorAll('.voxel-chip')).map((chip) => ({
    text: (chip.innerText || '').trim(),
    title: chip.getAttribute('title') || '',
    color: chip.querySelector('i')?.style.background || '',
  }));
  const number = (pattern) => {
    const match = pattern.exec(hint);
    return match ? Number(match[1]) : -1;
  };
  const details = legend.querySelector('.voxel-targets');
  return {
    hint,
    chips,
    targetCount: number(/3D 目标 (\\d+)/),
    requiredTargets: number(/监护 (\\d+)/),
    metTargets: number(/达标 (\\d+)/),
    palette: Array.from(document.querySelectorAll('select')).find((node) => node.getAttribute('aria-label') === '3D 色阶')?.value || null,
    filterButtons: legend.querySelectorAll('button').length,
    activeFilters: legend.querySelectorAll('button.on').length,
    targets: details ? {
      open: details.open === true,
      summary: (details.querySelector('summary')?.textContent || '').trim(),
      items: Array.from(details.querySelectorAll('li')).map((node) => (node.textContent || '').trim()),
    } : null,
  };
})()`);

const countSum = (info) => info.chips
  .map((chip) => {
    const match = /· (\d+)$/.exec(chip.text);
    return match ? Number(match[1]) : -1;
  })
  .reduce((sum, count) => sum + count, 0);

const TARGET_ITEM = /^目标 #\d+ · (站立|坐姿|地面躺卧|家具上躺卧) · \(\d+\.\d, \d+\.\d, h=\d+\.\d m\) · 等级 (?:\d+\.\d|—) \/ 需 \d+ · (达标|未达标|未监护)$/;

const targetOutcomes = (items) => ({
  met: items.filter((text) => text.endsWith(' · 达标')).length,
  unmet: items.filter((text) => text.endsWith(' · 未达标')).length,
  unmonitored: items.filter((text) => text.endsWith(' · 未监护')).length,
});

const checkTargetDetails = (info, label) => {
  assert(info.targets !== null, `${label}：缺少 .voxel-targets 逐目标明细`);
  if (!info.targets) return;
  const summary = /^逐目标数值标注（(\d+) 个 · 监护 (\d+) · 达标 (\d+)）$/.exec(info.targets.summary);
  assert(summary !== null, `${label}：逐目标明细摘要格式不符：${info.targets.summary}`);
  if (!summary) return;
  assert(
    Number(summary[1]) === info.targetCount && Number(summary[2]) === info.requiredTargets && Number(summary[3]) === info.metTargets,
    `${label}：逐目标明细摘要应等于提示的目标/监护/达标数：${info.targets.summary} vs ${info.targetCount}/${info.requiredTargets}/${info.metTargets}`,
  );
  const items = info.targets.items;
  assert(items.length === info.targetCount, `${label}：逐目标明细应有 ${info.targetCount} 条，实际 ${items.length}`);
  const broken = items.filter((text) => !TARGET_ITEM.test(text));
  assert(broken.length === 0, `${label}：逐目标文案格式不符：${JSON.stringify(broken.slice(0, 2))}`);
  const counts = targetOutcomes(items);
  assert(
    counts.met === info.metTargets && counts.unmet === info.requiredTargets - info.metTargets && counts.unmonitored === info.targetCount - info.requiredTargets,
    `${label}：逐目标达标类计数与提示不符：${JSON.stringify(counts)} vs 目标 ${info.targetCount}/监护 ${info.requiredTargets}/达标 ${info.metTargets}`,
  );
  assert(counts.met + counts.unmet + counts.unmonitored === info.targetCount, `${label}：逐目标三类计数之和应等于目标数`);
};

const waitOverlayIdle = (page, condition, label) => waitFor(async () => {
  const info = await legendInfo(page);
  return info !== null && condition(info) ? info : null;
}, label, 30000);

const safeExportName = (value) => String(value).replace(/[^A-Za-z0-9_-]+/g, '_').replace(/^_+|_+$/g, '') || 'scene';

const clearDownloads = (dir) => {
  if (!existsSync(dir)) return;
  for (const name of readdirSync(dir)) rmSync(join(dir, name), { recursive: true, force: true });
};

const waitExportJson = (dir, check, label) => waitFor(() => {
  if (!existsSync(dir)) return null;
  for (const name of readdirSync(dir)) {
    if (!name.endsWith('.json')) continue;
    try {
      const parsed = JSON.parse(readFileSync(join(dir, name), 'utf8'));
      if (check(parsed)) return { name, parsed };
    } catch {
      // The file may still be flushing.
    }
  }
  return null;
}, label, 20000);

const verifyVoxelExport = (exported, info, label) => {
  const { name, parsed } = exported;
  const suffix = parsed.filterRequirementId === null
    ? (parsed.filterRequirementIds.length === 0 ? '' : `-${safeExportName(parsed.filterRequirementIds.join('+'))}`)
    : `-${safeExportName(parsed.filterRequirementId)}`;
  assert(
    name === `${safeExportName(parsed.sceneId)}-voxel-overlay${suffix}.json`,
    `${label}：导出文件名不符：${name}`,
  );
  assert(
    parsed.schemaVersion === 1 && typeof parsed.sceneId === 'string' && parsed.sceneId.length > 0,
    `${label}：导出 schemaVersion/sceneId 不符`,
  );
  assert(
    parsed.stats?.cellM === 0.5 && parsed.stats?.targetCount === info.targetCount,
    `${label}：导出统计目标数不符`,
  );
  assert(
    parsed.stats?.requiredTargets === info.requiredTargets && parsed.stats?.metTargets === info.metTargets,
    `${label}：导出统计监护/达标数不符`,
  );
  const ratio = parsed.stats.requiredTargets === 0 ? 0 : parsed.stats.metTargets / parsed.stats.requiredTargets;
  assert(Math.abs(parsed.stats.coverageRatio - ratio) < 1e-9, `${label}：导出覆盖率不符`);
  assert(Array.isArray(parsed.legend) && parsed.legend.length === 6, `${label}：导出图例应为 6 档`);
  for (const [index, item] of parsed.legend.entries()) {
    assert(
      item.level === index && typeof item.label === 'string' && item.label.length > 0
        && /^#[0-9a-f]{6}$/.test(item.color ?? ''),
      `${label}：导出图例第 ${index} 档字段非法`,
    );
    assert(
      (info.chips[index]?.text ?? '').includes(item.label),
      `${label}：导出图例第 ${index} 档标签与页面不符：${JSON.stringify(info.chips[index]?.text)}`,
    );
  }
  assert(Array.isArray(parsed.requirements) && parsed.requirements.length >= 1, `${label}：导出应含需求摘要`);
  for (const item of parsed.requirements) {
    assert(
      typeof item.requirementId === 'string' && item.requirementId.length > 0
        && typeof item.zoneId === 'string' && item.zoneId.length > 0
        && typeof item.zoneName === 'string' && item.zoneName.length > 0
        && typeof item.capabilityLabel === 'string' && item.capabilityLabel.length > 0
        && typeof item.label === 'string' && item.label.length > 0
        && Number.isFinite(item.minLevel),
      `${label}：导出需求摘要字段非法：${JSON.stringify(item)}`,
    );
    assert(
      Number.isInteger(item.targetCount) && item.targetCount >= 0 && Number.isInteger(item.met) && item.met >= 0
        && item.met <= item.targetCount && Number.isFinite(item.ratio) && item.ratio >= 0 && item.ratio <= 1
        && Number.isFinite(item.satisfaction),
      `${label}：导出需求统计非法：${JSON.stringify(item)}`,
    );
  }
  assert(
    Array.isArray(parsed.targets) && parsed.targets.length === info.targetCount,
    `${label}：导出逐目标数应为 ${info.targetCount}，实际 ${parsed.targets?.length}`,
  );
  for (const target of parsed.targets) {
    assert(
      Number.isInteger(target.index) && Number.isFinite(target.x) && Number.isFinite(target.y)
        && Number.isFinite(target.h) && (target.level === null || Number.isFinite(target.level))
        && Number.isFinite(target.need) && typeof target.state === 'string' && target.state.length > 0
        && (target.field === 'upright' || target.field === 'down')
        && typeof target.required === 'boolean' && typeof target.met === 'boolean',
      `${label}：导出目标字段非法：${JSON.stringify(target)}`,
    );
  }
  const required = parsed.targets.filter((target) => target.required).length;
  const met = parsed.targets.filter((target) => target.required && target.met).length;
  assert(
    required === parsed.stats.requiredTargets && met === parsed.stats.metTargets,
    `${label}：导出目标达标计数与统计不符`,
  );
  return parsed;
};

export async function runVoxelOverlay({ page, hubPort, tmp, setStep }) {
  const downloadDir = join(tmp, 'voxel-download');
  mkdirSync(downloadDir, { recursive: true });
  try {
    await page.send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: downloadDir });
  } catch {
    await page.send('Page.setDownloadBehavior', { behavior: 'allow', downloadPath: downloadDir });
  }
  setStep('3D 覆盖 E2E：开启 3D 体素并等待叠加计算');
  await page.send('Page.navigate', { url: `http://127.0.0.1:${hubPort}/?offline=1` });
  await waitForText(page, '本机演示 · 离线', 30000);
  await waitFor(() => page.evaluate(`document.querySelectorAll('.drills button.drill').length > 0`), '离线演练按钮加载', 30000);
  assert(await clickCheckboxByLabel(page, '3D 体素'), '未找到“3D 体素”复选框');
  await waitFor(() => page.evaluate(`Boolean(document.querySelector('.voxel-legend'))`), '3D 覆盖图例出现', 30000);
  const base = await waitOverlayIdle(page, (info) => info.hint.includes('3D 目标') && !info.hint.includes('计算中'), '3D 覆盖叠加计算完成');
  assert(base.chips.length === 6, `3D 图例应有 6 档：${JSON.stringify(base.chips)}`);
  const counts = base.chips.map((chip) => {
    const match = /· (\d+)$/.exec(chip.text);
    return match ? Number(match[1]) : -1;
  });
  assert(counts.every((count) => count >= 0), `图例档位计数不合法：${JSON.stringify(base.chips)}`);
  assert(counts.reduce((sum, count) => sum + count, 0) === base.targetCount, `图例计数之和应等于 3D 目标 ${base.targetCount}：${JSON.stringify(counts)}`);
  assert(
    base.chips.every((chip, level) => chip.title.includes(`等级 ${level}`) && chip.title.includes(`目标 ${counts[level]} 个`)),
    `图例 title 应含等级与目标数：${JSON.stringify(base.chips.map((chip) => chip.title))}`,
  );
  assert(base.filterButtons >= 1, '3D 图例缺少按需求筛选按钮');
  const exportReady = await page.evaluate(`Array.from(document.querySelectorAll('button')).some((node) => (node.textContent || '').trim() === '导出 3D 覆盖 JSON' && !node.disabled)`);
  assert(exportReady, '缺少可用的“导出 3D 覆盖 JSON”按钮');

  assert(base.targets !== null, '3D 图例缺少逐目标数值标注明细');
  assert(base.targets && base.targets.open === false, '逐目标数值标注明细应默认折叠');
  const clickSummary = () => page.evaluate(`(() => {
    const summary = document.querySelector('.voxel-targets summary');
    if (!summary) return false;
    summary.click();
    return true;
  })()`);
  assert(await clickSummary(), '未能点击逐目标数值标注明细摘要');
  const opened = await waitOverlayIdle(page, (info) => info.targets !== null && info.targets.open && info.targets.items.length === info.targetCount, '逐目标数值标注明细展开');
  assert(opened.targets?.open === true, '逐目标数值标注明细应已展开');
  checkTargetDetails(opened, '初值');

  setStep('3D 覆盖 E2E：导出快照 PNG 下载落盘');
  assert(await clickEnabledButton(page, '导出快照'), '未找到“导出快照”按钮');
  const snapshotPng = await waitFor(() => {
    if (!existsSync(downloadDir)) return null;
    for (const name of readdirSync(downloadDir)) {
      if (!name.endsWith('.png')) continue;
      const buffer = readFileSync(join(downloadDir, name));
      const signature = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
      if (buffer.length > 1000 && signature.every((byte, index) => buffer[index] === byte)) {
        return { name, size: buffer.length };
      }
    }
    return null;
  }, '3D 视图导出快照 PNG 落盘', 30000);
  assert(/^安巢-\d{4}-\d{2}-\d{2}-\d{2}-\d{2}-\d{2}\.png$/.test(snapshotPng.name), `快照 PNG 文件名不符：${snapshotPng.name}`);
  assert(snapshotPng.size > 1000, `快照 PNG 内容过小：${snapshotPng.size}`);
  clearDownloads(downloadDir);

  setStep('3D 覆盖 E2E：导出 3D 覆盖 JSON 下载落盘（全部需求/色阶/筛选）');
  assert(await clickEnabledButton(page, '导出 3D 覆盖 JSON'), '未找到可用的“导出 3D 覆盖 JSON”按钮');
  const baseExport = verifyVoxelExport(
    await waitExportJson(
      downloadDir,
      (parsed) => parsed.schemaVersion === 1 && parsed.filterRequirementId === null && parsed.filterRequirementIds?.length === 0,
      '默认全部需求导出 JSON 落盘',
    ),
    opened,
    '默认导出',
  );
  assert(baseExport.palette === 'default', `默认导出 palette 应为 default：${baseExport.palette}`);
  clearDownloads(downloadDir);

  setStep('3D 覆盖 E2E：色阶切换与需求筛选');
  const defaultColor = base.chips[0]?.color || '';
  assert(await setSelect(page, '3D 色阶', 'colorblind'), '未找到“3D 色阶”下拉');
  const safe = await waitOverlayIdle(page, (info) => info.palette === 'colorblind' && info.chips[0]?.color !== defaultColor, '色阶切换为色盲友好');
  assert(safe.chips.length === 6 && countSum(safe) === safe.targetCount, '切换色阶不应改变图例档位与计数');
  assert(await clickEnabledButton(page, '导出 3D 覆盖 JSON'), '未找到可用的“导出 3D 覆盖 JSON”按钮');
  const safeExport = verifyVoxelExport(
    await waitExportJson(downloadDir, (parsed) => parsed.palette === 'colorblind', '色盲友好色阶导出 JSON 落盘'),
    safe,
    '色盲色阶导出',
  );
  assert(
    safeExport.legend[0].color !== baseExport.legend[0].color,
    '色盲友好导出图例首档颜色应与默认不同',
  );
  clearDownloads(downloadDir);
  assert(await setSelect(page, '3D 色阶', 'default'), '未能切回默认色阶');
  await waitOverlayIdle(page, (info) => info.palette === 'default' && info.chips[0]?.color === defaultColor, '色阶切回默认');

  setStep('3D 覆盖 E2E：色阶偏好跨刷新持久化与非法存储回退');
  assert(await setSelect(page, '3D 色阶', 'colorblind'), '未能再次切换到色盲友好色阶');
  await waitOverlayIdle(page, (info) => info.palette === 'colorblind' && info.chips[0]?.color === safe.chips[0]?.color, '切到色盲友好以测试持久化');
  const storedPalette = await page.evaluate(`localStorage.getItem('hearth.voxelPalette')`);
  assert(storedPalette === 'colorblind', `色阶偏好应写入 localStorage：${storedPalette}`);
  const openOverlayAfterReload = async (label) => {
    const marker = `reload-${label}`;
    await page.evaluate(`(() => { window.__hearthReloadMarker = ${JSON.stringify(marker)}; })()`);
    await page.send('Page.navigate', { url: `http://127.0.0.1:${hubPort}/?offline=1` });
    await waitFor(
      () => page.evaluate(`document.readyState === 'complete' && window.__hearthReloadMarker !== ${JSON.stringify(marker)}`),
      `刷新页面完成（${label}）`,
      30000,
    );
    await waitForText(page, '本机演示 · 离线', 30000);
    await waitFor(() => page.evaluate(`document.querySelectorAll('.drills button.drill').length > 0`), '离线演练按钮加载', 30000);
    assert(await clickCheckboxByLabel(page, '3D 体素'), `刷新后未找到“3D 体素”复选框（${label}）`);
    return waitOverlayIdle(page, (info) => info.hint.includes('3D 目标') && !info.hint.includes('计算中'), label);
  };
  const persisted = await openOverlayAfterReload('刷新后恢复 3D 覆盖叠加');
  assert(
    persisted.palette === 'colorblind' && persisted.chips[0]?.color === safe.chips[0]?.color && persisted.chips[0]?.color !== defaultColor,
    `刷新后应沿用色盲友好色阶：${JSON.stringify({ palette: persisted.palette, chip: persisted.chips[0] })}`,
  );
  assert(
    persisted.chips.length === 6 && countSum(persisted) === persisted.targetCount && persisted.targetCount === base.targetCount,
    `刷新后图例档位/计数应与初值一致：${JSON.stringify({ count: persisted.chips.length, sum: countSum(persisted), targets: persisted.targetCount })}`,
  );
  const storedAfterReload = await page.evaluate(`localStorage.getItem('hearth.voxelPalette')`);
  assert(storedAfterReload === 'colorblind', `刷新后 localStorage 色阶偏好应保持 colorblind：${storedAfterReload}`);
  const badStored = await page.evaluate(`(() => { localStorage.setItem('hearth.voxelPalette', 'neon'); return localStorage.getItem('hearth.voxelPalette'); })()`);
  assert(badStored === 'neon', `未能写入非法色阶偏好用于回退测试：${badStored}`);
  const fallback = await openOverlayAfterReload('非法色阶偏好回退默认后恢复 3D 覆盖叠加');
  assert(
    fallback.palette === 'default' && fallback.chips[0]?.color === defaultColor,
    `非法色阶偏好应回退默认色阶：${JSON.stringify({ palette: fallback.palette, chip: fallback.chips[0] })}`,
  );
  assert(
    fallback.chips.length === 6 && countSum(fallback) === fallback.targetCount && fallback.targetCount === base.targetCount,
    `回退默认色阶后图例档位/计数应与初值一致：${JSON.stringify({ count: fallback.chips.length, sum: countSum(fallback), targets: fallback.targetCount })}`,
  );
  assert(await setSelect(page, '3D 色阶', 'colorblind'), '回退后未能切到色盲友好色阶覆盖非法存储值');
  await waitOverlayIdle(page, (info) => info.palette === 'colorblind' && info.chips[0]?.color === safe.chips[0]?.color, '回退后切到色盲友好覆盖非法存储');
  assert(await setSelect(page, '3D 色阶', 'default'), '回退后未能切回默认色阶');
  await waitOverlayIdle(page, (info) => info.palette === 'default' && info.chips[0]?.color === defaultColor, '回退后切回默认色阶清理非法存储');
  const cleanedStored = await page.evaluate(`localStorage.getItem('hearth.voxelPalette')`);
  assert(cleanedStored === 'default', `切回默认色阶后应覆盖非法存储值：${cleanedStored}`);

  const clickFilter = () => page.evaluate(`(() => {
    const button = document.querySelector('.voxel-legend button');
    if (!button) return false;
    button.click();
    return true;
  })()`);
  const clickFilterAt = (index) => page.evaluate(`(() => {
    const button = document.querySelectorAll('.voxel-legend button')[${index}];
    if (!button) return false;
    button.click();
    return true;
  })()`);
  assert(await clickFilter(), '未能点击需求筛选按钮');
  const filtered = await waitOverlayIdle(page, (info) => info.hint.includes('已按需求筛选') && !info.hint.includes('计算中'), '需求筛选后叠加重算完成');
  assert(filtered.chips.length === 6 && countSum(filtered) === filtered.targetCount, `筛选后图例计数之和应等于 3D 目标 ${filtered.targetCount}`);
  assert(filtered.activeFilters === 1, `单需求筛选应高亮 1 个需求按钮：${filtered.activeFilters}`);
  checkTargetDetails(filtered, '单需求筛选');
  assert(await clickEnabledButton(page, '导出 3D 覆盖 JSON'), '未找到可用的“导出 3D 覆盖 JSON”按钮');
  const singleExport = verifyVoxelExport(
    await waitExportJson(
      downloadDir,
      (parsed) => parsed.filterRequirementId === null && parsed.filterRequirementIds?.length === 1,
      '单需求筛选导出 JSON 落盘',
    ),
    filtered,
    '单需求筛选导出',
  );
  assert(singleExport.palette === 'default', `单需求筛选导出 palette 应为 default：${singleExport.palette}`);
  const singleFilterId = singleExport.filterRequirementIds[0];
  assert(typeof singleFilterId === 'string' && singleFilterId.length > 0, '单需求筛选导出缺少需求 ID');
  clearDownloads(downloadDir);

  if (base.filterButtons >= 2) {
    setStep('3D 覆盖 E2E：多需求组合筛选');
    assert(await clickFilterAt(1), '未能点击第二个需求筛选按钮');
    const combo = await waitOverlayIdle(page, (info) => info.hint.includes('已按 2 个需求组合筛选') && !info.hint.includes('计算中'), '两个需求组合筛选后叠加重算完成');
    assert(combo.chips.length === 6 && countSum(combo) === combo.targetCount, `组合筛选后图例计数之和应等于 3D 目标 ${combo.targetCount}`);
    assert(combo.activeFilters === 2, `组合筛选应高亮 2 个需求按钮：${combo.activeFilters}`);
    assert(combo.requiredTargets >= filtered.requiredTargets && combo.requiredTargets <= base.requiredTargets, '组合筛选的监护目标数应在单需求与全部需求之间');
    checkTargetDetails(combo, '两需求组合');
    assert(await clickEnabledButton(page, '导出 3D 覆盖 JSON'), '未找到可用的“导出 3D 覆盖 JSON”按钮');
    const comboExport = verifyVoxelExport(
      await waitExportJson(
        downloadDir,
        (parsed) => parsed.filterRequirementId === null && parsed.filterRequirementIds?.length === 2,
        '两需求组合筛选导出 JSON 落盘',
      ),
      combo,
      '两需求组合导出',
    );
    assert(
      comboExport.filterRequirementIds.includes(singleFilterId) && new Set(comboExport.filterRequirementIds).size === 2,
      `组合导出需求 ID 应含单需求且不重复：${JSON.stringify(comboExport.filterRequirementIds)}`,
    );
    clearDownloads(downloadDir);
    assert(await clickFilter(), '未能取消第一个需求筛选');
    const secondOnly = await waitOverlayIdle(page, (info) => info.hint.includes('已按需求筛选') && !info.hint.includes('组合筛选') && !info.hint.includes('计算中'), '移除第一个需求后恢复单需求筛选');
    assert(secondOnly.activeFilters === 1, `移除第一个需求后应只剩 1 个高亮按钮：${secondOnly.activeFilters}`);
    assert(await clickFilterAt(1), '未能取消第二个需求筛选');
  } else {
    assert(await clickFilter(), '未能恢复全部需求');
  }
  const restored = await waitOverlayIdle(page, (info) => info.hint.includes('全部需求') && !info.hint.includes('计算中'), '恢复全部需求后叠加重算完成');
  assert(restored.targetCount === base.targetCount && countSum(restored) === base.targetCount, '恢复全部需求后目标数与图例计数应回到初值');
  assert(restored.activeFilters === 0, `恢复全部需求后不应高亮需求按钮：${restored.activeFilters}`);
  checkTargetDetails(restored, '恢复全部需求');
  assert(await clickEnabledButton(page, '导出 3D 覆盖 JSON'), '未找到可用的“导出 3D 覆盖 JSON”按钮');
  const restoredExport = verifyVoxelExport(
    await waitExportJson(
      downloadDir,
      (parsed) => parsed.filterRequirementId === null && parsed.filterRequirementIds?.length === 0,
      '恢复全部需求导出 JSON 落盘',
    ),
    restored,
    '恢复全部需求导出',
  );
  assert(
    restoredExport.palette === 'default' && restoredExport.stats.targetCount === baseExport.stats.targetCount,
    '恢复导出应与默认目标数一致',
  );
  clearDownloads(downloadDir);

  setStep('3D 覆盖 E2E：在线 owner 页面（网关）叠加与导出');
  await page.send('Page.navigate', { url: `http://127.0.0.1:${hubPort}/?token=owner-token` });
  await waitForText(page, '知情同意', 30000);
  assert(await clickCheckboxByLabel(page, '3D 体素'), '在线页未找到“3D 体素”复选框');
  const online = await waitOverlayIdle(page, (info) => info.hint.includes('3D 目标') && !info.hint.includes('计算中'), '在线 3D 覆盖叠加计算完成');
  assert(online.chips.length === 6, `在线 3D 图例应有 6 档：${JSON.stringify(online.chips)}`);
  assert(countSum(online) === online.targetCount && online.targetCount > 0, `在线图例计数之和应等于 3D 目标 ${online.targetCount}：${JSON.stringify(online.chips)}`);
  assert(online.palette === 'default', `在线页默认色阶应为 default：${online.palette}`);
  assert(await clickEnabledButton(page, '导出 3D 覆盖 JSON'), '在线页未找到可用的“导出 3D 覆盖 JSON”按钮');
  const onlineExport = verifyVoxelExport(
    await waitExportJson(
      downloadDir,
      (parsed) => parsed.schemaVersion === 1 && parsed.palette === 'default'
        && Array.isArray(parsed.legend) && parsed.legend.length === 6 && typeof parsed.sceneId === 'string',
      '在线 3D 覆盖导出 JSON 落盘',
    ),
    online,
    '在线导出',
  );
  assert(onlineExport.palette === 'default' && onlineExport.stats.targetCount === online.targetCount, '在线导出应与当前在线叠加一致');
  clearDownloads(downloadDir);

  const errors = await page.evaluate('window.__hearthErrors || []');
  assert(errors.length === 0, `3D 覆盖页面控制台有错误：${errors.join(' | ')}`);
}

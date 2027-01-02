// Plan report and solution-family CSV export browser E2E scenario (WU-228 / WU-229 / WU-234 / WU-239 / WU-240): on
// the offline planner page the preset home is planned automatically; clicking the BOM/placement and family/deployment/
// adversary CSV buttons and scene JSON must deliver downloads with fixed headers, matching rows and no tokens;
// WU-239 runs 3D adaptive placement, verifies its JSON export, stale parameters and bad/good result imports;
// WU-240 re-exports scene JSON, rejects bad JSON and imports the exported file back as a custom scene.
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { assert, clickButton, clickEnabledButton, waitFor, waitForText } from '../smoke-helpers.mjs';

const BOM_HEADER = 'tech_id,tech_name,qty,area_m2,unit_cost_cny,install_cny,line_total_cny';
const PLACEMENTS_HEADER = 'placement_id,tech_id,tech_name,room_id,room_name,mount,pos_x_m,pos_y_m,height_m,yaw_deg,tilt_deg,cost_cny';
const FAMILY_HEADER = 'family,family_label,status,reason,plan_id,variant,recommended,pareto,feasible,comparison_score,satisfaction,coverage,cost_cny,privacy,install_complexity,confidence,vetoes,concerns';
const DEPLOYMENT_CARD_HEADER = 'placement_id,tech_id,tech_name,room_name,mount,pos_x_m,pos_y_m,height_m,yaw_deg,tilt_deg,corner_label,corner_dx_m,corner_dy_m,tolerance_m,tolerance_deg,power_kind,power_watts,install_method,routing';
const DEPLOYMENT_ROUTE_HEADER = 'order,id,kind,room_id,room_name,pos_x_m,pos_y_m,check';
const ADVERSARY_HEADER = 'kind,index,x_m,y_m,target_room_id,target_room_name,profile_label,exposure_score,mean_exposure,blind_run_m,path_length_m';

const waitDownloadText = (dir, fileName, check, label) => waitFor(() => {
  const path = join(dir, fileName);
  if (!existsSync(path)) return '';
  const text = readFileSync(path, 'utf8');
  return check(text) ? text : '';
}, label, 20000);

const waitDownloadJson = (dir, fileName, check, label) => waitFor(() => {
  const path = join(dir, fileName);
  if (!existsSync(path)) return '';
  const text = readFileSync(path, 'utf8');
  try {
    const parsed = JSON.parse(text);
    return check(parsed, text) ? parsed : '';
  } catch {
    return '';
  }
}, label, 20000);

const setSceneFile = async (page, files) => {
  await page.send('DOM.enable');
  const document = await page.send('DOM.getDocument', { depth: 0 });
  const index = await page.evaluate(`(() => {
    const inputs = Array.from(document.querySelectorAll('input[type="file"]'));
    const section = Array.from(document.querySelectorAll('section.card')).find((node) => (node.querySelector('h2')?.textContent || '').includes('这个家要做什么'));
    const target = section ? section.querySelector('input[type="file"]') : null;
    return target ? inputs.indexOf(target) : -1;
  })()`);
  if (index < 0) return false;
  const found = await page.send('DOM.querySelectorAll', { nodeId: document.root.nodeId, selector: 'input[type="file"]' });
  if (!found.nodeIds || found.nodeIds.length <= index) return false;
  await page.send('DOM.setFileInputFiles', { nodeId: found.nodeIds[index], files });
  return true;
};

const setAdaptiveFile = async (page, files) => {
  await page.send('DOM.enable');
  const document = await page.send('DOM.getDocument', { depth: 0 });
  const node = await page.send('DOM.querySelector', {
    nodeId: document.root.nodeId,
    selector: 'input[aria-label="选择三维自适应结果 JSON 文件"]',
  });
  if (!node?.nodeId) return false;
  await page.send('DOM.setFileInputFiles', { nodeId: node.nodeId, files });
  return true;
};

const setLabeledSelect = (page, label, value) => page.evaluate(`(() => {
  const entry = Array.from(document.querySelectorAll('label')).find((node) => (node.textContent || '').includes(${JSON.stringify(label)}));
  const select = entry ? entry.querySelector('select') : null;
  if (!select) return false;
  const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set;
  setter.call(select, ${JSON.stringify(value)});
  select.dispatchEvent(new Event('change', { bubbles: true }));
  return true;
})()`);

const labeledSelectValue = (page, label) => page.evaluate(`(() => {
  const entry = Array.from(document.querySelectorAll('label')).find((node) => (node.textContent || '').includes(${JSON.stringify(label)}));
  const select = entry ? entry.querySelector('select') : null;
  return select ? select.value : null;
})()`);

const parseCsvRows = (text) => {
  const rows = [];
  let cells = [];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < text.length; i += 1) {
    const char = text[i];
    if (quoted) {
      if (char === '"') {
        if (text[i + 1] === '"') {
          cell += '"';
          i += 1;
        } else {
          quoted = false;
        }
      } else {
        cell += char;
      }
    } else if (char === '"') {
      quoted = true;
    } else if (char === ',') {
      cells.push(cell);
      cell = '';
    } else if (char === '\r' && text[i + 1] === '\n') {
      cells.push(cell);
      rows.push(cells);
      cells = [];
      cell = '';
      i += 1;
    } else {
      cell += char;
    }
  }
  return rows;
};

export async function runPlannerExports({ page, hubPort, tmp, setStep }) {
  const downloadDir = mkdtempSync(join(tmpdir(), 'hearth-planner-download-'));
  try {
    await page.send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: downloadDir });
  } catch {
    await page.send('Page.setDownloadBehavior', { behavior: 'allow', downloadPath: downloadDir });
  }
  try {
    setStep('规划导出 E2E：离线规划页生成方案');
    await page.send('Page.navigate', { url: `http://127.0.0.1:${hubPort}/?offline=1` });
    await waitForText(page, '本机演示 · 离线', 30000);
    assert(await clickButton(page, '规划'), '未找到“规划”页签');
    await waitForText(page, '这个家要做什么', 30000);
    const rendered = await waitFor(async () => {
      const state = await page.evaluate(`(() => {
        const text = document.body.innerText;
        return {
          ready: text.includes('设备与位置') && text.includes('清单') && !text.includes('规划中……'),
          bomRows: document.querySelectorAll('table.table tbody tr:not(.total)').length,
          deviceRows: document.querySelectorAll('ol.devices > li').length,
        };
      })()`);
      return state.ready && state.bomRows >= 1 && state.deviceRows >= 1 ? state : null;
    }, '离线规划完成（清单与设备点位已渲染）', 30000);
    const { bomRows, deviceRows } = rendered;
    assert(bomRows >= 1, `默认预案应至少渲染一行 BOM，实际 ${bomRows}`);
    assert(deviceRows >= 1, `默认预案应至少渲染一个设备点位，实际 ${deviceRows}`);

    setStep('规划导出 E2E：导出场景 JSON 下载校验');
    assert(await clickEnabledButton(page, '导出场景 JSON'), '未找到“导出场景 JSON”按钮');
    const sceneText = await waitDownloadText(
      downloadDir,
      'one-bedroom.json',
      (text) => text.includes('"id": "one-bedroom"') && text.includes('"provenance"')
        && !text.includes('undefined') && !text.includes('owner-token'),
      '场景 JSON 落盘',
    );
    const sceneDoc = JSON.parse(sceneText);
    assert(sceneDoc.id === 'one-bedroom' && typeof sceneDoc.name === 'string' && sceneDoc.name.length > 0, `场景 JSON id/name 不符：${sceneDoc.id}/${sceneDoc.name}`);
    assert(Array.isArray(sceneDoc.rooms) && sceneDoc.rooms.length >= 5, `场景 JSON 房间数不符：${sceneDoc.rooms?.length}`);
    assert(
      sceneDoc.rooms.every((room) => typeof room.id === 'string' && typeof room.name === 'string' && room.name.length > 0
        && typeof room.kind === 'string' && room.kind.length > 0
        && Array.isArray(room.polygon) && room.polygon.length >= 3),
      '场景 JSON 房间字段非法',
    );
    assert(Array.isArray(sceneDoc.requirements) && sceneDoc.requirements.length >= 1, '场景 JSON 应含需求');
    assert(
      sceneDoc.requirements.every((req) => typeof req.id === 'string' && req.id.length > 0
        && typeof req.zoneId === 'string' && typeof req.capability === 'string' && Number.isFinite(req.minLevel)
        && (req.weight === undefined || Number.isFinite(req.weight))),
      '场景 JSON 需求字段非法',
    );
    assert(
      sceneDoc.constraints?.budgetCny === 5000 && sceneDoc.constraints?.allowCameras === false
        && sceneDoc.constraints?.allowDrilling === true && sceneDoc.constraints?.maxSensors === 64,
      `场景 JSON 约束不符：${JSON.stringify(sceneDoc.constraints)}`,
    );
    assert(
      Array.isArray(sceneDoc.entries) && sceneDoc.entries.length >= 1
        && Array.isArray(sceneDoc.furniture) && sceneDoc.furniture.length >= 1,
      '场景 JSON 应含出入口与家具',
    );
    assert(sceneDoc.provenance !== null && typeof sceneDoc.provenance === 'object', '场景 JSON 缺少字段来源 provenance');
    rmSync(join(downloadDir, 'one-bedroom.json'), { force: true });

    setStep('规划导出 E2E：导出清单与点位 CSV 并校验落盘');
    assert(await clickEnabledButton(page, '导出清单 CSV'), '未找到“导出清单 CSV”按钮');
    const bomText = await waitDownloadText(
      downloadDir,
      'plan-bom.csv',
      (text) => text.startsWith(`${BOM_HEADER}\r\n`) && text.endsWith('\r\n')
        && !text.includes('undefined') && !text.includes('owner-token') && !text.includes('合计'),
      '清单 CSV 落盘',
    );
    const bomTable = parseCsvRows(bomText);
    assert(bomTable.length === bomRows + 1, `清单 CSV 行数应为表头 + ${bomRows} 行 BOM，实际 ${bomTable.length - 1} 行`);
    assert(bomTable[0].join(',') === BOM_HEADER, '清单 CSV 表头列不符');
    for (const [index, row] of bomTable.slice(1).entries()) {
      assert(row.length === 7, `清单 CSV 第 ${index + 1} 行应有 7 列，实际 ${row.length}`);
      assert(row[0].length > 0 && row[1].length > 0, `清单 CSV 第 ${index + 1} 行缺少技术标识或名称`);
      assert(Number.isFinite(Number(row[2])) && Number(row[2]) > 0, `清单 CSV 第 ${index + 1} 行数量非法：${row[2]}`);
      assert([4, 5, 6].every((cell) => Number.isFinite(Number(row[cell]))), `清单 CSV 第 ${index + 1} 行金额列非法`);
    }

    assert(await clickEnabledButton(page, '导出点位 CSV'), '未找到“导出点位 CSV”按钮');
    const placementsText = await waitDownloadText(
      downloadDir,
      'plan-placements.csv',
      (text) => text.startsWith(`${PLACEMENTS_HEADER}\r\n`) && text.endsWith('\r\n')
        && !text.includes('undefined') && !text.includes('owner-token'),
      '点位 CSV 落盘',
    );
    const placementsTable = parseCsvRows(placementsText);
    assert(placementsTable.length === deviceRows + 1, `点位 CSV 行数应为表头 + ${deviceRows} 行设备，实际 ${placementsTable.length - 1} 行`);
    assert(placementsTable[0].join(',') === PLACEMENTS_HEADER, '点位 CSV 表头列不符');
    for (const [index, row] of placementsTable.slice(1).entries()) {
      assert(row.length === 12, `点位 CSV 第 ${index + 1} 行应有 12 列，实际 ${row.length}`);
      assert(
        row[0].length > 0 && row[1].length > 0 && row[2].length > 0 && row[4].length > 0 && row[5].length > 0,
        `点位 CSV 第 ${index + 1} 行缺少标识/名称/房间/安装方式：${row.join('|')}`,
      );
      const numbers = [6, 7, 8, 9, 10, 11].map((cell) => Number(row[cell]));
      assert(numbers.every((value) => Number.isFinite(value)), `点位 CSV 第 ${index + 1} 行数值列非法：${row.join('|')}`);
      assert(numbers[5] >= 0, `点位 CSV 第 ${index + 1} 行费用应为非负数：${row[11]}`);
    }

    setStep('规划导出 E2E：方案族对比、部署卡与对抗路径 CSV 落盘校验');
    assert(await clickEnabledButton(page, '方案族对比与部署卡'), '未找到“方案族对比与部署卡”按钮');
    const familyDom = await waitFor(async () => {
      const state = await page.evaluate(`(() => {
        const text = document.body.innerText;
        if (!text.includes('方案族对比与论证') || !text.includes('部署卡：') || text.includes('方案族对比中……')) return null;
        const routeMatch = /走动验收路线 (\\d+) 站/.exec(text);
        return {
          cardRows: document.querySelectorAll('ol.family-steps > li').length,
          routeStations: routeMatch ? Number(routeMatch[1]) : -1,
          familyTableRows: document.querySelectorAll('table.family-table tbody tr').length,
          adversaryButton: Array.from(document.querySelectorAll('button')).some((node) => (node.textContent || '').trim() === '导出最差路径坐标表 CSV'),
        };
      })()`);
      return state && state.cardRows >= 1 && state.routeStations >= 1 && state.familyTableRows >= 1 ? state : null;
    }, '方案族对比完成且部署卡已渲染', 60000);

    assert(await clickEnabledButton(page, '导出方案族对比 CSV'), '未找到“导出方案族对比 CSV”按钮');
    const familyText = await waitDownloadText(
      downloadDir,
      'family-comparison.csv',
      (text) => text.startsWith(`${FAMILY_HEADER}\r\n`) && text.endsWith('\r\n')
        && !text.includes('undefined') && !text.includes('owner-token'),
      '方案族对比 CSV 落盘',
    );
    const familyTable = parseCsvRows(familyText);
    assert(familyTable[0].join(',') === FAMILY_HEADER, '方案族对比 CSV 表头列不符');
    assert(familyTable.length >= 2, `方案族对比 CSV 应至少有一行方案族，实际 ${familyTable.length - 1}`);
    for (const [index, row] of familyTable.slice(1).entries()) {
      assert(row.length === 18, `方案族对比 CSV 第 ${index + 1} 行应有 18 列，实际 ${row.length}`);
      assert(row[0].length > 0 && row[1].length > 0, `方案族对比 CSV 第 ${index + 1} 行缺少族标识或名称`);
      assert(['ok', 'skipped', 'empty'].includes(row[2]), `方案族对比 CSV 第 ${index + 1} 行状态非法：${row[2]}`);
      if (row[2] === 'ok') {
        assert(row[4].length > 0 && row[5].length > 0, `方案族对比 CSV 第 ${index + 1} 行缺少方案标识或变体`);
        assert([6, 7, 8].every((cell) => row[cell] === 'yes' || row[cell] === 'no'), `方案族对比 CSV 第 ${index + 1} 行标记应为 yes/no`);
        assert([9, 10, 11, 12, 13, 14, 15].every((cell) => Number.isFinite(Number(row[cell]))), `方案族对比 CSV 第 ${index + 1} 行六维数值非法`);
      } else {
        assert(row.slice(4).every((cell) => cell === ''), `方案族对比 CSV 第 ${index + 1} 行非 ok 族应保留空方案列`);
      }
    }
    assert(familyTable.slice(1).some((row) => row[2] === 'ok' && row[6] === 'yes'), '方案族对比 CSV 应含推荐方案行（recommended=yes）');

    assert(await clickEnabledButton(page, '导出部署卡安装清单 CSV'), '未找到“导出部署卡安装清单 CSV”按钮');
    const cardText = await waitDownloadText(
      downloadDir,
      'deployment-card.csv',
      (text) => text.startsWith(`${DEPLOYMENT_CARD_HEADER}\r\n`) && text.endsWith('\r\n')
        && !text.includes('undefined') && !text.includes('owner-token'),
      '部署卡安装清单 CSV 落盘',
    );
    const cardTable = parseCsvRows(cardText);
    assert(cardTable.length === familyDom.cardRows + 1, `部署卡 CSV 行数应为表头 + ${familyDom.cardRows} 行安装项，实际 ${cardTable.length - 1} 行`);
    assert(cardTable[0].join(',') === DEPLOYMENT_CARD_HEADER, '部署卡 CSV 表头列不符');
    for (const [index, row] of cardTable.slice(1).entries()) {
      assert(row.length === 19, `部署卡 CSV 第 ${index + 1} 行应有 19 列，实际 ${row.length}`);
      assert([0, 1, 2, 3, 4, 15, 17, 18].every((cell) => row[cell].length > 0), `部署卡 CSV 第 ${index + 1} 行缺少标识/名称/安装字段`);
      assert([5, 6, 7, 8, 9, 13, 14, 16].every((cell) => Number.isFinite(Number(row[cell]))), `部署卡 CSV 第 ${index + 1} 行数值字段非法`);
      assert(
        row[10] === '' || (row[11].length > 0 && row[12].length > 0 && Number.isFinite(Number(row[11])) && Number.isFinite(Number(row[12]))),
        `部署卡 CSV 第 ${index + 1} 行靠角字段不完整`,
      );
    }

    assert(await clickEnabledButton(page, '导出验收路线 CSV'), '未找到“导出验收路线 CSV”按钮');
    const routeText = await waitDownloadText(
      downloadDir,
      'deployment-route.csv',
      (text) => text.startsWith(`${DEPLOYMENT_ROUTE_HEADER}\r\n`) && text.endsWith('\r\n')
        && !text.includes('undefined') && !text.includes('owner-token'),
      '验收路线 CSV 落盘',
    );
    const routeTable = parseCsvRows(routeText);
    assert(routeTable.length === familyDom.routeStations + 1, `验收路线 CSV 行数应为表头 + ${familyDom.routeStations} 站，实际 ${routeTable.length - 1} 行`);
    assert(routeTable[0].join(',') === DEPLOYMENT_ROUTE_HEADER, '验收路线 CSV 表头列不符');
    for (const [index, row] of routeTable.slice(1).entries()) {
      assert(row.length === 8, `验收路线 CSV 第 ${index + 1} 行应有 8 列，实际 ${row.length}`);
      assert(row[0] === String(index + 1), `验收路线 CSV 第 ${index + 1} 行顺序号应为 ${index + 1}`);
      assert(row[1].length > 0 && row[2].length > 0 && row[4].length > 0 && row[7].length > 0, `验收路线 CSV 第 ${index + 1} 行缺少标识/类型/房间/检查说明`);
      assert(Number.isFinite(Number(row[5])) && Number.isFinite(Number(row[6])), `验收路线 CSV 第 ${index + 1} 行坐标非法`);
    }

    assert(familyDom.adversaryButton, '未找到“导出最差路径坐标表 CSV”按钮（默认预案应含对抗最差路径）');
    assert(await clickEnabledButton(page, '导出最差路径坐标表 CSV'), '未找到可用的“导出最差路径坐标表 CSV”按钮');
    const adversaryText = await waitDownloadText(
      downloadDir,
      'adversary-worst-path.csv',
      (text) => text.startsWith(`${ADVERSARY_HEADER}\r\n`) && text.endsWith('\r\n')
        && !text.includes('undefined') && !text.includes('owner-token'),
      '对抗最差路径 CSV 落盘',
    );
    const adversaryTable = parseCsvRows(adversaryText);
    assert(adversaryTable[0].join(',') === ADVERSARY_HEADER, '对抗最差路径 CSV 表头列不符');
    const counter = { path: 0, suggestion: 0 };
    for (const [index, row] of adversaryTable.slice(1).entries()) {
      assert(row.length === 11, `对抗最差路径 CSV 第 ${index + 1} 行应有 11 列，实际 ${row.length}`);
      assert(row[0] === 'path' || row[0] === 'suggestion', `对抗最差路径 CSV 第 ${index + 1} 行 kind 非法：${row[0]}`);
      counter[row[0]] += 1;
      assert(row[1] === String(counter[row[0]]), `对抗最差路径 CSV 第 ${index + 1} 行序号应为 ${counter[row[0]]}`);
      assert([2, 3, 7, 8, 9, 10].every((cell) => Number.isFinite(Number(row[cell]))), `对抗最差路径 CSV 第 ${index + 1} 行坐标或暴露数值非法`);
      assert(row[4].length > 0 && row[5].length > 0, `对抗最差路径 CSV 第 ${index + 1} 行缺少目标房间`);
      assert(
        Number(row[7]) >= 0 && Number(row[8]) >= 0 && Number(row[8]) <= 1 && Number(row[9]) >= 0 && Number(row[10]) > 0,
        `对抗最差路径 CSV 第 ${index + 1} 行暴露/盲段/路径长越界`,
      );
    }
    assert(counter.path >= 1, '对抗最差路径 CSV 应至少包含一个 path 航点');

    setStep('规划自适应 E2E：离线三维自适应布点、参数失效与导出/导入 JSON');
    assert(await clickEnabledButton(page, '三维自适应布点'), '未找到可用的“三维自适应布点”按钮');
    await waitForText(page, '三维自适应布点（F3-09）', 90000);
    await waitFor(async () => {
      const ready = await page.evaluate(`(() => {
        const report = Array.from(document.querySelectorAll('.report')).find((node) => (node.querySelector('h2')?.textContent || '').includes('三维自适应布点（F3-09）'));
        if (!report) return false;
        const tiles = report.querySelectorAll('.tiles .tile').length;
        const needs = report.querySelectorAll('ul.needs > li').length;
        return tiles === 4 && needs > 0;
      })()`);
      return ready;
    }, '三维自适应报告渲染（4 指标/需求列表）', 90000);
    await waitForText(page, '参数：体素 0.25 米 · 预算 沿用方案 · 设备上限 沿用方案 · 最小增益 0.004', 30000);
    assert(await clickEnabledButton(page, '导出三维自适应结果 JSON'), '未找到“导出三维自适应结果 JSON”按钮');
    const adaptiveFile = join(downloadDir, 'one-bedroom-adaptive3d.json');
    const adaptiveExport = await waitDownloadJson(downloadDir, 'one-bedroom-adaptive3d.json', (parsed, text) => (
      parsed?.schemaVersion === 1 && parsed?.sceneId === 'one-bedroom'
        && parsed?.options?.cellM === 0.25 && parsed?.options?.minGain === 0.004
        && Array.isArray(parsed?.result?.placements) && Array.isArray(parsed?.result?.steps)
        && Array.isArray(parsed?.result?.requirements) && parsed.result.requirements.length > 0
        && typeof parsed?.result?.objective === 'number' && typeof parsed?.result?.targetCount === 'number'
        && parsed?.result?.volume && typeof parsed.result.volume.cols === 'number'
        && parsed?.plan && Array.isArray(parsed.plan.placements)
        && !text.includes('undefined') && !text.includes('owner-token')
    ), '三维自适应结果 JSON 落盘');
    assert(adaptiveExport.result.requirements.length > 0 && adaptiveExport.plan.schemaVersion === 1, '导出自适应结果缺少需求或计划结构');
    assert(await setLabeledSelect(page, '体素网格', '0.5'), '未能修改三维自适应体素网格');
    await waitForText(page, '三维自适应参数已变更或无效，当前结果已失效；请重新点击“三维自适应布点”。', 15000);
    const badAdaptiveFile = join(tmp, 'adaptive-bad.json');
    writeFileSync(badAdaptiveFile, '{bad', 'utf8');
    const wrongSceneFile = join(tmp, 'adaptive-wrong-scene.json');
    writeFileSync(wrongSceneFile, JSON.stringify({ schemaVersion: 1, sceneId: 'other-scene', result: {}, plan: {} }), 'utf8');
    assert(await setAdaptiveFile(page, [badAdaptiveFile]), '未找到三维自适应结果文件输入框');
    await waitForText(page, '导入三维自适应结果失败：不是合法的 JSON', 15000);
    assert(await page.evaluate(`document.body.innerText.includes('三维自适应参数已变更或无效')`), '坏 JSON 导入失败后仍应保留参数失效提示');
    assert(await setAdaptiveFile(page, [wrongSceneFile]), '未找到三维自适应结果文件输入框');
    await waitForText(page, '导入三维自适应结果失败：三维自适应结果不属于当前场景', 15000);
    assert(await setAdaptiveFile(page, [adaptiveFile]), '未找到三维自适应结果文件输入框');
    await waitFor(async () => {
      const state = await page.evaluate(`({
        stale: document.body.innerText.includes('三维自适应参数已变更或无效'),
        error: document.body.innerText.includes('导入三维自适应结果失败'),
        cell: (() => {
          const entry = Array.from(document.querySelectorAll('label')).find((node) => (node.textContent || '').includes('体素网格'));
          const select = entry ? entry.querySelector('select') : null;
          return select ? select.value : null;
        })(),
        report: document.body.innerText.includes('三维自适应布点（F3-09）'),
      })`);
      return state.report && !state.stale && !state.error && state.cell === '0.25' ? state : null;
    }, '导入导出的合法三维自适应结果后恢复 0.25 参数并清除失效/错误提示', 30000);
    assert((await labeledSelectValue(page, '体素网格')) === '0.25', '合法导入后体素网格应恢复 0.25');
    assert((await labeledSelectValue(page, '最小增益')) === '0.004', '合法导入后最小增益应恢复 0.004');

    setStep('规划导入 E2E：场景 JSON 重新导出、坏 JSON 拒绝与导回往返');
    rmSync(join(downloadDir, 'one-bedroom.json'), { force: true });
    assert(await clickEnabledButton(page, '导出场景 JSON'), '未找到“导出场景 JSON”按钮');
    const sceneRoundTripText = await waitDownloadText(
      downloadDir,
      'one-bedroom.json',
      (text) => text.includes('"id": "one-bedroom"') && text.includes('"name": "一居室·石膏板"')
        && text.includes('"provenance"') && !text.includes('undefined') && !text.includes('owner-token'),
      '场景 JSON 重新导出落盘',
    );
    const sceneRoundTrip = JSON.parse(sceneRoundTripText);
    assert(sceneRoundTrip.id === 'one-bedroom' && Array.isArray(sceneRoundTrip.rooms) && sceneRoundTrip.rooms.length > 0, '重新导出的场景缺少 id/rooms');
    const badSceneFile = join(tmp, 'scene-import-bad.json');
    writeFileSync(badSceneFile, '{bad', 'utf8');
    assert(await setSceneFile(page, [badSceneFile]), '未找到场景 JSON 导入文件选择框');
    await waitForText(page, '导入失败：场景: JSON 解析失败', 15000);
    assert(await page.evaluate(`!document.body.innerText.includes('当前场景：')`), '坏场景 JSON 不应创建自定义场景');
    assert(await setSceneFile(page, [join(downloadDir, 'one-bedroom.json')]), '未找到场景 JSON 导入文件选择框');
    await waitForText(page, '当前场景：一居室·石膏板', 20000);
    await waitForText(page, '文件仅在浏览器本地读取，未上传。', 15000);
    await waitForText(page, `${sceneRoundTrip.rooms.length} 个房间 · `, 15000);
    await waitFor(() => page.evaluate(`!document.body.innerText.includes('导入失败：')`), '合法场景导入后导入错误消失', 15000);
    assert(await clickEnabledButton(page, '恢复预置户型'), '未找到“恢复预置户型”按钮');
    await waitFor(() => page.evaluate(`!document.body.innerText.includes('当前场景：')`), '恢复预置户型后自定义场景提示消失', 15000);

    const errors = await page.evaluate('window.__hearthErrors || []');
    assert(errors.length === 0, `规划导出页面控制台有错误：${errors.join(' | ')}`);
  } finally {
    rmSync(downloadDir, { recursive: true, force: true });
  }
}

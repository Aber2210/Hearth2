// Floor-plan local underlay editor browser E2E scenario (WU-237 / WU-251): on the offline planner page, open the local
// trace editor, gate on consent, inject a synthetic PNG, reject a corrupt PNG, exercise calibration errors and two
// points, drag a manual room, run the pixel-heuristic auto draft, rename/change kind, generate a legal custom scene,
// reject bad files/remove and reload the underlay, and clear everything when consent is withdrawn.
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { delay } from '../cdp.mjs';
import { assert, clickButton, clickCheckboxByLabel, clickEnabledButton, setField, waitFor, waitForText } from '../smoke-helpers.mjs';

const buttonDisabled = (page, text) => page.evaluate(`(() => {
  const button = Array.from(document.querySelectorAll('button')).find((node) => (node.textContent || '').trim() === ${JSON.stringify(text)});
  return button ? button.disabled : null;
})()`);

const setSelectByLabel = (page, label, value) => page.evaluate(`(() => {
  const select = Array.from(document.querySelectorAll('select')).find((node) => node.getAttribute('aria-label') === ${JSON.stringify(label)});
  if (!select) return false;
  const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set;
  setter.call(select, ${JSON.stringify(value)});
  select.dispatchEvent(new Event('change', { bubbles: true }));
  return true;
})()`);

const fieldValue = (page, label) => page.evaluate(`(() => {
  const node = Array.from(document.querySelectorAll('input, select')).find((item) => item.getAttribute('aria-label') === ${JSON.stringify(label)});
  return node ? node.value : null;
})()`);

const setUnderlayFile = async (page, files) => {
  await page.send('DOM.enable');
  const document = await page.send('DOM.getDocument', { depth: 0 });
  const index = await page.evaluate(`(() => {
    const inputs = Array.from(document.querySelectorAll('input[type="file"]'));
    const section = Array.from(document.querySelectorAll('section.card')).find((node) => (node.querySelector('h2')?.textContent || '').includes('户型图描线（本地）'));
    const target = section ? section.querySelector('input[type="file"]') : null;
    return target ? inputs.indexOf(target) : -1;
  })()`);
  if (index < 0) return false;
  const found = await page.send('DOM.querySelectorAll', { nodeId: document.root.nodeId, selector: 'input[type="file"]' });
  if (!found.nodeIds || found.nodeIds.length <= index) return false;
  await page.send('DOM.setFileInputFiles', { nodeId: found.nodeIds[index], files });
  return true;
};

const canvasPoint = async (page, px, py) => {
  const rect = await page.evaluate(`(() => {
    const canvas = document.querySelector('canvas[aria-label="户型图底图与描线画布"]');
    if (!canvas) return null;
    canvas.scrollIntoView({ block: 'center', inline: 'center' });
    const box = canvas.getBoundingClientRect();
    return { left: box.left, top: box.top, width: box.width, height: box.height };
  })()`);
  assert(rect && rect.width > 0 && rect.height > 0, '未找到可见的户型图描线画布');
  await delay(60);
  return { x: rect.left + (px / 160) * rect.width, y: rect.top + (py / 120) * rect.height };
};

const clickCanvas = async (page, px, py) => {
  const point = await canvasPoint(page, px, py);
  await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: point.x, y: point.y });
  await page.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: point.x, y: point.y, button: 'left', clickCount: 1 });
  await page.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: point.x, y: point.y, button: 'left', clickCount: 1 });
  await delay(80);
};

const dragCanvas = async (page, x1, y1, x2, y2) => {
  const start = await canvasPoint(page, x1, y1);
  const rect = await page.evaluate(`(() => {
    const canvas = document.querySelector('canvas[aria-label="户型图底图与描线画布"]');
    const box = canvas.getBoundingClientRect();
    return { left: box.left, top: box.top, width: box.width, height: box.height };
  })()`);
  const end = { x: rect.left + (x2 / 160) * rect.width, y: rect.top + (y2 / 120) * rect.height };
  await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: start.x, y: start.y });
  await page.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: start.x, y: start.y, button: 'left', clickCount: 1 });
  await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: (start.x + end.x) / 2, y: (start.y + end.y) / 2, button: 'left', buttons: 1 });
  await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: end.x, y: end.y, button: 'left', buttons: 1 });
  await page.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: end.x, y: end.y, button: 'left', clickCount: 1 });
  await delay(120);
};

export async function runFloorplanEditor({ page, hubPort, tmp, setStep }) {
  setStep('户型图描线 E2E：离线规划页、同意门禁与合成 PNG 注入');
  await page.send('Page.navigate', { url: `http://127.0.0.1:${hubPort}/?offline=1` });
  await waitForText(page, '本机演示 · 离线', 30000);
  const dataUrl = await page.evaluate(`(() => {
    const canvas = document.createElement('canvas');
    canvas.width = 160;
    canvas.height = 120;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, 160, 120);
    ctx.fillStyle = '#000000';
    ctx.fillRect(10, 10, 140, 2);
    ctx.fillRect(10, 108, 140, 2);
    ctx.fillRect(10, 10, 2, 100);
    ctx.fillRect(148, 10, 2, 100);
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(75, 108, 8, 2);
    return canvas.toDataURL('image/png');
  })()`);
  assert(typeof dataUrl === 'string' && dataUrl.startsWith('data:image/png;base64,'), '未能生成合成户型图 PNG');
  const planFile = join(tmp, 'underlay-floorplan.png');
  writeFileSync(planFile, Buffer.from(dataUrl.split(',')[1], 'base64'));
  const badFile = join(tmp, 'underlay-bad.txt');
  writeFileSync(badFile, 'not an image', 'utf8');
  const corruptFile = join(tmp, 'underlay-corrupt.png');
  writeFileSync(corruptFile, 'not a real png', 'utf8');

  assert(await clickButton(page, '规划'), '未找到“规划”页签');
  await waitForText(page, '这个家要做什么', 30000);
  assert(await clickEnabledButton(page, '从户型图描线'), '未找到“从户型图描线”按钮');
  await waitForText(page, '户型图描线（本地）', 15000);
  assert((await buttonDisabled(page, '选择户型图（PNG/JPG）')) === true, '未同意时“选择户型图（PNG/JPG）”应禁用');
  assert(await clickCheckboxByLabel(page, '同意仅在本地浏览器读取户型图'), '未找到本地使用同意复选框');
  await waitFor(async () => (await buttonDisabled(page, '选择户型图（PNG/JPG）')) === false, '同意后“选择户型图（PNG/JPG）”可用', 15000);
  assert(await setUnderlayFile(page, [planFile]), '未找到户型图文件选择输入');
  await waitForText(page, '当前底图：underlay-floorplan.png（仅本地内存，未上传）', 20000);
  await waitForText(page, '底图只在浏览器本地内存中显示；请先输入已知长度并点两点标定比例，再描房间。', 15000);
  await waitFor(() => page.evaluate(`Boolean(document.querySelector('canvas[aria-label="户型图底图与描线画布"]'))`), '户型图描线画布出现', 15000);
  assert((await buttonDisabled(page, '描房间')) === true, '未标定时“描房间”应禁用');
  assert((await buttonDisabled(page, '自动识别初稿')) === true, '未标定时“自动识别初稿”应禁用');
  assert((await buttonDisabled(page, '生成合法场景并送入规划器')) === true, '无房间时生成场景按钮应禁用');

  setStep('户型图描线 E2E：损坏 PNG 解码失败保留原底图');
  assert(await setUnderlayFile(page, [corruptFile]), '注入损坏 PNG 文件失败');
  await waitForText(page, '图片无法解码', 15000);
  await waitForText(page, '当前底图：underlay-floorplan.png（仅本地内存，未上传）', 15000);
  await waitFor(() => page.evaluate(`Boolean(document.querySelector('canvas[aria-label="户型图底图与描线画布"]'))`), '损坏图片拒绝后原底图与画布应保留', 15000);

  setStep('户型图描线 E2E：标定错误、两点标定、手动描房间与新增洞口');
  assert(await clickEnabledButton(page, '标定比例'), '未找到“标定比例”按钮');
  await waitForText(page, '标定中：点两点', 15000);
  await clickCanvas(page, 10, 60);
  await clickCanvas(page, 10, 60);
  await waitForText(page, '标尺两点不能重合', 15000);
  assert(await setField(page, '已知长度（米）', '0'), '未找到已知长度输入框');
  await clickCanvas(page, 20, 60);
  await waitForText(page, '已知长度必须大于 0', 15000);
  assert(await setField(page, '已知长度（米）', '1'), '未能恢复已知长度为 1');
  assert(await clickEnabledButton(page, '标定中：点两点'), '未能退出标定模式');
  assert(await clickEnabledButton(page, '标定比例'), '未找到“标定比例”按钮');
  await waitForText(page, '标定中：点两点', 15000);
  await clickCanvas(page, 10, 60);
  await clickCanvas(page, 20, 60);
  await waitForText(page, '比例已标定：1 像素 ≈ 0.10000 m。切换到“描房间”，在图上拖出房间矩形。', 15000);
  assert((await buttonDisabled(page, '描房间')) === false, '标定后“描房间”应可用');
  assert((await buttonDisabled(page, '自动识别初稿')) === false, '标定后“自动识别初稿”应可用');
  assert(await clickEnabledButton(page, '描房间'), '未找到可用的“描房间”按钮');
  await waitForText(page, '描房间中：拖矩形', 15000);
  await dragCanvas(page, 40, 40, 90, 80);
  await waitForText(page, '房间（1 个 · 约 20.0 m²）', 15000);
  await waitForText(page, '5.00×4.00 m', 15000);
  assert((await fieldValue(page, '房间 1 名称')) === '房间 1', '手动描房间默认名应为“房间 1”');
  assert((await fieldValue(page, '房间 1 类型')) === 'living', '手动描房间默认类型应为客厅');
  assert(await clickEnabledButton(page, '添加门窗洞口'), '未找到“添加门窗洞口”按钮');
  await waitFor(() => page.evaluate(`Boolean(document.querySelector('select[aria-label="洞口 1 类型"]'))`), '手动新增洞口行出现', 15000);
  assert((await buttonDisabled(page, '生成合法场景并送入规划器')) === false, '有房间且已标定时生成场景按钮应可用');

  setStep('户型图描线 E2E：自动识别初稿、校正与生成自定义场景');
  assert(await clickEnabledButton(page, '自动识别初稿'), '未找到可用的“自动识别初稿”按钮');
  await waitForText(page, '已识别 1 个房间、1 个洞口候选（本地像素启发式，低置信度；请改名并人工校正尺寸/门窗类型后再生成）。', 20000);
  await waitFor(() => page.evaluate(`(() => {
    const section = Array.from(document.querySelectorAll('section.card')).find((node) => (node.querySelector('h2')?.textContent || '').includes('户型图描线（本地）'));
    const room = section ? section.querySelector('input[aria-label="房间 1 名称"]') : null;
    const opening = section ? section.querySelector('select[aria-label="洞口 1 类型"]') : null;
    return Boolean(room && room.value === '房间 1' && opening);
  })()`), '自动初稿替换为 1 个房间与 1 个洞口候选', 15000);
  const replaced = await page.evaluate(`(() => {
    const section = Array.from(document.querySelectorAll('section.card')).find((node) => (node.querySelector('h2')?.textContent || '').includes('户型图描线（本地）'));
    return section ? section.textContent || '' : '';
  })()`);
  assert(!replaced.includes('5.00×4.00 m'), '自动初稿应替换此前手动描线的 5.00×4.00 m 房间');
  assert(await setField(page, '房间 1 名称', '合成客厅'), '未能重命名自动识别房间');
  assert(await setSelectByLabel(page, '房间 1 类型', 'bedroom'), '未能修改自动识别房间类型');
  assert((await fieldValue(page, '房间 1 名称')) === '合成客厅' && (await fieldValue(page, '房间 1 类型')) === 'bedroom', '自动初稿人工校正未生效');
  assert(await clickEnabledButton(page, '生成合法场景并送入规划器'), '未找到“生成合法场景并送入规划器”按钮');
  await waitForText(page, '已生成合法场景：1 个房间 · ', 20000);
  await waitForText(page, '来源为人工描线 + 两点标定，不等同实测；已送入规划器。', 15000);
  await waitForText(page, '当前场景：描线户型', 20000);
  await waitForText(page, '文件仅在浏览器本地读取，未上传。', 15000);

  setStep('户型图描线 E2E：坏文件类型拒绝、删除并重新载入底图与取消同意清理');
  assert(await setUnderlayFile(page, [badFile]), '注入坏类型文件失败');
  await waitForText(page, '仅支持 PNG 或 JPG 户型图', 15000);
  await waitForText(page, '当前底图：underlay-floorplan.png（仅本地内存，未上传）', 15000);
  await waitFor(() => page.evaluate(`Boolean(document.querySelector('canvas[aria-label="户型图底图与描线画布"]'))`), '坏文件后原有底图应保留', 15000);
  assert(await clickEnabledButton(page, '删除底图'), '未找到删除底图按钮');
  await waitForText(page, '底图预览已删除，临时图片已从内存释放；描线已清空。', 15000);
  await waitFor(() => page.evaluate(`!document.querySelector('canvas[aria-label="户型图底图与描线画布"]') && !document.body.innerText.includes('当前底图：')`), '删除底图后画布与底图提示清除', 15000);
  assert(await page.evaluate(`!document.body.innerText.includes('删除底图')`), '删除底图后按钮应隐藏');
  assert(await setUnderlayFile(page, [planFile]), '删除底图后重新注入合法 PNG 失败');
  await waitForText(page, '当前底图：underlay-floorplan.png（仅本地内存，未上传）', 20000);
  await waitFor(() => page.evaluate(`Boolean(document.querySelector('canvas[aria-label="户型图底图与描线画布"]'))`), '重新注入后画布恢复', 15000);
  assert(await clickCheckboxByLabel(page, '同意仅在本地浏览器读取户型图'), '未能取消本地使用同意');
  await waitForText(page, '已取消同意：底图预览与描线已清除，不会生成任何场景。', 15000);
  await waitFor(() => page.evaluate(`!document.querySelector('canvas[aria-label="户型图底图与描线画布"]')`), '取消同意后描线画布清除', 15000);
  await waitFor(async () => (await buttonDisabled(page, '选择户型图（PNG/JPG）')) === true, '取消同意后选择户型图禁用', 15000);
  const errors = await page.evaluate('window.__hearthErrors || []');
  assert(errors.length === 0, `户型图描线页面控制台有错误：${errors.join(' | ')}`);
}

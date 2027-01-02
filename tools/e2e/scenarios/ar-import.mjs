// AR import panel browser E2E scenario (WU-188 / WU-245 / WU-250 / WU-252): on the offline planner page, check the consent
// gate (checkbox and drop), load the built-in synthetic ARCore sample, download the sample through CDP and verify the file,
// inject bad/empty/invalid/oversized/schema-invalid files through the hidden picker, drop bad/valid files, then load the
// downloaded file, and restore the preset scene.
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { assert, clickButton, clickCheckboxByLabel, clickEnabledButton, waitFor, waitForText } from '../smoke-helpers.mjs';

const disabledButton = (page, text) => page.evaluate(`(() => {
  const button = Array.from(document.querySelectorAll('button')).find((node) => (node.textContent || '').trim() === ${JSON.stringify(text)});
  return button ? button.disabled : null;
})()`);

const setArFile = async (page, files) => {
  await page.send('DOM.enable');
  const document = await page.send('DOM.getDocument', { depth: 0 });
  const index = await page.evaluate(`(() => {
    const inputs = Array.from(document.querySelectorAll('input[type="file"]'));
    const panel = Array.from(document.querySelectorAll('.box')).find((node) => (node.textContent || '').includes('导入 AR 扫描（RoomPlan / ARCore 导出 JSON）'));
    const target = panel ? panel.querySelector('input[type="file"]') : null;
    return target ? inputs.indexOf(target) : -1;
  })()`);
  if (index < 0) return false;
  const found = await page.send('DOM.querySelectorAll', { nodeId: document.root.nodeId, selector: 'input[type="file"]' });
  if (!found.nodeIds || found.nodeIds.length <= index) return false;
  await page.send('DOM.setFileInputFiles', { nodeId: found.nodeIds[index], files });
  return true;
};

const waitDownloadText = (dir, fileName, check, label) => waitFor(() => {
  const path = join(dir, fileName);
  if (!existsSync(path)) return '';
  const text = readFileSync(path, 'utf8');
  return check(text) ? text : '';
}, label, 20000);

const dropArFile = (page, name, content, type) => page.evaluate(`(() => {
  const panel = Array.from(document.querySelectorAll('.box')).find((node) => (node.textContent || '').includes('导入 AR 扫描（RoomPlan / ARCore 导出 JSON）'));
  if (!panel) return false;
  const file = new File([${JSON.stringify(content)}], ${JSON.stringify(name)}, { type: ${JSON.stringify(type)} });
  const propsKey = Object.keys(panel).find((item) => item.startsWith('__reactProps$'));
  const onDrop = propsKey ? panel[propsKey]?.onDrop : null;
  if (typeof onDrop !== 'function') return false;
  let prevented = false;
  onDrop({
    preventDefault: () => { prevented = true; },
    dataTransfer: { files: [file] },
  });
  return prevented;
})()`);

const SUMMARY_START = '已导入 ARCore 导出：1 个房间 · ';
const SUMMARY_END = ' 堵墙 · 2 个门窗洞口（来源标注 ar-measure，需在 2D 中人工校正）；无额外警告。原始文件仅在浏览器本地解析，未上传、未保留。';

export async function runArImportPanel({ page, hubPort, tmp, setStep }) {
  setStep('AR 导入 E2E：离线规划页与同意门禁');
  await page.send('Page.navigate', { url: `http://127.0.0.1:${hubPort}/?offline=1` });
  await waitForText(page, '本机演示 · 离线', 30000);
  assert(await clickButton(page, '规划'), '未找到“规划”页签');
  await waitForText(page, '这个家要做什么', 30000);
  assert(await clickButton(page, '导入 AR 扫描'), '未找到“导入 AR 扫描”按钮');
  await waitForText(page, '导入 AR 扫描（RoomPlan / ARCore 导出 JSON）', 15000);
  await waitForText(page, '本页不接入手机 AR 实时采集。', 15000);
  assert((await disabledButton(page, '载入内置样例')) === true, '未同意时“载入内置样例”应禁用');
  assert((await disabledButton(page, '选择 AR 扫描 JSON')) === true, '未同意时“选择 AR 扫描 JSON”应禁用');
  assert((await disabledButton(page, '下载内置样例 JSON')) === false, '“下载内置样例 JSON”应无需同意即可用');
  assert(await dropArFile(page, 'ar-drop-pre.json', '{}', 'application/json'), '未找到 AR 导入拖放区域');
  await waitForText(page, '请先勾选确认：AR 扫描文件仅在浏览器本地解析，不上传、不保留原始文件。', 15000);
  assert(await page.evaluate(`!document.body.innerText.includes('当前场景：')`), '未同意时拖放 AR 文件不应导入场景');

  setStep('AR 导入 E2E：载入内置样例与恢复预置户型');
  assert(await clickCheckboxByLabel(page, '我确认仅在本地解析 AR 文件'), '未找到本地解析同意复选框');
  await waitFor(async () => (await disabledButton(page, '载入内置样例')) === false, '同意后“载入内置样例”可用', 15000);
  assert(await clickEnabledButton(page, '载入内置样例'), '未找到可用的“载入内置样例”按钮');
  await waitFor(() => page.evaluate(`(() => {
    const text = document.body.innerText;
    return text.includes(${JSON.stringify(SUMMARY_START)}) && text.includes(${JSON.stringify(SUMMARY_END)});
  })()`), 'AR 导入摘要（房间/墙/洞口/无警告/本地未上传）', 30000);
  await waitForText(page, '当前场景：', 15000);
  await waitForText(page, '1 个房间 ·', 15000);
  await waitFor(() => page.evaluate(`document.body.innerText.includes('文件仅在浏览器本地读取，未上传。')`), '自定义场景本地读取提示', 15000);
  assert((await disabledButton(page, '下载内置样例 JSON')) === false, '导入后“下载内置样例 JSON”仍应可用');

  setStep('AR 导入 E2E：样例下载落盘与文件校验');
  const downloadDir = mkdtempSync(join(tmpdir(), 'hearth-ar-download-'));
  try {
    await page.send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: downloadDir });
  } catch {
    await page.send('Page.setDownloadBehavior', { behavior: 'allow', downloadPath: downloadDir });
  }
  assert(await clickEnabledButton(page, '下载内置样例 JSON'), '未找到可用的“下载内置样例 JSON”按钮');
  const sampleText = await waitDownloadText(
    downloadDir,
    'arcore-sample.json',
    (text) => text.includes('"format": "arcore"') && !text.includes('owner-token') && !text.includes('undefined'),
    '内置 ARCore 样例 JSON 落盘',
  );
  const sampleDoc = JSON.parse(sampleText);
  assert(
    sampleDoc.format === 'arcore' && sampleDoc.schemaVersion === 1 && sampleDoc.unit === 'm'
      && sampleDoc.rooms?.length === 1 && sampleDoc.rooms[0]?.id === 'living'
      && sampleDoc.walls?.length === 4 && sampleDoc.doors?.length === 1 && sampleDoc.windows?.length === 1,
    `下载的内置样例结构不符：${JSON.stringify(sampleDoc).slice(0, 300)}`,
  );
  const badExtFile = join(tmp, 'ar-import-bad.txt');
  writeFileSync(badExtFile, '{}', 'utf8');
  const emptyFile = join(tmp, 'ar-import-empty.json');
  writeFileSync(emptyFile, '', 'utf8');
  const badJsonFile = join(tmp, 'ar-import-bad.json');
  writeFileSync(badJsonFile, '{not json', 'utf8');
  assert(await setArFile(page, [badExtFile]), '未找到 AR 扫描文件选择输入');
  await waitForText(page, '请选择 .json 格式的 AR 扫描导出文件', 15000);
  assert(await setArFile(page, [emptyFile]), '未找到 AR 扫描文件选择输入');
  await waitForText(page, 'AR 扫描文件为空', 15000);
  assert(await setArFile(page, [badJsonFile]), '未找到 AR 扫描文件选择输入');
  await waitForText(page, 'AR 扫描文件不是合法 JSON', 15000);

  setStep('AR 导入 E2E：超大文件拒绝与结构不合法 JSON 报错');
  const oversizedFile = join(tmp, 'ar-import-oversized.json');
  writeFileSync(oversizedFile, 'x'.repeat(2 * 1024 * 1024 + 1), 'utf8');
  assert(await setArFile(page, [oversizedFile]), '未找到 AR 扫描文件选择输入');
  await waitForText(page, 'AR 扫描文件过大（最多 2 MiB）', 15000);
  assert(
    await page.evaluate(`!document.body.innerText.includes(${JSON.stringify(SUMMARY_START)}) && document.body.innerText.includes('当前场景：')`),
    '超大 AR 文件拒绝后应清除导入摘要并保留当前场景',
  );
  const schemaBadFile = join(tmp, 'ar-import-schema-bad.json');
  writeFileSync(schemaBadFile, JSON.stringify({ format: 'arcore', schemaVersion: 1, unit: 'm', rooms: [] }), 'utf8');
  assert(await setArFile(page, [schemaBadFile]), '未找到 AR 扫描文件选择输入');
  await waitForText(page, 'AR 扫描没有房间数据', 15000);
  assert(
    await page.evaluate(`!document.body.innerText.includes('已导入 ARCore 导出：') && document.body.innerText.includes('当前场景：')`),
    '结构不合法 AR JSON 失败后不应显示导入摘要或替换当前场景',
  );
  assert(await setArFile(page, [join(downloadDir, 'arcore-sample.json')]), '未找到 AR 扫描文件选择输入');
  await waitFor(() => page.evaluate(`(() => {
    const text = document.body.innerText;
    return text.includes(${JSON.stringify(SUMMARY_START)}) && text.includes(${JSON.stringify(SUMMARY_END)});
  })()`), '下载的样例文件选择后还原导入摘要', 20000);
  await waitForText(page, '当前场景：', 15000);

  setStep('AR 导入 E2E：拖放坏扩展名拒绝与合法 JSON 拖放导入');
  assert(await dropArFile(page, 'ar-drop-bad.txt', '{}', 'text/plain'), '未找到 AR 导入拖放区域');
  await waitForText(page, '请选择 .json 格式的 AR 扫描导出文件', 15000);
  assert(
    await page.evaluate(`!document.body.innerText.includes(${JSON.stringify(SUMMARY_START)})`),
    '拖放坏扩展名文件后应清除导入摘要',
  );
  assert(await dropArFile(page, 'ar-drop-sample.json', sampleText, 'application/json'), '未能向 AR 导入面板拖放文件');
  await waitFor(() => page.evaluate(`(() => {
    const text = document.body.innerText;
    return text.includes(${JSON.stringify(SUMMARY_START)}) && text.includes(${JSON.stringify(SUMMARY_END)});
  })()`), '拖放合法 AR JSON 后还原导入摘要', 20000);
  await waitForText(page, '当前场景：', 15000);
  rmSync(downloadDir, { recursive: true, force: true });

  assert(await clickEnabledButton(page, '恢复预置户型'), '未找到“恢复预置户型”按钮');
  await waitFor(() => page.evaluate(`!document.body.innerText.includes('当前场景：')`), '恢复预置户型后自定义场景提示消失', 15000);
  const errors = await page.evaluate('window.__hearthErrors || []');
  assert(errors.length === 0, `AR 导入页面控制台有错误：${errors.join(' | ')}`);
}

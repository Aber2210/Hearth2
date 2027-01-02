// Offline plan adoption in-panel consent E2E (D8 / R1-C-05, WU-285): replaces browser window.confirm with an
// in-page confirmation panel, writes confirmed consent to the local browser ledger before adopting, supports
// cancel-without-ledger and revoke from the ledger list, and never invokes window.confirm.
// Runs on the initial preset plan after first worker plan settles (busy initial=true -> no stale-result race).
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { assert, clickButton, clickEnabledButton, waitFor, waitForText } from '../smoke-helpers.mjs';

const LOCAL_KEY = 'hearth.localPlanConsents.v1';

export async function runPlanAdoptConsent({ page, hubPort, setStep }) {
  const downloadDir = mkdtempSync(join(tmpdir(), 'hearth-plan-adopt-dl-'));
  try {
    try {
      await page.send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: downloadDir });
    } catch {
      await page.send('Page.setDownloadBehavior', { behavior: 'allow', downloadPath: downloadDir });
    }

    setStep('离线采用方案：内联知情同意确认与本地台账');
    await page.send('Page.navigate', { url: `http://127.0.0.1:${hubPort}/?offline=1` });
    await waitForText(page, '本机演示 · 离线', 30000);
    assert(await clickButton(page, '规划'), '未找到“规划”页签');
    await waitForText(page, '这个家要做什么', 30000);
    // On fresh load PlannerPage starts with busy=true; 规划中…… disappears only once worker plan is committed.
    await waitFor(() => page.evaluate(`(() => {
      const text = document.body.innerText;
      return text.includes('设备与位置') && !text.includes('规划中……') && document.querySelectorAll('ol.devices > li').length > 0;
    })()`), '初始预案 worker 规划完成并渲染设备与点位', 30000);

    await page.evaluate(`window.__hearthConfirmCalls = 0; window.confirm = () => { window.__hearthConfirmCalls += 1; return false; }; true`);

    // Read default scene id from real export (expected ledger sceneId only; we do not import or change scene).
    assert(await clickEnabledButton(page, '导出场景 JSON'), '未找到“导出场景 JSON”按钮');
    const sceneFile = join(downloadDir, 'one-bedroom.json');
    const exported = await waitFor(() => {
      if (!existsSync(sceneFile)) return '';
      try {
        const parsed = JSON.parse(readFileSync(sceneFile, 'utf8'));
        return typeof parsed.id === 'string' && parsed.id !== '' ? parsed : '';
      } catch {
        return '';
      }
    }, '导出默认场景 JSON 落盘以读取场景 id', 20000);
    const expectedSceneId = exported.id;

    // 1) Cancel keeps plan unadopted, closes panel and writes nothing to the local consent ledger.
    assert(await clickEnabledButton(page, '在本机演示里运行这套方案'), '未找到可点击的离线采用按钮');
    await waitForText(page, '采用前请确认知情同意', 10000);
    const panelInfo = await page.evaluate(`(() => {
      const el = document.querySelector('[aria-label="采用方案知情同意确认"]');
      return el ? el.textContent || '' : '';
    })()`);
    assert(panelInfo.includes('侵入') && panelInfo.includes('隐蔽') && panelInfo.includes('请确认已向被监护者说明并取得同意'), `内联确认面板列出敏感技术与隐私等级：${panelInfo}`);

    assert(await clickButton(page, '取消采用'), '未找到取消采用按钮');
    await waitFor(() => page.evaluate(`document.querySelector('[aria-label="采用方案知情同意确认"]') === null`), '取消后内联确认面板收起', 5000);
    const afterCancel = await page.evaluate(`({
      raw: localStorage.getItem(${JSON.stringify(LOCAL_KEY)}),
      confirmCalls: window.__hearthConfirmCalls || 0,
      hasZeroSummary: document.body.textContent.includes('本地采用同意记录（0 条）'),
    })`);
    const cancelRecords = afterCancel.raw ? JSON.parse(afterCancel.raw).records : [];
    assert(cancelRecords.length === 0, '取消采用不写本地同意台账');
    assert(afterCancel.confirmCalls === 0, '取消流程未调用 window.confirm');
    assert(afterCancel.hasZeroSummary, '取消后本地采用同意记录列表显示 0 条');

    // 2) Confirm writes local consent ledger BEFORE adopting, then adopts (panel closes only when adoptPlan returned true).
    assert(await clickEnabledButton(page, '在本机演示里运行这套方案'), '再次点击离线采用按钮失败');
    await waitForText(page, '采用前请确认知情同意', 10000);
    assert(await clickButton(page, '确认已获同意并采用'), '未找到确认已获同意并采用按钮');

    const ledgerAfterConfirm = await waitFor(() => page.evaluate(`((expectedId) => {
      const raw = localStorage.getItem(${JSON.stringify(LOCAL_KEY)});
      if (!raw) return null;
      const records = JSON.parse(raw).records || [];
      const active = records.filter((r) => !r.revokedAt);
      return active.length === 1 && active[0].sceneId === expectedId ? records : null;
    })(${JSON.stringify(expectedSceneId)})`), '确认后本机 localStorage 写入对应场景的有效同意台账记录', 15000);
    assert(Array.isArray(ledgerAfterConfirm[0].techIds) && ledgerAfterConfirm[0].techIds.length > 0 && ledgerAfterConfirm[0].techIds.every((t) => typeof t === 'string'), `台账记录含需同意敏感技术列表：${JSON.stringify(ledgerAfterConfirm[0].techIds)}`);
    await waitFor(() => page.evaluate(`document.querySelector('[aria-label="采用方案知情同意确认"]') === null`), 'adoptPlan 成功后确认面板收起并跳转', 10000);

    // 3) Return to planner: ledger list shows the record and revoking marks revokedAt without deleting history.
    assert(await clickButton(page, '规划'), '返回规划页签失败');
    await waitFor(() => page.evaluate(`document.body.textContent.includes('本地采用同意记录（1 条）')`), '本地采用同意记录列表显示 1 条', 15000);
    // Expand <details> like a user so innerText assertions can read record details and the notice paragraph.
    assert(await page.evaluate(`(() => {
      const summary = Array.from(document.querySelectorAll('summary')).find((s) => (s.textContent || '').includes('本地采用同意记录'));
      if (!summary) return false;
      if (summary.parentElement && !summary.parentElement.open) summary.click();
      return Boolean(summary.parentElement && summary.parentElement.open);
    })()`), '未展开本地采用同意记录列表');
    const id = ledgerAfterConfirm[0].id;
    assert(await clickButton(page, `撤销本地同意 ${id}`), '未找到撤销本地同意按钮');
    await waitForText(page, `已撤销本地同意记录 ${id}`, 5000);
    const afterRevoke = await page.evaluate(`JSON.parse(localStorage.getItem(${JSON.stringify(LOCAL_KEY)})).records`);
    assert(afterRevoke.length === 1 && typeof afterRevoke[0].revokedAt === 'string', '撤销写 revokedAt 且保留台账历史');

    const finalConfirmCalls = await page.evaluate(`window.__hearthConfirmCalls || 0`);
    assert(finalConfirmCalls === 0, '整个离线采用流程 window.confirm 调用次数为 0');
    const errors = await page.evaluate('window.__hearthErrors || []');
    assert(errors.length === 0, `采用知情同意场景控制台有错误：${errors.join(' | ')}`);
  } finally {
    rmSync(downloadDir, { recursive: true, force: true });
  }
}

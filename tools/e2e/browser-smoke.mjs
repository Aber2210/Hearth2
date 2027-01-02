// Automated browser E2E smoke test (M0 / engineering): starts real relay + hub(s) with temporary accounts/data,
// drives the built web app in a headless Chromium browser over CDP (no Playwright dependency), and verifies the
// owner/caregiver local flows, shared-token/offline modes, short-TTL session expiry and the remote relay flow.
// Scenario steps live in tools/e2e/scenarios/{local,remote,modes}.mjs (WU-077); this file only orchestrates
// startup, failure diagnostics and cleanup. Run `npm run build` first, then `npm run e2e:browser`.
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { delay, freePort, httpCall, killTree, launchBrowser } from './cdp.mjs';
import { assert, startNode, waitFor, waitForRelayHub } from './smoke-helpers.mjs';
import { runCaregiver, runLocalOwner, runTotpLockout, runTotpLogin, runWebhookKeyRotation } from './scenarios/local.mjs';
import { runDeliveryAndAck, runRemoteMismatchAndTotp, runRemoteMode, runRemoteSessionExpiry } from './scenarios/remote.mjs';
import { runAuditVerification, runLegacyTokenMode, runOfflineMode, runSessionExpiry } from './scenarios/modes.mjs';
import { runReconnectMode } from './scenarios/reconnect.mjs';
import { runRestartPersistence } from './scenarios/restart.mjs';
import { runDeadLetterPagination } from './scenarios/pagination.mjs';
import { runReplayChainFailures } from './scenarios/replay-chain-failures.mjs';
import { runReplayVerifyFailure } from './scenarios/replay-verify.mjs';
import { runWebhookRetry } from './scenarios/retry.mjs';
import { runTlsMode } from './scenarios/tls.mjs';
import { runWebhookDeadLetterAndHistory, runWebhookPolicyAndReceipt, runWebhookRestrictions } from './scenarios/webhook.mjs';
import { runOpsPanel } from './scenarios/ops.mjs';
import { runDrillReportPanel } from './scenarios/reports.mjs';
import { runSmartHomeForm } from './scenarios/smarthome.mjs';
import { runArImportPanel } from './scenarios/ar-import.mjs';
import { runFloorplanEditor } from './scenarios/floorplan.mjs';
import { runVoxelOverlay } from './scenarios/voxel-overlay.mjs';
import { runPlannerExports } from './scenarios/planner-exports.mjs';
import { runPlanAdoptConsent } from './scenarios/plan-adopt-consent.mjs';
import { runRuntimePanel } from './scenarios/runtime.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const DIST = join(ROOT, 'apps', 'web', 'dist', 'index.html');

const ACCOUNTS = [
  { id: 'owner', name: '房主', role: 'owner', token: 'owner-token' },
  { id: 'caregiver', name: '照护者', role: 'caregiver', token: 'care-token' },
  { id: 'guest', name: '访客', role: 'guest', token: 'guest-token' },
  { id: 'totp-owner', name: '双因素房主', role: 'owner', token: 'totp-token', totpSecret: 'JBSWY3DPEHPK3PXP' },
  { id: 'totp-guard', name: '双因素值守', role: 'guest', token: 'guard-token', totpSecret: 'JBSWY3DPEHPK3PXP' },
];

/** What the page showed when a step failed: the visible text and the console errors the app collected. */
async function dumpPage(page) {
  if (!page) return;
  try {
    const state = await Promise.race([
      page.evaluate(`(() => ({ url: location.href, text: document.body.innerText, errors: window.__hearthErrors || [] }))()`),
      delay(3000).then(() => undefined),
    ]);
    if (!state) {
      console.error('\n[page] 三秒内没有应答');
      return;
    }
    console.error(`\n[page]\n${state.url}\n${state.text.slice(0, 1500)}`);
    if (state.errors.length) console.error(`控制台错误：${state.errors.join(' | ')}`);
  } catch {
    // The page may already be gone.
  }
}

/** The relay handshake records of every data directory, so a step that waited for a handshake says which side stalled. */
function dumpRelayAudits(tmp) {
  let dirs;
  try {
    dirs = readdirSync(tmp, { withFileTypes: true }).filter((entry) => entry.isDirectory()).map((entry) => entry.name);
  } catch {
    return;
  }
  for (const name of dirs) {
    const file = join(tmp, name, 'audit.jsonl');
    if (!existsSync(file)) continue;
    const kinds = [];
    for (const line of readFileSync(file, 'utf8').split('\n')) {
      if (line.trim() === '') continue;
      try {
        const record = JSON.parse(line);
        if (typeof record.kind === 'string' && record.kind.startsWith('relay.')) {
          kinds.push(record.data?.reason ? `${record.kind}(${record.data.reason})` : record.kind);
        }
      } catch {
        // A torn last line is not what the dump is for.
      }
    }
    if (kinds.length) console.error(`\n[${name}/audit.jsonl 中继记录]\n${kinds.join(' · ')}`);
  }
}

async function main() {
  assert(existsSync(DIST), '未找到 apps/web/dist/index.html：请先运行 npm run build');
  const tmp = mkdtempSync(join(tmpdir(), 'hearth-e2e-'));
  const dataDir = join(tmp, 'data');
  mkdirSync(dataDir, { recursive: true });
  const accountsPath = join(tmp, 'accounts.json');
  writeFileSync(accountsPath, JSON.stringify(ACCOUNTS), 'utf8');
  let relay;
  let hub;
  let browser;
  let page;
  // Hubs started later by scenario modules are kept here so failure diagnostics and cleanup still see them.
  const services = { totpHub: undefined, legacyHub: undefined, tlsHub: undefined, reconnectHub: undefined, expiryHub: undefined, expiryRemoteHub: undefined, restartHub: undefined, restartServer: undefined, retryHub: undefined, retryServer: undefined, paginationHub: undefined, paginationServer: undefined, replayVerifyHub: undefined, replayChainSeedHub: undefined, replayChainHub: undefined, reportsHub: undefined, smartHomeHub: undefined, runtimeHub: undefined };
  let step = '初始化';
  const setStep = (next) => {
    step = next;
  };
  try {
    const relayPort = await freePort();
    const hubPort = await freePort();
    step = '启动中继与网关';
    relay = startNode(['apps/hub/src/relay-main.ts', '--port', String(relayPort), '--host', '127.0.0.1'], 'relay');
    await waitFor(async () => {
      const response = await httpCall(`http://127.0.0.1:${relayPort}/`);
      return response.status > 0;
    }, '中继 HTTP 就绪', 60000);
    hub = startNode([
      'apps/hub/src/main.ts',
      '--port', String(hubPort), '--host', '127.0.0.1',
      '--accounts', accountsPath, '--data', dataDir,
      '--relay-url', `ws://127.0.0.1:${relayPort}/relay`, '--relay-channel', 'home-smoke',
      '--drill', 'fall-living-room', '--notify-allow-private-webhooks',
    ], 'hub');
    const hubKey = await waitForRelayHub(hubPort, hub, 'home-smoke');

    step = '启动无头浏览器';
    browser = await launchBrowser(join(tmp, 'browser-profile'));
    page = browser.page;

    const { selected } = await runLocalOwner({ page, hubPort, setStep });
    await runWebhookKeyRotation({ page, hubPort, setStep });
    await runCaregiver({ page, hubPort, setStep });
    await runOpsPanel({ page, hubPort, tmp, setStep });
    await runDrillReportPanel({ page, tmp, accountsPath, setStep, services });
    await runSmartHomeForm({ page, tmp, accountsPath, setStep, services });
    await runTotpLockout({ page, hubPort, setStep });
    await runTotpLogin({ page, hubPort, setStep });
    await runRemoteMode({ page, hubPort, relayPort, hubKey, setStep });
    await runRemoteMismatchAndTotp({ page, relayPort, tmp, accountsPath, setStep, services });
    await runDeliveryAndAck({ page, hubPort, setStep });
    await runWebhookPolicyAndReceipt({ page, hubPort, setStep, services });
    await runWebhookDeadLetterAndHistory({ page, hubPort, setStep, services });
    await runWebhookRestrictions({ page, hubPort, setStep, services });
    await runRestartPersistence({ page, tmp, accountsPath, setStep, services });
    await runWebhookRetry({ page, tmp, accountsPath, setStep, services });
    await runDeadLetterPagination({ page, tmp, accountsPath, setStep, services });
    await runLegacyTokenMode({ page, tmp, setStep, services });
    await runTlsMode({ page, tmp, setStep, services });
    await runReconnectMode({ page, tmp, setStep, services });
    await runOfflineMode({ page, hubPort, setStep });
    await runArImportPanel({ page, hubPort, tmp, setStep });
    await runFloorplanEditor({ page, hubPort, tmp, setStep });
    await runVoxelOverlay({ page, hubPort, tmp, setStep });
    await runPlannerExports({ page, hubPort, tmp, setStep });
    await runPlanAdoptConsent({ page, hubPort, setStep });
    await runRuntimePanel({ page, tmp, accountsPath, setStep, services });
    await runSessionExpiry({ page, tmp, accountsPath, setStep, services });
    await runRemoteSessionExpiry({ page, relayPort, tmp, accountsPath, setStep, services });
    await runReplayVerifyFailure({ page, tmp, accountsPath, setStep, services });
    await runReplayChainFailures({ page, tmp, accountsPath, setStep, services });
    await runAuditVerification({ hubPort, dataDir, selected, setStep });
  } catch (error) {
    console.error(`\n✗ 浏览器自动化冒烟失败（步骤：${step}）`);
    console.error(error instanceof Error ? error.message : String(error));
    await dumpPage(page);
    dumpRelayAudits(tmp);
    for (const service of [relay, hub, services.totpHub, services.legacyHub, services.tlsHub, services.reconnectHub, services.restartHub, services.retryHub, services.paginationHub, services.expiryHub, services.expiryRemoteHub, services.replayVerifyHub, services.replayChainSeedHub, services.replayChainHub, services.reportsHub, services.smartHomeHub, services.runtimeHub]) {
      if (service) console.error(`\n[${service.label} exit=${service.child.exitCode}]\n${(service.err.trim() || service.out.trim()).slice(-1200)}`);
    }
    process.exitCode = 1;
  } finally {
    try {
      await browser?.close();
    } catch {
      // Already gone.
    }
    try {
      services.webhookServer?.closeAllConnections?.();
      services.webhookServer?.close();
      services.restartServer?.closeAllConnections?.();
      services.restartServer?.close();
      services.retryServer?.closeAllConnections?.();
      services.retryServer?.close();
      services.paginationServer?.closeAllConnections?.();
      services.paginationServer?.close();
    } catch {
      // Already closed.
    }
    killTree(relay?.child);
    killTree(hub?.child);
    killTree(services.totpHub?.child);
    killTree(services.legacyHub?.child);
    killTree(services.tlsHub?.child);
    killTree(services.reconnectHub?.child);
    killTree(services.restartHub?.child);
    killTree(services.retryHub?.child);
    killTree(services.paginationHub?.child);
    killTree(services.expiryHub?.child);
    killTree(services.expiryRemoteHub?.child);
    killTree(services.replayVerifyHub?.child);
    killTree(services.replayChainSeedHub?.child);
    killTree(services.replayChainHub?.child);
    killTree(services.reportsHub?.child);
    killTree(services.smartHomeHub?.child);
    killTree(services.runtimeHub?.child);
    await delay(250);
    try {
      rmSync(tmp, { recursive: true, force: true });
    } catch {
      // Profile files may still be locked on Windows; temp dir is disposable.
    }
  }
}

await main();

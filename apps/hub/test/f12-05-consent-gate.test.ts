// F12-05 consent gate (D7 / R1-C-05, WU-285 ADR-035): level-triggered gate — whenever any consent required by the
// running plan is missing (never granted, partially granted, revoked or expired), monitoring pauses in privacy
// mode and mode/drill/alerts are blocked until every required technology has active consent again.
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { demoPlan, demoScene } from '../src/demo.ts';
import { createPrivacySwitch } from '../src/privacySwitch.ts';
import { createHub, type Hub } from '../src/server.ts';

const scene = demoScene();
const plan = demoPlan(scene);
const TOKEN = 'consent-token';
const headers = { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' };
const freshDir = (): string => mkdtempSync(join(tmpdir(), 'hearth-f12-05-gate-'));

interface ConsentStatus { required: string[]; missing: string[]; gated?: boolean; records: Array<{ id: string }> }

const status = async (hub: Hub): Promise<ConsentStatus> =>
  (await fetch(`${hub.url}/api/consents`, { headers })).json() as Promise<ConsentStatus>;
const setMode = async (hub: Hub, mode: string): Promise<{ status: number; error?: string }> => {
  const response = await fetch(`${hub.url}/api/mode`, { method: 'POST', headers, body: JSON.stringify({ mode }) });
  return { status: response.status, ...(response.status === 200 ? {} : (await response.json()) as { error: string }) };
};
const grant = async (hub: Hub, techIds: string[], extra: Record<string, unknown> = {}): Promise<string> => {
  const response = await fetch(`${hub.url}/api/consents`, {
    method: 'POST', headers, body: JSON.stringify({ techIds, grantedBy: '被监护者', ...extra }),
  });
  const body = (await response.json()) as { consent?: { id: string }; message?: string };
  assert.ok(body.consent, `记录同意失败：${response.status} ${body.message ?? ''}`);
  return body.consent.id;
};
const revoke = (hub: Hub, id: string): Promise<Response> =>
  fetch(`${hub.url}/api/consents/${encodeURIComponent(id)}/revoke`, { method: 'POST', headers, body: '{}' });
const auditData = (hub: Hub, kind: string): Record<string, unknown>[] =>
  hub.journal.read('audit').filter((line) => line.kind === kind).map((line) => line.data);

test('F12-05 first start without consent pauses immediately; partial grant stays closed; full grant opens', async () => {
  const hub = await createHub({ scene, plan, dataDir: freshDir(), token: TOKEN, port: 0, clock: false, purgeEveryMs: 0 });
  try {
    const initial = await status(hub);
    assert.ok(initial.required.length > 0, '夹具：默认方案有需要同意的技术');
    assert.deepEqual(initial.missing, initial.required, '初始一条同意都没有');
    assert.equal(initial.gated, true, '从未齐备同意时 gated 为 true');
    assert.equal(hub.driver.mode, 'privacy', '首次启用前缺同意即进入隐私暂停');
    assert.equal(auditData(hub, 'privacy.paused').at(-1)?.via, 'consent');
    assert.equal(auditData(hub, 'consent.gate_closed').length, 1);

    // Mode changes and drills cannot bypass the consent gate at startup.
    const refused = await setMode(hub, 'night');
    assert.equal(refused.status, 409);
    assert.equal(refused.error, 'consent_required');
    assert.equal(hub.startDrill('fall-living-room', 1), false, '缺同意隐私暂停时 startDrill 被拒');
    const drillHttp = await fetch(`${hub.url}/api/drill`, { method: 'POST', headers, body: JSON.stringify({ drillId: 'fall-living-room' }) });
    assert.equal(drillHttp.status, 409);

    // Alert ingest is suppressed while privacy-paused.
    const ingest = await fetch(`${hub.url}/api/alerts/ingest`, {
      method: 'POST', headers,
      body: JSON.stringify({ events: [{ id: 'x:1', type: 'fall', severity: 'severe', phase: 'raised', t: 1, trackId: 1, pos: [1, 1], roomId: 'living', message: '观察', evidence: ['外部'], modalities: ['rf'] }] }),
    }).then((r) => r.json()) as { changed: number };
    assert.equal(ingest.changed, 0, '隐私暂停中外部告警 ingest 被拦截');
    assert.ok(auditData(hub, 'privacy.ingest_blocked').length >= 1);

    // Granting only part of the required technologies keeps the gate closed (level-triggered).
    const partialTech = initial.required.slice(0, 1);
    await grant(hub, partialTech);
    assert.equal(hub.driver.mode, 'privacy', '部分必需同意未补齐时仍保持暂停');
    assert.equal((await status(hub)).gated, true);

    // Completing the remaining required technologies opens the gate and resumes monitoring.
    const rest = initial.required.slice(1);
    await grant(hub, rest);
    assert.equal(hub.driver.mode, 'care', '补齐全部必需同意后自动恢复到暂停前模式');
    assert.equal((await status(hub)).gated, false);
    assert.equal(auditData(hub, 'consent.gate_opened').length, 1);

    // Once open, non-required consent changes do not close the gate.
    const unneeded = initial.required.includes('pir') ? 'thermal-ir' : 'pir';
    const extraId = await grant(hub, [unneeded]);
    assert.equal((await revoke(hub, extraId)).status, 200);
    assert.equal(hub.driver.mode, 'care', '非必需技术的同意变动不影响监测');
  } finally {
    await hub.close();
  }
});

test('F12-05 revoking required consent pauses at once, locks resume and restarts stay closed without duplicate latch audits', async () => {
  const dir = freshDir();
  const hub = await createHub({ scene, plan, dataDir: dir, token: TOKEN, port: 0, clock: false, purgeEveryMs: 0 });
  const { required } = await status(hub);
  const firstId = await grant(hub, required);
  assert.equal(hub.driver.mode, 'care');
  assert.equal((await setMode(hub, 'night')).status, 200);

  assert.equal((await revoke(hub, firstId)).status, 200);
  assert.equal(hub.driver.mode, 'privacy');
  const paused = auditData(hub, 'privacy.paused').at(-1);
  assert.equal(paused?.via, 'consent');
  assert.deepEqual(paused?.techIds, required);
  assert.equal((await setMode(hub, 'care')).status, 409);
  const closedBeforeRestart = auditData(hub, 'consent.gate_closed').length;

  await hub.close();

  // Restart while still missing consent: stays closed, restores from journal without a duplicate gate_closed audit.
  const reopened = await createHub({ scene, plan, dataDir: dir, token: TOKEN, port: 0, clock: false, purgeEveryMs: 0 });
  try {
    assert.equal(reopened.driver.mode, 'privacy');
    assert.equal((await status(reopened)).gated, true);
    assert.equal(auditData(reopened, 'consent.gate_closed').length, closedBeforeRestart, '从审计恢复闩锁不新增 gate_closed 记录');

    await grant(reopened, required);
    assert.equal(reopened.driver.mode, 'care', '重启后重授同意恢复到本次进程进入暂停前的模式（启动默认 care）');
  } finally {
    await reopened.close();
  }
});

test('F12-05 a held physical switch and owner-chosen privacy outrank consent changes', async () => {
  const sw = createPrivacySwitch();
  const dir = freshDir();
  const hub = await createHub({
    scene, plan, dataDir: dir, token: TOKEN, port: 0, clock: false, privacySwitch: sw, purgeEveryMs: 0,
  });
  try {
    const { required } = await status(hub);
    const id = await grant(hub, required);
    assert.equal((await setMode(hub, 'night')).status, 200);
    sw.engage();
    assert.equal(hub.driver.mode, 'privacy');
    assert.equal((await revoke(hub, id)).status, 200);
    await grant(hub, required);
    assert.equal(hub.driver.mode, 'privacy', '物理开关仍闩锁时，补齐同意不解除暂停');
    sw.release();
    assert.equal(hub.driver.mode, 'night', '开关解除且无其他闩锁后回到暂停前的 night 模式');

    // Owner explicitly choosing privacy stays latched even after consent changes.
    assert.equal((await setMode(hub, 'privacy')).status, 200);
    const another = await grant(hub, required);
    await revoke(hub, another);
    await grant(hub, required);
    assert.equal(hub.driver.mode, 'privacy', '所有者主动选择的 privacy 不因同意齐备自动恢复');
  } finally {
    await hub.close();
  }
});

test('F12-05 consent expiry is caught by the periodic gate check without a new write', async () => {
  let now = new Date('2027-01-02T00:00:00.000Z');
  const hub = await createHub({
    scene, plan, dataDir: freshDir(), token: TOKEN, port: 0, clock: false, purgeEveryMs: 0,
    now: () => now.toISOString(), consentCheckEveryMs: 20,
  });
  try {
    const { required } = await status(hub);
    const expiresAt = new Date(now.getTime() + 60_000).toISOString();
    await grant(hub, required, { expiresAt });
    assert.equal(hub.driver.mode, 'care');
    assert.equal((await status(hub)).gated, false);

    now = new Date(now.getTime() + 61_000);
    const deadline = Date.now() + 3000;
    const currentMode = (): string => hub.driver.mode;
    while (currentMode() !== 'privacy' && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 25));
    }
    assert.equal(hub.driver.mode, 'privacy', '同意后到期在周期检查中自动触发同意门控暂停');
    assert.equal((await status(hub)).gated, true);
  } finally {
    await hub.close();
  }
});

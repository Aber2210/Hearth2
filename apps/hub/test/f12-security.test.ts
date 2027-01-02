// F12-02/03/04/05/07: TLS/WSS transport, consent ledger, retention policy and audit verification on the hub.
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync } from 'node:fs';
import { get as httpsGet } from 'node:https';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { WebSocket } from 'ws';
import { demoPlan, demoScene } from '../src/demo.ts';
import { createHub, type Hub } from '../src/server.ts';

const scene = demoScene();
const plan = demoPlan(scene);
const DAY = 86_400_000;

const freshDir = (): string => mkdtempSync(join(tmpdir(), 'hearth-f12-'));

function httpsJson(url: string, headers: Record<string, string> = {}): Promise<{ status: number; body: Record<string, unknown> }> {
  return new Promise((resolve, reject) => {
    const req = httpsGet(url, { headers, rejectUnauthorized: false }, (res) => {
      let text = '';
      res.setEncoding('utf8');
      res.on('data', (chunk: string) => { text += chunk; });
      res.on('end', () => {
        try {
          resolve({ status: res.statusCode ?? 0, body: JSON.parse(text) as Record<string, unknown> });
        } catch (error) {
          reject(error);
        }
      });
    });
    req.on('error', reject);
  });
}

function wssWelcome(url: string, token: string): Promise<{ welcome: Record<string, unknown>; closeCode: Promise<number> }> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url, { rejectUnauthorized: false });
    const timer = setTimeout(() => { ws.terminate(); reject(new Error('WSS 握手超时')); }, 5000);
    ws.on('open', () => ws.send(JSON.stringify({ type: 'hello', clientId: 'wss-test', version: 1, token })));
    ws.on('message', (data) => {
      const message = JSON.parse(String(data)) as Record<string, unknown>;
      if (message.type === 'error') {
        clearTimeout(timer);
        reject(new Error(String(message.code)));
      }
      if (message.type === 'welcome') {
        clearTimeout(timer);
        const closeCode = new Promise<number>((done) => { ws.on('close', (code) => done(code)); });
        resolve({ welcome: message, closeCode });
        ws.close();
      }
    });
    ws.on('error', (error) => { clearTimeout(timer); reject(error); });
  });
}

const jsonHeaders = { 'content-type': 'application/json' };

test('F12-02 TLS/WSS serves HTTPS API and WSS stream with the pairing token', async () => {
  const cert = readFileSync(new URL('./fixtures/tls-cert.pem', import.meta.url));
  const key = readFileSync(new URL('./fixtures/tls-key.pem', import.meta.url));
  const hub = await createHub({ scene, plan, dataDir: freshDir(), token: 'tls-token', port: 0, clock: false, tls: { cert, key } });
  try {
    assert.match(hub.url, /^https:\/\//);
    assert.match(hub.wsUrl, /^wss:\/\//);
    const health = await httpsJson(`${hub.url}/api/health`, { authorization: 'Bearer tls-token' });
    assert.equal(health.status, 200);
    assert.equal(health.body.ok, true);
    const refused = await httpsJson(`${hub.url}/api/health`);
    assert.equal(refused.status, 401);
    await assert.rejects(() => wssWelcome(hub.wsUrl, 'wrong-token'), /unauthorized/);
    const { welcome, closeCode } = await wssWelcome(hub.wsUrl, 'tls-token');
    assert.equal(welcome.type, 'welcome');
    assert.equal(welcome.version, 1);
    assert.equal(typeof (await closeCode), 'number');
  } finally {
    await hub.close();
  }
});

test('F12-05 consent API gates covert/intrusive sensors, supports expiry/revocation and survives restart', async () => {
  const dataDir = freshDir();
  let now = '2026-12-17T00:00:00.000Z';
  const options = { scene, plan, dataDir, port: 0, clock: false, now: () => now };
  let hub: Hub = await createHub(options);
  try {
    const initial = await fetch(`${hub.url}/api/consents`).then((r) => r.json()) as { records: unknown[]; required: string[]; missing: string[] };
    assert.deepEqual(initial.required, ['microwave-doppler', 'rssi']);
    assert.deepEqual(initial.missing, ['microwave-doppler', 'rssi']);
    assert.deepEqual(initial.records, []);

    const bad = await fetch(`${hub.url}/api/consents`, { method: 'POST', headers: jsonHeaders, body: JSON.stringify({ techIds: ['no-such-tech'], grantedBy: '住户甲' }) });
    assert.equal(bad.status, 400);
    assert.equal((await fetch(`${hub.url}/api/consents`, { method: 'POST', headers: jsonHeaders, body: JSON.stringify({ grantedBy: '住户甲' }) })).status, 400);

    const rssi = await fetch(`${hub.url}/api/consents`, {
      method: 'POST', headers: jsonHeaders, body: JSON.stringify({ techIds: ['rssi'], grantedBy: '住户甲', note: '仅本地状态流' }),
    }).then((r) => r.json()) as { ok: boolean; consent: { id: string; techIds: string[]; grantedBy: string } };
    assert.equal(rssi.ok, true);
    assert.equal(rssi.consent.id, 'c-1');
    assert.equal(rssi.consent.grantedBy, '住户甲');
    assert.deepEqual((await fetch(`${hub.url}/api/consents`).then((r) => r.json()) as { missing: string[] }).missing, ['microwave-doppler']);

    const expiresAt = new Date(Date.parse(now) + DAY).toISOString();
    const microwave = await fetch(`${hub.url}/api/consents`, {
      method: 'POST', headers: jsonHeaders, body: JSON.stringify({ techIds: ['microwave-doppler'], grantedBy: '住户甲', expiresAt }),
    });
    assert.equal(microwave.status, 200);
    assert.deepEqual((await fetch(`${hub.url}/api/consents`).then((r) => r.json()) as { missing: string[] }).missing, []);

    now = new Date(Date.parse(now) + DAY + 1).toISOString();
    const expired = await fetch(`${hub.url}/api/consents`).then((r) => r.json()) as { missing: string[]; records: Array<{ id: string; expiresAt?: string }> };
    assert.deepEqual(expired.missing, ['microwave-doppler'], 'expired consent no longer covers the sensor');
    assert.equal(expired.records.find((record) => record.id === 'c-2')?.expiresAt, expiresAt);

    const revoked = await fetch(`${hub.url}/api/consents/c-1/revoke`, { method: 'POST', headers: jsonHeaders, body: JSON.stringify({ by: '住户乙' }) })
      .then((r) => r.json()) as { ok: boolean; consent: { revokedAt?: string; revokedBy?: string } };
    assert.equal(revoked.ok, true);
    assert.equal(revoked.consent.revokedBy, '住户乙');
    assert.equal(revoked.consent.revokedAt, now);
    assert.deepEqual((await fetch(`${hub.url}/api/consents`).then((r) => r.json()) as { missing: string[] }).missing, ['microwave-doppler', 'rssi']);
    assert.equal((await fetch(`${hub.url}/api/consents/c-404/revoke`, { method: 'POST', headers: jsonHeaders, body: '{}' })).status, 404);

    await hub.close();
    hub = await createHub(options);
    const restored = await fetch(`${hub.url}/api/consents`).then((r) => r.json()) as { records: Array<{ id: string; revokedBy?: string }> };
    assert.equal(restored.records.length, 2);
    assert.equal(restored.records.find((record) => record.id === 'c-1')?.revokedBy, '住户乙');
    const verified = await fetch(`${hub.url}/api/audit/verify`).then((r) => r.json()) as { ok: boolean; audit: boolean; alerts: boolean };
    assert.deepEqual({ ok: verified.ok, audit: verified.audit, alerts: verified.alerts }, { ok: true, audit: true, alerts: true });
  } finally {
    await hub.close();
  }
});

test('F12-07 retention API exposes defaults/cutoffs, validates updates, audits and restores policy', async () => {
  const dataDir = freshDir();
  const now = '2026-12-17T00:00:00.000Z';
  const options = { scene, plan, dataDir, port: 0, clock: false, now: () => now };
  let hub: Hub = await createHub(options);
  try {
    const defaults = await fetch(`${hub.url}/api/retention`).then((r) => r.json()) as {
      policy: { eventDays: number; auditDays: number; tempPhotoMinutes: number };
      cutoffs: { eventsBefore: string; auditBefore: string; photosBefore: string };
    };
    assert.deepEqual(defaults.policy, { eventDays: 90, auditDays: 365, tempPhotoMinutes: 0 });
    assert.equal(defaults.cutoffs.photosBefore, now);
    assert.ok(Date.parse(defaults.cutoffs.eventsBefore) < Date.parse(now));
    assert.ok(Date.parse(defaults.cutoffs.auditBefore) < Date.parse(defaults.cutoffs.eventsBefore));

    const updated = await fetch(`${hub.url}/api/retention`, {
      method: 'POST', headers: jsonHeaders, body: JSON.stringify({ eventDays: 30, auditDays: 180, tempPhotoMinutes: 15 }),
    });
    assert.equal(updated.status, 200);
    assert.deepEqual((await updated.json() as { policy: unknown }).policy, { eventDays: 30, auditDays: 180, tempPhotoMinutes: 15 });
    assert.equal((await fetch(`${hub.url}/api/retention`, { method: 'POST', headers: jsonHeaders, body: JSON.stringify({ eventDays: 0 }) })).status, 400);
    assert.equal((await fetch(`${hub.url}/api/retention`, { method: 'POST', headers: jsonHeaders, body: JSON.stringify({ auditDays: 'x' }) })).status, 400);

    await hub.close();
    hub = await createHub(options);
    const restored = await fetch(`${hub.url}/api/retention`).then((r) => r.json()) as { policy: unknown };
    assert.deepEqual(restored.policy, { eventDays: 30, auditDays: 180, tempPhotoMinutes: 15 });
    assert.equal(hub.journal.verify('audit'), true);
  } finally {
    await hub.close();
  }
});

// Shared CDP/browser-smoke helpers (split from browser-smoke.mjs in WU-052 to keep both files within 500 lines).
import { spawn } from 'node:child_process';
import { createHmac } from 'node:crypto';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { delay, httpCall } from './cdp.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');

/** RFC 6238 code for the smoke test's fixed TOTP account (same defaults as apps/hub/src/totp.ts). */
export function totpCode(secret, atMs) {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  const clean = secret.trim().toUpperCase().replace(/[\s=]/g, '');
  let bits = 0;
  let value = 0;
  const bytes = [];
  for (const char of clean) {
    value = (value << 5) | alphabet.indexOf(char);
    bits += 5;
    if (bits >= 8) {
      bytes.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  const message = Buffer.alloc(8);
  message.writeBigUInt64BE(BigInt(Math.floor(atMs / 1000 / 30)));
  const digest = createHmac('sha1', Buffer.from(bytes)).update(message).digest();
  const offset = digest[digest.length - 1] & 0x0f;
  const binary = ((digest[offset] & 0x7f) << 24) | ((digest[offset + 1] & 0xff) << 16)
    | ((digest[offset + 2] & 0xff) << 8) | (digest[offset + 3] & 0xff);
  return String(binary % 1_000_000).padStart(6, '0');
}

export function assert(condition, message) {
  if (!condition) throw new Error(message);
}

export function startNode(args, label) {
  const child = spawn(process.execPath, args, { cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  const state = { child, label, out: '', err: '' };
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (chunk) => {
    state.out += chunk;
  });
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', (chunk) => {
    state.err += chunk;
  });
  child.once('error', (error) => {
    state.err += error.message;
  });
  return state;
}

export async function waitFor(condition, label, timeoutMs = 20000) {
  const deadline = Date.now() + timeoutMs;
  let lastError;
  while (Date.now() < deadline) {
    try {
      const value = await condition();
      if (value) return value;
    } catch (error) {
      lastError = error;
    }
    // 300 ms poll cadence bounds any continuous 60 s waitFor loop to <=200 HTTP calls, keeping clear of the 300/60 s per-account API limit.
    await delay(300);
  }
  throw new Error(`等待超时：${label}${lastError ? `（${lastError.message}）` : ''}`);
}

export async function waitForText(page, text, timeoutMs = 15000) {
  return waitFor(
    () => page.evaluate(`document.body ? document.body.innerText.includes(${JSON.stringify(text)}) : false`),
    `页面文本「${text}」`,
    timeoutMs,
  );
}

export const clickButton = (page, text) => page.evaluate(`(() => {
  const button = Array.from(document.querySelectorAll('button')).find((node) => (node.textContent || '').trim() === ${JSON.stringify(text)});
  if (!button) return false;
  button.click();
  return true;
})()`);

export const clickEnabledButton = async (page, text) => {
  await waitFor(() => page.evaluate(`(() => {
    const button = Array.from(document.querySelectorAll('button')).find((node) => (node.textContent || '').trim() === ${JSON.stringify(text)});
    return Boolean(button && !button.disabled);
  })()`), `按钮「${text}」可用`);
  return clickButton(page, text);
};

export const openAccountDetails = (page, id) => page.evaluate(`(() => {
  const summary = Array.from(document.querySelectorAll('summary')).find((node) => (node.textContent || '').trim() === ${JSON.stringify(`管理 ${id}`)});
  const details = summary ? summary.closest('details') : null; if (details) details.open = true;
})()`);

export const clickCheckboxByLabel = (page, text) => page.evaluate(`(() => {
  const label = Array.from(document.querySelectorAll('label')).find((node) => (node.textContent || '').includes(${JSON.stringify(text)}));
  const input = label ? label.querySelector('input[type="checkbox"]') : null;
  if (!input) return false;
  input.click();
  return true;
})()`);

export const setField = (page, label, value) => page.evaluate(`(() => {
  const element = Array.from(document.querySelectorAll('input, textarea'))
    .find((node) => node.getAttribute('aria-label') === ${JSON.stringify(label)});
  if (!element) return false;
  const proto = element.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(proto, 'value').set;
  setter.call(element, ${JSON.stringify(value)});
  element.dispatchEvent(new Event('input', { bubbles: true }));
  element.dispatchEvent(new Event('change', { bubbles: true }));
  return true;
})()`);

export async function selectFirstReplayRun(page) {
  await waitFor(() => page.evaluate(`(() => {
    const select = document.querySelector('select[aria-label="选择回放的演练"]');
    return Boolean(select && Array.from(select.options).some((option) => option.value.startsWith('run-')));
  })()`), '回放演练列表出现 run');
  return page.evaluate(`(() => {
    const select = document.querySelector('select[aria-label="选择回放的演练"]');
    const option = Array.from(select.options).find((candidate) => candidate.value.startsWith('run-'));
    const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set;
    setter.call(select, option.value);
    select.dispatchEvent(new Event('change', { bubbles: true }));
    return option.value;
  })()`);
}

export async function seekReplayTo(page, seconds) {
  await waitFor(() => page.evaluate(`document.querySelector('input[aria-label="回放时间"]') !== null`), '回放滑块出现');
  await page.evaluate(`(() => {
    const slider = document.querySelector('input[aria-label="回放时间"]');
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
    setter.call(slider, ${JSON.stringify(String(seconds))});
    slider.dispatchEvent(new Event('input', { bubbles: true }));
    slider.dispatchEvent(new Event('change', { bubbles: true }));
  })()`);
  await waitFor(() => page.evaluate(`Array.from(document.querySelectorAll('button')).some((node) => (node.textContent || '').trim() === '回到实时')`), '回放“回到实时”按钮');
}

export async function bearerApi(hubPort, path, token, method = 'GET', body) {
  return httpCall(`http://127.0.0.1:${hubPort}${path}`, {
    method,
    headers: { authorization: `Bearer ${token}` },
    ...(body === undefined ? {} : { json: body }),
  });
}

export async function waitForHub(hubPort, hub) {
  const key = await waitFor(() => {
    const match = /网关公钥[^\n]*?([A-Za-z0-9_-]{43})/.exec(hub.out);
    return match ? match[1] : undefined;
  }, '网关打印公钥', 120000);
  await waitFor(async () => {
    const health = await bearerApi(hubPort, '/api/health', 'owner-token');
    return health.status === 200;
  }, '网关 /api/health 就绪', 120000);
  return key;
}

/**
 * HTTP readiness says nothing about the relay tunnel. Until it is paired the relay drops a viewer's hello without
 * a trace, so a page that dials a freshly started hub right away may wait for an answer that never comes. Wait
 * for this hub's own `relay.tunnel_connected` record on its channel before navigating to it.
 */
export async function waitForRelayHub(hubPort, hub, channel) {
  const key = await waitForHub(hubPort, hub);
  await waitFor(async () => {
    const logs = await bearerApi(hubPort, '/api/ops/logs?kind=audit&limit=50', 'owner-token');
    const lines = logs.status === 200 && Array.isArray(logs.json?.lines) ? logs.json.lines : [];
    return lines.some((line) => line.kind === 'relay.tunnel_connected' && line.data?.channel === channel);
  }, '网关接入中继', 60000);
  return key;
}

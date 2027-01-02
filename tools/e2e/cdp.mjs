// Minimal headless-browser driver over the Chrome DevTools Protocol for the E2E smoke test (no dependencies).
// Finds Chrome/Edge/Chromium (or HEARTH_BROWSER), launches it headless, opens one page target and sends CDP commands.
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { request as httpRequest } from 'node:http';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export async function freePort() {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      const port = typeof address === 'object' && address !== null ? address.port : 0;
      server.close(() => resolve(port));
    });
  });
}

/** Plain HTTP request returning status, text and parsed JSON when possible. */
export function httpCall(url, options = {}) {
  return new Promise((resolve, reject) => {
    const method = options.method ?? 'GET';
    const headers = { ...(options.headers ?? {}) };
    let payload;
    if (options.json !== undefined) {
      payload = Buffer.from(JSON.stringify(options.json));
      headers['content-type'] = 'application/json';
      headers['content-length'] = String(payload.length);
    }
    const req = httpRequest(url, { method, headers }, (res) => {
      let text = '';
      res.setEncoding('utf8');
      res.on('data', (chunk) => {
        text += chunk;
      });
      res.on('end', () => {
        let json;
        try {
          json = text === '' ? undefined : JSON.parse(text);
        } catch {
          json = undefined;
        }
        resolve({ status: res.statusCode ?? 0, text, json });
      });
    });
    req.on('error', reject);
    req.end(payload);
  });
}

export function findBrowser() {
  const fromEnv = process.env.HEARTH_BROWSER;
  if (fromEnv !== undefined && fromEnv.trim() !== '') return fromEnv.trim();
  const candidates = [
    'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
    'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
    'C:/Program Files/Google/Chrome/Application/chrome.exe',
    'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
    '/usr/bin/google-chrome',
    '/usr/bin/google-chrome-stable',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
  ];
  return candidates.find((path) => existsSync(path));
}

/** Kill a child and its descendants (Edge/Chrome spawn helpers), ignoring already-exited processes. */
export function killTree(child) {
  if (!child || child.exitCode !== null) return;
  if (process.platform === 'win32') {
    spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
  } else {
    child.kill('SIGKILL');
  }
}

class CdpSession {
  constructor(ws) {
    this.ws = ws;
    this.nextId = 0;
    this.pending = new Map();
    ws.addEventListener('message', (event) => {
      const message = JSON.parse(String(event.data));
      if (typeof message.id !== 'number') return;
      const waiter = this.pending.get(message.id);
      if (!waiter) return;
      this.pending.delete(message.id);
      if (message.error) waiter.reject(new Error(`${waiter.method}: ${message.error.message ?? 'CDP error'}`));
      else waiter.resolve(message.result);
    });
    ws.addEventListener('close', () => {
      for (const waiter of this.pending.values()) waiter.reject(new Error(`${waiter.method}: 连接已关闭`));
      this.pending.clear();
    });
  }

  send(method, params = {}) {
    const id = ++this.nextId;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject, method });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  /** Evaluate JavaScript in the page and return its value; page exceptions fail the call. */
  async evaluate(expression) {
    const result = await this.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    if (result.exceptionDetails) {
      const detail = result.exceptionDetails.exception?.description ?? result.exceptionDetails.text ?? '页面脚本异常';
      throw new Error(`页面脚本异常：${detail}`);
    }
    return result.result?.value;
  }

  close() {
    try {
      this.ws.close();
    } catch {
      // Already closed.
    }
  }
}

async function openPageTarget(port) {
  const deadline = Date.now() + 10000;
  while (Date.now() < deadline) {
    const listed = await httpCall(`http://127.0.0.1:${port}/json/list`).catch(() => undefined);
    const pages = Array.isArray(listed?.json)
      ? listed.json.filter((target) => target.type === 'page' && typeof target.webSocketDebuggerUrl === 'string')
      : [];
    if (pages.length > 0) return pages[0].webSocketDebuggerUrl;
    await delay(100);
  }
  throw new Error('浏览器没有可用的页面目标');
}

export async function launchBrowser(profileDir) {
  const executable = findBrowser();
  if (executable === undefined) {
    throw new Error('未找到 Chrome/Edge/Chromium：请设置 HEARTH_BROWSER 指向浏览器可执行文件');
  }
  const port = await freePort();
  const profile = profileDir ?? join(tmpdir(), `hearth-browser-${process.pid}-${Date.now()}`);
  const args = [
    '--headless=new', '--no-first-run', '--no-default-browser-check', '--disable-extensions', '--mute-audio',
    '--disable-background-networking', '--disable-sync', '--metrics-recording-only',
    '--no-sandbox', '--disable-dev-shm-usage',
    '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-certificate-errors', '--remote-allow-origins=*',
    `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`, 'about:blank',
  ];
  const child = spawn(executable, args, { stdio: 'ignore', windowsHide: true });
  let spawnError;
  child.once('error', (error) => {
    spawnError = error;
  });
  const deadline = Date.now() + 90000;
  let wsUrl;
  while (Date.now() < deadline) {
    if (spawnError) throw new Error(`无法启动浏览器 ${executable}：${spawnError.message}`);
    if (child.exitCode !== null) throw new Error(`浏览器提前退出（code ${child.exitCode}）：${executable}`);
    try {
      const version = await httpCall(`http://127.0.0.1:${port}/json/version`);
      if (version.status === 200 && version.json?.webSocketDebuggerUrl) {
        wsUrl = await openPageTarget(port);
        break;
      }
    } catch {
      // Not listening yet.
    }
    await delay(150);
  }
  if (wsUrl === undefined) {
    killTree(child);
    throw new Error(`浏览器在 20 秒内没有开放 CDP 端口（${executable}）`);
  }
  const ws = new WebSocket(wsUrl);
  await new Promise((resolve, reject) => {
    ws.addEventListener('open', resolve, { once: true });
    ws.addEventListener('error', () => reject(new Error('无法连接浏览器 CDP WebSocket')), { once: true });
  });
  const page = new CdpSession(ws);
  await page.send('Page.enable');
  await page.send('Runtime.enable');
  await page.send('Page.addScriptToEvaluateOnNewDocument', {
    source: `(() => {
      window.__hearthErrors = [];
      const push = (text) => { window.__hearthErrors.push(String(text)); };
      const original = console.error;
      console.error = (...args) => {
        push(args.map((arg) => {
          if (typeof arg === 'string') return arg;
          if (arg instanceof Error) return arg.message;
          try { return JSON.stringify(arg); } catch { return String(arg); }
        }).join(' '));
        original.apply(console, args);
      };
      window.addEventListener('error', (event) => push('error: ' + (event.message || event.error)));
      window.addEventListener('unhandledrejection', (event) => {
        const reason = event.reason;
        push('rejection: ' + (reason && reason.message ? reason.message : reason));
      });
    })();`,
  });
  return {
    page,
    async close() {
      page.close();
      killTree(child);
      await delay(150);
    },
  };
}

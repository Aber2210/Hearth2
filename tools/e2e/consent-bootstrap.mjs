// E2E startup consent bootstrap (D7 / ADR-035, WU-285): non-consent test scenarios that start their own hub need
// monitoring running (privacy mode blocks drills, mode changes, smart-home rules and alert ingestion). Instead of a
// production bypass switch, this helper calls the real owner API: GET /api/consents, POST /api/consents for missing
// required technologies, then verifies missing is empty and the gate is open. Idempotent on restarted dataDirs.
import http from 'node:http';
import https from 'node:https';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function requestJson(baseUrl, method, path, token, body) {
  return new Promise((resolve, reject) => {
    const url = new URL(`${baseUrl}${path}`);
    const client = url.protocol === 'https:' ? https : http;
    const payload = body === undefined ? undefined : Buffer.from(JSON.stringify(body));
    const headers = { authorization: `Bearer ${token}` };
    if (payload !== undefined) {
      headers['content-type'] = 'application/json';
      headers['content-length'] = String(payload.length);
    }
    const req = client.request(url, {
      method,
      headers,
      ...(url.protocol === 'https:' ? { rejectUnauthorized: false } : {}),
      timeout: 10_000,
    }, (res) => {
      let text = '';
      res.setEncoding('utf8');
      res.on('data', (chunk) => { text += chunk; });
      res.on('end', () => {
        let json;
        try {
          json = text === '' ? undefined : JSON.parse(text);
        } catch {
          json = undefined;
        }
        resolve({ status: res.statusCode ?? 0, json });
      });
    });
    req.on('timeout', () => req.destroy(new Error('request timeout')));
    req.on('error', reject);
    req.end(payload);
  });
}

async function retryUntil(fn, label, timeoutMs = 60_000) {
  const deadline = Date.now() + timeoutMs;
  let lastError;
  while (Date.now() < deadline) {
    try {
      const value = await fn();
      if (value !== undefined && value !== null && value !== false) return value;
    } catch (error) {
      lastError = error;
    }
    await sleep(120);
  }
  throw new Error(`E2E 同意预登记超时：${label}${lastError ? `（${lastError.message}）` : ''}`);
}

/**
 * Grant any missing required consents via POST /api/consents so the level-triggered consent gate opens.
 * `target`: hub port (number, http://127.0.0.1) or base URL string (http/https).
 * `options.restartDrill`: when given, restart that drill if it is not currently running (startup privacy pause
 * prevents `--drill <id>` auto-start at process launch; granting consent alone does not restart a stopped drill).
 */
export async function ensureE2eConsents(target, token, options = {}) {
  const baseUrl = typeof target === 'number' ? `http://127.0.0.1:${target}` : target.replace(/\/+$/, '');
  const readStatus = await retryUntil(async () => {
    const r = await requestJson(baseUrl, 'GET', '/api/consents', token);
    return r.status === 200 && r.json !== undefined ? r.json : undefined;
  }, `${baseUrl} GET /api/consents 就绪`);

  let granted = 0;
  if (Array.isArray(readStatus.missing) && readStatus.missing.length > 0) {
    const techIds = readStatus.missing.filter((t) => typeof t === 'string');
    await retryUntil(async () => {
      const r = await requestJson(baseUrl, 'POST', '/api/consents', token, {
        techIds,
        grantedBy: 'E2E 启动引导（真实知情同意登记）',
        note: 'e2e 非同意测试场景在执行前通过正式 API 预登记必需同意',
      });
      if (r.status === 200) {
        granted = techIds.length;
        return true;
      }
      return undefined;
    }, `${baseUrl} POST /api/consents`);
  }

  const after = await retryUntil(async () => {
    const r = await requestJson(baseUrl, 'GET', '/api/consents', token);
    if (r.status !== 200 || r.json === undefined) return undefined;
    return Array.isArray(r.json.missing) && r.json.missing.length === 0 && r.json.gated !== true ? r.json : undefined;
  }, `${baseUrl} 同意后门控打开`);
  if (!after || (Array.isArray(after.missing) && after.missing.length > 0)) {
    throw new Error(`E2E 同意预登记后仍缺必需同意：${JSON.stringify(after)}`);
  }

  let restartedDrill = false;
  if (typeof options.restartDrill === 'string' && options.restartDrill !== '' && options.restartDrill !== 'none') {
    const health = await requestJson(baseUrl, 'GET', '/api/health', token);
    if (health.status === 200 && health.json?.drill?.id !== options.restartDrill) {
      const started = await requestJson(baseUrl, 'POST', '/api/drill', token, { drillId: options.restartDrill });
      if (started.status !== 200) {
        throw new Error(`E2E 预登记后重启演练 ${options.restartDrill} 失败：${started.status} ${JSON.stringify(started.json)}`);
      }
      restartedDrill = true;
    }
  }
  return { granted, restartedDrill };
}

// Human-readable HTML view of the OpenAPI catalog (F15-03 / WU-196): dependency-free server-rendered page
// served at GET /api/docs to every authenticated role; no client scripts and no audit on read.

import {
  API_ROUTE_DOCS, OPENAPI_API_VERSION, OPENAPI_TITLE, OPENAPI_VERSION, operationIdOf,
  type ApiRouteAuth, type ApiRouteDoc,
} from './openApi.ts';

const AUTH_TEXT: Record<ApiRouteAuth, string> = {
  public: '公开（仅登录）',
  authenticated: '任意已认证角色',
  owner: '仅 owner',
  'owner-or-caregiver': 'owner 或 caregiver',
};

const escapeHtml = (text: string): string =>
  text.replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch] ?? ch));

const renderRoute = (route: ApiRouteDoc): string => {
  const action = route.action === undefined ? '—' : `<code>${escapeHtml(route.action)}</code>`;
  const query = route.query === undefined || route.query.length === 0
    ? ''
    : `<div><b>查询参数：</b>${route.query.map((param) =>
      `<code>${escapeHtml(param.name)}</code>${param.required === true ? '（必填）' : ''}`).join('、')}</div>`;
  const request = route.request === undefined ? '' : `<div><b>请求：</b>${escapeHtml(route.request)}</div>`;
  const notes = route.notes === undefined ? '' : `<div class="muted">${escapeHtml(route.notes)}</div>`;
  return `<tr id="${escapeHtml(operationIdOf(route))}">`
    + `<td><span class="method ${route.method.toLowerCase()}">${route.method}</span></td>`
    + `<td><code>${escapeHtml(route.path)}</code></td>`
    + `<td>${escapeHtml(AUTH_TEXT[route.auth])}</td>`
    + `<td>${action}</td>`
    + `<td><b>${escapeHtml(route.summary)}</b><div>${escapeHtml(route.response)}</div>${query}${request}${notes}</td>`
    + '</tr>';
};

/** Render the whole route catalog as one self-contained HTML page (no scripts, all text escaped). */
export function renderOpenApiHtml(): string {
  const groups = new Map<string, ApiRouteDoc[]>();
  for (const route of API_ROUTE_DOCS) {
    const list = groups.get(route.tag);
    if (list === undefined) groups.set(route.tag, [route]);
    else list.push(route);
  }
  const sections = [...groups.entries()].map(([tag, routes], index) =>
    `<section id="tag-${index + 1}"><h2>${escapeHtml(tag)} <span class="muted">（${routes.length}）</span></h2>`
    + '<table><thead><tr><th>方法</th><th>路径</th><th>权限</th><th>动作</th><th>说明</th></tr></thead>'
    + `<tbody>${routes.map(renderRoute).join('')}</tbody></table></section>`).join('\n');
  const nav = [...groups.keys()].map((tag, index) =>
    `<a href="#tag-${index + 1}">${escapeHtml(tag)}</a>`).join(' · ');
  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(OPENAPI_TITLE)} · HTML 文档</title>
<style>
:root{color-scheme:dark}
body{margin:0;background:#0f141b;color:#e6edf3;font-family:system-ui,-apple-system,"PingFang SC","Microsoft YaHei",sans-serif;line-height:1.5}
header{padding:24px 28px;border-bottom:1px solid #263241;background:#131b24}
h1{margin:0 0 8px;font-size:22px}
h2{font-size:17px;margin:26px 0 10px}
main{padding:0 28px 40px}
a{color:#7cc4fa}
.muted{color:#9fb0c0;font-size:13px}
nav{margin-top:10px;font-size:14px}
table{width:100%;border-collapse:collapse;margin-top:10px;font-size:13px}
th,td{padding:8px 10px;border:1px solid #263241;vertical-align:top;text-align:left}
th{background:#18222e;color:#c9d6e2}
code{background:#18222e;padding:1px 5px;border-radius:4px;font-size:12px}
.method{display:inline-block;min-width:44px;text-align:center;border-radius:4px;padding:2px 6px;font-weight:700;font-size:12px}
.method.get{background:#1f6f50;color:#eafff5}
.method.post{background:#7a531b;color:#fff7e8}
tr:target{background:#1b2b3a}
</style>
</head>
<body>
<header>
<h1>${escapeHtml(OPENAPI_TITLE)} · HTML 文档</h1>
<p>OpenAPI ${escapeHtml(OPENAPI_VERSION)} · API ${escapeHtml(OPENAPI_API_VERSION)} · 共 ${API_ROUTE_DOCS.length} 条路由 ·
机器可读文档：<code>GET /api/openapi.json</code>（任意已认证角色）</p>
<p class="muted">只读页面，不写审计；除 <code>POST /api/session</code> 外均需 <code>Authorization: Bearer &lt;token&gt;</code>；POST 写操作经 RBAC 与每账号写限流。</p>
<nav>${nav}</nav>
</header>
<main>
${sections}
</main>
</body>
</html>
`;
}

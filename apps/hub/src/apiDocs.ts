// Open API JSON route (F15-03 / WU-153): serves the generated OpenAPI 3.1.0 document to any authenticated
// role. Reads write no audit entry; the document is derived from the static route catalog in openApi.ts.

import type { ServerResponse } from 'node:http';
import { buildOpenApiDocument } from './openApi.ts';
import { renderOpenApiHtml } from './apiDocsHtml.ts';

export function handleOpenApiRoute(res: ServerResponse, ctx: { route: string }): boolean {
  if (ctx.route === 'GET /api/openapi.json') {
    const text = JSON.stringify(buildOpenApiDocument());
    res.writeHead(200, {
      'content-type': 'application/json; charset=utf-8',
      'content-length': Buffer.byteLength(text),
      'cache-control': 'no-store',
    });
    res.end(text);
    return true;
  }
  if (ctx.route === 'GET /api/docs') {
    const html = renderOpenApiHtml();
    res.writeHead(200, {
      'content-type': 'text/html; charset=utf-8',
      'content-length': Buffer.byteLength(html),
      'cache-control': 'no-store',
    });
    res.end(html);
    return true;
  }
  return false;
}

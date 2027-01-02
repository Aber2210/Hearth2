// The built web app, served by the hub so that one process is the whole product (F9-06): no cloud, no second
// server. With no build present the hub only offers its API and stream, as during development.

import { createReadStream, existsSync, statSync } from 'node:fs';
import type { ServerResponse } from 'node:http';
import { extname, join, resolve, sep } from 'node:path';

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.wasm': 'application/wasm',
  '.webmanifest': 'application/manifest+json',
};

export interface Static {
  readonly available: boolean;
  /** Answer `pathname` from the build; falls back to the app shell for paths the client routes itself. */
  serve(pathname: string, res: ServerResponse): void;
}

export function createStatic(root: string): Static {
  const base = resolve(root);
  const shell = join(base, 'index.html');
  const send = (file: string, pathname: string, res: ServerResponse): void => {
    const hashed = pathname.startsWith('/assets/');
    res.writeHead(200, {
      'content-type': TYPES[extname(file)] ?? 'application/octet-stream',
      'cache-control': hashed ? 'public, max-age=31536000, immutable' : 'no-cache',
      'content-length': statSync(file).size,
    });
    createReadStream(file).pipe(res);
  };
  /** Inside the build, and a file. Anything naming a path outside it is not served. */
  const inside = (pathname: string): string | undefined => {
    let relative: string;
    try {
      relative = decodeURIComponent(pathname === '/' ? '/index.html' : pathname);
    } catch {
      return undefined;
    }
    const file = resolve(join(base, `.${relative}`));
    if (file !== base && !file.startsWith(base + sep)) return undefined;
    return existsSync(file) && statSync(file).isFile() ? file : undefined;
  };
  return {
    get available() {
      return existsSync(shell);
    },
    serve(pathname, res) {
      const file = inside(pathname);
      if (file) {
        send(file, pathname, res);
        return;
      }
      // A page the app routes itself, or a file that is simply not there: the shell decides.
      if (existsSync(shell)) send(shell, pathname, res);
      else {
        res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
        res.end('没有找到网页构建。开发时请打开 Vite 的地址（默认 5173），或先运行 npm run build。');
      }
    },
  };
}

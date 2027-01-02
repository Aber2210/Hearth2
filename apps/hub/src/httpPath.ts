// Request-target parsing shared by the gateway and the relay. Node hands absolute-form targets such as
// `http://[::1/ws` to the request and upgrade listeners unchanged, and `new URL` throws on them; a throw in a
// synchronous listener is an unauthenticated remote crash, so every parse goes through here.
import type { IncomingMessage, ServerResponse } from 'node:http';

/** Parsed request target, or undefined when the request line is malformed. */
export function requestUrl(req: IncomingMessage): URL | undefined {
  try {
    return new URL(req.url ?? '/', 'http://local');
  } catch {
    return undefined;
  }
}

/** Path of the request target, or undefined when the request line is malformed. */
export function requestPath(req: IncomingMessage): string | undefined {
  return requestUrl(req)?.pathname;
}

/** Answer a malformed request line; the caller stops handling the request afterwards. */
export function refuseBadTarget(res: ServerResponse): void {
  res.writeHead(400, { 'content-type': 'text/plain; charset=utf-8', 'connection': 'close' });
  res.end('请求行不合法');
}

// Request-body reading shared by the JSON API routes: one size cap, one pair of caller-facing errors.
import type { IncomingMessage } from 'node:http';

export const MAX_BODY_BYTES = 16 * 1024;

/** A body the client can fix (too large, not JSON, unreadable); its message is safe to show. */
export class BodyError extends Error {}

/** True for a refusal the client can act on: a body problem, or a bare Error raised by request validation in the
 * stores. Built-in error subclasses and coded system errors are the gateway's own fault and are never echoed. */
export function isClientFault(error: unknown): boolean {
  return error instanceof BodyError
    || (error instanceof Error && error.constructor === Error && (error as { code?: unknown }).code === undefined);
}

/** Read and parse a JSON object body; rejects with BodyError, never with a parser or stream error. */
export function readBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        reject(new BodyError('请求体过大'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (chunks.length === 0) {
        resolve({});
        return;
      }
      try {
        const value = JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown;
        resolve(typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : {});
      } catch {
        reject(new BodyError('请求体不是合法的 JSON'));
      }
    });
    req.on('error', () => reject(new BodyError('请求体读取失败')));
  });
}

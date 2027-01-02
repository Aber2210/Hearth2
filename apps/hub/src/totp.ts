// RFC 4226 HOTP / RFC 6238 TOTP in pure Node crypto (F12-03 / NFR-S3), no external dependencies.
import { createHmac, timingSafeEqual } from 'node:crypto';

const BASE32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

export function base32Encode(input: Buffer): string {
  let bits = 0;
  let value = 0;
  let out = '';
  for (const byte of input) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += BASE32[(value >>> (bits - 5)) & 31] ?? '';
      bits -= 5;
    }
  }
  if (bits > 0) out += BASE32[(value << (5 - bits)) & 31] ?? '';
  return out;
}

export function base32Decode(text: string): Buffer {
  const clean = text.trim().toUpperCase().replace(/[\s=]/g, '');
  if (clean.length === 0) throw new Error('TOTP 密钥不能为空');
  let bits = 0;
  let value = 0;
  const out: number[] = [];
  for (const char of clean) {
    const index = BASE32.indexOf(char);
    if (index < 0) throw new Error('TOTP 密钥不是合法的 base32');
    value = (value << 5) | index;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return Buffer.from(out);
}

export function hotp(secret: Buffer, counter: number, digits = 6): string {
  if (!Number.isInteger(counter) || counter < 0) throw new Error('HOTP counter 必须是非负整数');
  if (!Number.isInteger(digits) || digits < 6 || digits > 10) throw new Error('HOTP digits 必须是 6–10 的整数');
  const message = Buffer.alloc(8);
  message.writeBigUInt64BE(BigInt(counter));
  const digest = createHmac('sha1', secret).update(message).digest();
  const offset = (digest[digest.length - 1] ?? 0) & 0x0f;
  const binary =
    (((digest[offset] ?? 0) & 0x7f) << 24) |
    (((digest[offset + 1] ?? 0) & 0xff) << 16) |
    (((digest[offset + 2] ?? 0) & 0xff) << 8) |
    ((digest[offset + 3] ?? 0) & 0xff);
  return String(binary % 10 ** digits).padStart(digits, '0');
}

export interface TotpOptions {
  periodS?: number;
  digits?: number;
  /** Accepted clock drift in whole steps (default 1 = previous/current/next step). */
  windowSteps?: number;
}

export function totp(secretBase32: string, atMs: number, options: Pick<TotpOptions, 'periodS' | 'digits'> = {}): string {
  const periodS = options.periodS ?? 30;
  const digits = options.digits ?? 6;
  if (!(periodS > 0)) throw new Error('TOTP periodS 必须大于 0');
  if (!Number.isFinite(atMs) || atMs < 0) throw new Error('TOTP 时间必须是非负毫秒数');
  const counter = Math.floor(atMs / 1000 / periodS);
  return hotp(base32Decode(secretBase32), counter, digits);
}

/** Constant-time-ish check across the accepted window without short-circuiting the window loop; returns the
 * matched counter step, or undefined when no step matches. Callers use the step to reject replay. */
export function verifyTotpStep(secretBase32: string, code: string, atMs: number, options: TotpOptions = {}): number | undefined {
  const digits = options.digits ?? 6;
  const windowSteps = options.windowSteps ?? 1;
  const periodS = options.periodS ?? 30;
  const trimmed = code.trim();
  if (!new RegExp(`^\\d{${digits}}$`).test(trimmed)) return undefined;
  let secret: Buffer;
  try {
    secret = base32Decode(secretBase32);
  } catch {
    return undefined;
  }
  const counter = Math.floor(atMs / 1000 / periodS);
  const given = Buffer.from(trimmed, 'utf8');
  let matched: number | undefined;
  for (let offset = -windowSteps; offset <= windowSteps; offset++) {
    const step = counter + offset;
    if (step < 0) continue;
    const expected = Buffer.from(hotp(secret, step, digits), 'utf8');
    if (expected.length === given.length && timingSafeEqual(expected, given)) matched = step;
  }
  return matched;
}

/** Whether the code matches any accepted step (one-step drift by default). */
export function verifyTotp(secretBase32: string, code: string, atMs: number, options: TotpOptions = {}): boolean {
  return verifyTotpStep(secretBase32, code, atMs, options) !== undefined;
}

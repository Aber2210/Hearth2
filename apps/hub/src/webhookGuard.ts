// SSRF guard for configurable webhook targets (F7-02 / NFR-S): rejects loopback, private, link-local, reserved,
// multicast, IPv6 local and credential-bearing URLs unless private targets are explicitly allowed (local dev only).
// DNS is resolved and re-checked again right before delivery; redirects are disabled on the fetch call.
import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';

export type AddressLookup = (hostname: string) => Promise<readonly string[]>;

/** Default DNS lookup used at delivery time; returns every resolved address. */
export const defaultLookup: AddressLookup = async (hostname) => {
  const results = await lookup(hostname, { all: true, verbatim: true });
  return results.map((entry) => entry.address);
};

const stripBrackets = (address: string): string =>
  address.startsWith('[') && address.endsWith(']') ? address.slice(1, -1) : address;

const parseIpv4 = (address: string): number[] | undefined => {
  const parts = address.split('.');
  if (parts.length !== 4) return undefined;
  const octets = parts.map((part) => (/^\d{1,3}$/.test(part) ? Number(part) : Number.NaN));
  return octets.every((octet) => Number.isInteger(octet) && octet >= 0 && octet <= 255) ? octets : undefined;
};

const mappedIpv4 = (lower: string): string | undefined => {
  const prefix = '::ffff:';
  if (!lower.startsWith(prefix)) return undefined;
  const rest = lower.slice(prefix.length);
  if (isIP(rest) === 4) return rest;
  const hex = /^([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(rest);
  if (hex === null) return undefined;
  const high = Number.parseInt(hex[1] ?? '0', 16);
  const low = Number.parseInt(hex[2] ?? '0', 16);
  if (!Number.isFinite(high) || !Number.isFinite(low)) return undefined;
  return `${high >> 8}.${high & 0xff}.${low >> 8}.${low & 0xff}`;
};

/** True for IPv4/IPv6 addresses a user-configured webhook must not reach by default. */
export function isBlockedAddress(address: string): boolean {
  const bare = stripBrackets(address.trim());
  const zoneFree = bare.split('%')[0] ?? bare;
  const kind = isIP(zoneFree);
  if (kind === 4) {
    const octets = parseIpv4(zoneFree);
    if (octets === undefined) return true;
    const [a = 0, b = 0, c = 0] = octets;
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 192 && b === 0 && c === 0) return true;
    if (a === 198 && (b === 18 || b === 19)) return true;
    if (a >= 224) return true;
    return false;
  }
  if (kind === 6) {
    const lower = zoneFree.toLowerCase();
    const mapped = mappedIpv4(lower);
    if (mapped !== undefined) return isBlockedAddress(mapped);
    // `::x` covers the unspecified and loopback addresses, the hex form of ::ffff: and the deprecated
    // IPv4-compatible form (::127.0.0.1); none of them names a public host (WU-282, audit R1-AS-08).
    if (lower.startsWith('::')) return true;
    const [firstText = '', secondText = ''] = lower.split(':');
    const first = Number.parseInt(firstText, 16);
    const second = Number.parseInt(secondText, 16);
    if (!Number.isFinite(first) || !Number.isFinite(second)) return true;
    // 64:ff9b::/96 and 64:ff9b:1::/48 embed an IPv4 address (NAT64); 2002::/16 embeds one (6to4);
    // 2001::/32 hides an obfuscated one (Teredo). Blocked whole rather than decoded: no public webhook host
    // is reached through them, and decoding each format is one more place to get wrong.
    if (first === 0x64 && second === 0xff9b) return true;
    if (first === 0x2002) return true;
    if (first === 0x2001 && second === 0) return true;
    if (first >= 0xfec0 && first <= 0xfeff) return true;
    if (first >= 0xfc00 && first <= 0xfdff) return true;
    if (first >= 0xfe80 && first <= 0xfebf) return true;
    if (first >= 0xff00) return true;
    return false;
  }
  return false;
}

/** Normalize a webhook host for allowlist comparison: lowercase, no IPv6 brackets, no trailing dots. */
export function normalizeWebhookHost(host: string): string {
  return stripBrackets(host.trim().toLowerCase()).replace(/\.+$/, '');
}

/** True when host matches the allowlist (exact entries, or "*.example.com" covering the base domain and subdomains). */
export function hostAllowedByList(host: string, allowed: readonly string[]): boolean {
  if (allowed.length === 0) return true;
  const bare = normalizeWebhookHost(host);
  for (const raw of allowed) {
    const pattern = normalizeWebhookHost(raw);
    if (pattern === '') continue;
    if (pattern.startsWith('*.')) {
      const base = pattern.slice(2);
      if (base !== '' && (bare === base || bare.endsWith(`.${base}`))) return true;
    } else if (bare === pattern) {
      return true;
    }
  }
  return false;
}

/** Validate a webhook target literally (no DNS): syntax, credentials, loopback/private/literal hosts. */
export function webhookTargetProblem(target: string, allowPrivate: boolean): string | undefined {
  let url: URL;
  try {
    url = new URL(target);
  } catch {
    return 'webhook 目标不是合法 URL';
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return 'webhook 目标必须是 http:// 或 https:// 地址';
  if (url.username !== '' || url.password !== '') return 'webhook 目标不能包含认证信息';
  if (allowPrivate) return undefined;
  const host = stripBrackets(url.hostname.toLowerCase());
  const bareHost = host.replace(/\.+$/, '');
  if (bareHost === 'localhost' || bareHost.endsWith('.localhost') || bareHost.endsWith('.local')) {
    return 'webhook 目标不能指向本机或内网地址';
  }
  const zoneFree = bareHost.split('%')[0] ?? bareHost;
  if (isIP(zoneFree) !== 0) {
    return isBlockedAddress(zoneFree) ? 'webhook 目标不能指向本机、内网或保留地址' : undefined;
  }
  if (!bareHost.includes('.')) return 'webhook 目标必须是公网域名或地址（禁止单标签内网主机名）';
  return undefined;
}

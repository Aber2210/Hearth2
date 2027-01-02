// The address the gateway binds to, decided in one place so the running hub and the install preflight agree.
export const ALL_INTERFACES = '0.0.0.0';
export const ALL_INTERFACES_V6 = '::';
export const LOOPBACK = '127.0.0.1';

/** The operator's explicit host when given; otherwise loopback only (D11 / ADR-035: external listen requires --host). */
export function listenHost(requested: string | undefined, _hasCredentials?: boolean): string {
  const raw = requested?.trim() ?? '';
  if (raw.startsWith('[') && raw.endsWith(']') && raw.length > 2) return raw.slice(1, -1);
  return raw !== '' ? raw : LOOPBACK;
}

/** Host part for a local URL: wildcards map to loopback and IPv6 literals are bracketed (N-09). */
export function localHostOf(host: string): string {
  if (host === ALL_INTERFACES) return LOOPBACK;
  if (host === ALL_INTERFACES_V6) return '[::1]';
  if (host.includes(':') && !host.startsWith('[')) return `[${host}]`;
  return host;
}

/** What the startup line says: the reachable URL first (tools parse it), then never hide that every interface is listened on. */
export function describeListenHost(host: string, localUrl: string): string {
  if (host === ALL_INTERFACES || host === ALL_INTERFACES_V6) return `${localUrl} (监听全部接口 ${host})`;
  return localUrl;
}

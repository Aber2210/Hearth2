// The URL can carry a pairing token or a TOTP code (older clients, bookmarks). The session provider reads it
// once; afterwards it is removed from the visible address so it does not linger in history or screenshots.
const CREDENTIAL_KEYS = ['token', 'code'] as const;

/** The hub's state-stream URL: a `?hub=` base wins, else this page's own origin. */
export function socketUrlOf(location: { protocol: string; host: string }, hub: string | null): string {
  if (hub) return `${hub.replace(/\/+$/, '').replace(/^http/, 'ws')}/ws`;
  return `${location.protocol === 'https:' ? 'wss:' : 'ws:'}//${location.host}/ws`;
}

/** `search` plus `hash` with the credential parameters removed; every other parameter keeps its order. */
export function stripCredentialsFromSearch(search: string, hash = ''): string {
  const params = new URLSearchParams(search);
  for (const key of CREDENTIAL_KEYS) params.delete(key);
  const kept = params.toString();
  return kept === '' ? hash : `?${kept}${hash}`;
}

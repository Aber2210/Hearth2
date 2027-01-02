// End-to-end session crypto for remote viewing (F12-02): X25519 key agreement, HKDF-SHA256, AES-256-GCM
// sealed envelopes. Browser-safe (WebCrypto only); the relay only ever sees these envelopes and handshake
// public keys, never home state or credentials.
// Handshake v2 (WU-277): every handshake gets a fresh hub key, so a recorded session never decrypts again.

import { z } from 'zod';

const encoder = new TextEncoder();
const decoder = new TextDecoder();
const SALT = encoder.encode('hearth-e2e-v1');
const INFO = encoder.encode('hearth-relay-session-v1');
/** Control-plane info for handshake v2. Kept apart from `INFO` so a control key is never a frame key. */
const INFO_CONTROL = encoder.encode('hearth-relay-control-v2');

/** Handshake version this package speaks; a hello without `v` is the pre-WU-277 handshake. */
export const RELAY_HANDSHAKE_VERSION = 2;

/** Which keys a derivation may produce: frame keys, or the control key that seals the hub's accept (WU-277). */
export type E2eKeyPurpose = 'session' | 'control';

/** WebCrypto key handle; named this way so the package typechecks with or without DOM lib. */
export type E2eKey = Awaited<ReturnType<typeof crypto.subtle.importKey>>;

export interface E2eKeyPair {
  readonly publicKey: E2eKey;
  readonly privateKey: E2eKey;
  /** The raw 32-byte public key as base64url. */
  readonly publicKeyText: string;
}

/** What one AES-256-GCM message looks like on the relay wire. */
export interface SealedEnvelope {
  /** 12-byte IV, base64url. */
  iv: string;
  /** Ciphertext with its 16-byte GCM tag, base64url. */
  ct: string;
  /** Per-session per-direction counter bound as GCM additional data (WU-102). */
  seq: number;
}

export const bytesToBase64Url = (bytes: Uint8Array): string => {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
};

export function base64UrlToBytes(text: string): Uint8Array<ArrayBuffer> {
  if (!/^[A-Za-z0-9_-]*$/.test(text)) throw new Error('不是合法的 base64url');
  const padded = text.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (text.length % 4)) % 4);
  let binary: string;
  try {
    binary = atob(padded);
  } catch {
    throw new Error('不是合法的 base64url');
  }
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
  return out;
}

export async function generateE2eKeyPair(): Promise<E2eKeyPair> {
  const pair = (await crypto.subtle.generateKey({ name: 'X25519' }, true, ['deriveBits'])) as unknown as {
    publicKey: E2eKey;
    privateKey: E2eKey;
  };
  const raw = await crypto.subtle.exportKey('raw', pair.publicKey);
  return { publicKey: pair.publicKey, privateKey: pair.privateKey, publicKeyText: bytesToBase64Url(new Uint8Array(raw)) };
}

export async function exportE2ePublicKey(key: E2eKey): Promise<string> {
  const raw = await crypto.subtle.exportKey('raw', key);
  return bytesToBase64Url(new Uint8Array(raw));
}

export async function importE2ePublicKey(text: string): Promise<E2eKey> {
  const raw = base64UrlToBytes(text);
  if (raw.length !== 32) throw new Error('X25519 公钥必须是 32 字节');
  return crypto.subtle.importKey('raw', raw, { name: 'X25519' }, true, []);
}

/**
 * X25519 shared secret -> HKDF-SHA256 -> non-extractable AES-256-GCM key. `purpose` selects the HKDF info, so a
 * control key derived from the static hub key is a different key from the pre-WU-277 frame key that used the
 * same inputs.
 */
export async function deriveE2eKey(privateKey: E2eKey, peerPublicKey: E2eKey, purpose: E2eKeyPurpose = 'session'): Promise<E2eKey> {
  const shared = await crypto.subtle.deriveBits({ name: 'X25519', public: peerPublicKey }, privateKey, 256);
  const material = await crypto.subtle.importKey('raw', shared, 'HKDF', false, ['deriveKey']);
  return crypto.subtle.deriveKey(
    { name: 'HKDF', hash: 'SHA-256', salt: SALT, info: purpose === 'control' ? INFO_CONTROL : INFO },
    material,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  );
}

const seqAad = (seq: number): Uint8Array<ArrayBuffer> => encoder.encode(`hearth-e2e-v1:${seq}`);

const validSeq = (seq: number): boolean => Number.isSafeInteger(seq) && seq >= 0;

/** `seq` defaults to 0 for one-shot callers; live sessions must pass their own strictly increasing counter. */
export async function sealE2eMessage(key: E2eKey, plaintext: string, seq = 0): Promise<SealedEnvelope> {
  if (!validSeq(seq)) throw new Error('端到端消息序号不合法');
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: seqAad(seq) }, key, encoder.encode(plaintext));
  return { iv: bytesToBase64Url(iv), ct: bytesToBase64Url(new Uint8Array(ct)), seq };
}

/** When `expectedSeq` is given, only that exact next counter is accepted (replay/out-of-order rejection). */
export async function openE2eMessage(key: E2eKey, envelope: SealedEnvelope, expectedSeq?: number): Promise<string> {
  if (!validSeq(envelope.seq)) throw new Error('端到端消息序号不合法');
  if (expectedSeq !== undefined && !validSeq(expectedSeq)) throw new Error('端到端期望消息序号不合法');
  if (expectedSeq !== undefined && envelope.seq !== expectedSeq) throw new Error('端到端消息序号不匹配（可能为重放）');
  const iv = base64UrlToBytes(envelope.iv);
  if (iv.length !== 12) throw new Error('AES-GCM 的 iv 必须是 12 字节');
  const ct = base64UrlToBytes(envelope.ct);
  const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv, additionalData: seqAad(envelope.seq) }, key, ct);
  return decoder.decode(plain);
}

const pub = z.string().min(1).max(128);
const ivField = z.string().min(1).max(64);
const ctField = z.string().min(1).max(2_000_000);
const seqField = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);
const sealed = z.object({ type: z.literal('e2e.sealed'), iv: ivField, ct: ctField, seq: seqField });

export const RelayHelloSchema = z.object({
  type: z.literal('e2e.hello'),
  pub,
  /** Handshake version; absent means 1, the pre-WU-277 handshake that hubs refuse. */
  v: z.number().int().min(1).max(65_535).optional(),
});
export const RelaySealedSchema = sealed;
/** Handshake v2 accept: `RelayAcceptBody` sealed under the control key at sequence 0. */
export const RelayAcceptV2Schema = z.object({ type: z.literal('e2e.accept'), iv: ivField, ct: ctField, seq: seqField });
/** What a v2 accept decrypts to: the hub's key for this one handshake, and the viewer key it answers. */
export const RelayAcceptBodySchema = z.object({ hubPub: pub, viewerPub: pub });
export type RelayAcceptBody = z.infer<typeof RelayAcceptBodySchema>;
/**
 * Either accept shape. A viewer must be able to tell a pre-WU-277 hub (`hubPub`, refused with an upgrade hint)
 * from a damaged frame, so the loose shape parses and `RelayAcceptV2Schema` is what actually gets opened.
 */
export const RelayAcceptSchema = z.object({
  type: z.literal('e2e.accept'), hubPub: pub.optional(), iv: ivField.optional(), ct: ctField.optional(), seq: seqField.optional(),
});
export const RelayCloseSchema = z.object({
  type: z.literal('e2e.close'),
  code: z.number().int().optional(),
  /** Why the hub closed before a session existed (a refused handshake). */
  reason: z.string().max(64).optional(),
});

export interface RelayHandshake {
  /** Frame key for this session; fresh for every handshake. */
  readonly sessionKey: E2eKey;
  /** The accept to send through the relay. */
  readonly accept: SealedEnvelope;
}

/**
 * Hub side of handshake v2 (WU-277, audit R1-AS-02). The frame key comes from a hub key made for this one
 * handshake, so replaying a recorded hello never hands the recorded frames their key back. The accept is sealed
 * with a control key only the hub's static private key can derive from the viewer's public key; the viewer opens
 * it with the static key it pinned, which is what authenticates the hub.
 */
export async function createRelayHandshake(
  staticPair: E2eKeyPair, viewerPublicKey: E2eKey, viewerPublicKeyText: string,
): Promise<RelayHandshake> {
  const control = await deriveE2eKey(staticPair.privateKey, viewerPublicKey, 'control');
  const ephemeral = await generateE2eKeyPair();
  const body: RelayAcceptBody = { hubPub: ephemeral.publicKeyText, viewerPub: viewerPublicKeyText };
  const accept = await sealE2eMessage(control, JSON.stringify(body), 0);
  return { sessionKey: await deriveE2eKey(ephemeral.privateKey, viewerPublicKey), accept };
}

export type RelayAcceptResult = { ok: true; sessionKey: E2eKey } | { ok: false; reason: 'unauthenticated' | 'mismatch' };

/**
 * Viewer side of handshake v2. `unauthenticated`: the accept was not sealed for the pinned hub key and this
 * viewer's handshake key (replaced hub, wrong pinned key, or a pre-WU-277 frame key). `mismatch`: it opened,
 * but it names another viewer or is not an accept body.
 */
export async function acceptRelayHandshake(
  pair: E2eKeyPair, pinnedHubPublicKeyText: string, accept: SealedEnvelope,
): Promise<RelayAcceptResult> {
  let plain: string;
  try {
    const control = await deriveE2eKey(pair.privateKey, await importE2ePublicKey(pinnedHubPublicKeyText), 'control');
    plain = await openE2eMessage(control, accept, 0);
  } catch {
    return { ok: false, reason: 'unauthenticated' };
  }
  let raw: unknown;
  try {
    raw = JSON.parse(plain);
  } catch {
    raw = undefined;
  }
  const body = RelayAcceptBodySchema.safeParse(raw);
  if (!body.success || body.data.viewerPub !== pair.publicKeyText) return { ok: false, reason: 'mismatch' };
  return { ok: true, sessionKey: await deriveE2eKey(pair.privateKey, await importE2ePublicKey(body.data.hubPub)) };
}

/** Viewer -> hub frames sent through the relay. */
export const RelayClientSchema = z.discriminatedUnion('type', [RelayHelloSchema, sealed]);
export type RelayClientMessage = z.infer<typeof RelayClientSchema>;

/** Hub -> viewer frames sent through the relay. */
export const RelayHubSchema = z.discriminatedUnion('type', [RelayAcceptSchema, sealed, RelayCloseSchema]);
export type RelayHubMessage = z.infer<typeof RelayHubSchema>;

export const parseRelayClientMessage = (data: string): RelayClientMessage | undefined => {
  try {
    const parsed = RelayClientSchema.safeParse(JSON.parse(data));
    return parsed.success ? parsed.data : undefined;
  } catch {
    return undefined;
  }
};

export const parseRelayHubMessage = (data: string): RelayHubMessage | undefined => {
  try {
    const parsed = RelayHubSchema.safeParse(JSON.parse(data));
    return parsed.success ? parsed.data : undefined;
  } catch {
    return undefined;
  }
};

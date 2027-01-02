// Replay anchor Ed25519 signing primitives (WU-140): PEM key parsing, domain-separated signatures over
// anchor hashes so an offline auditor only needs the public key (no shared HMAC secret on the audit host).

import { createPrivateKey, createPublicKey, sign, verify, type KeyObject } from 'node:crypto';

const DOMAIN = 'hearth-replay-anchor-v1\n';

/** Parse a PKCS8 PEM Ed25519 private key; undefined for malformed or non-Ed25519 keys. */
export const parseAnchorPrivateKey = (pem: string): KeyObject | undefined => {
  try {
    const key = createPrivateKey(pem);
    return key.asymmetricKeyType === 'ed25519' ? key : undefined;
  } catch {
    return undefined;
  }
};

/** Parse a SPKI PEM Ed25519 public key; undefined for malformed or non-Ed25519 keys. */
export const parseAnchorPublicKey = (pem: string): KeyObject | undefined => {
  try {
    const key = createPublicKey(pem);
    return key.asymmetricKeyType === 'ed25519' ? key : undefined;
  } catch {
    return undefined;
  }
};

/** SPKI PEM text of the public key matching a parsed Ed25519 private key. */
export const anchorPublicPemOf = (privateKey: KeyObject): string =>
  createPublicKey(privateKey).export({ type: 'spki', format: 'pem' }).toString();

/** 128-hex Ed25519 signature over the domain-separated anchor hash. */
export const signAnchorHash = (hash: string, privateKey: KeyObject): string =>
  sign(null, Buffer.from(`${DOMAIN}${hash}`), privateKey).toString('hex');

/** Constant-time Ed25519 verification of a 128-hex signature over the domain-separated anchor hash. */
export const verifyAnchorHash = (hash: string, signatureHex: string, publicKey: KeyObject): boolean => {
  if (!/^[0-9a-f]{128}$/.test(signatureHex)) return false;
  try {
    return verify(null, Buffer.from(`${DOMAIN}${hash}`), publicKey, Buffer.from(signatureHex, 'hex'));
  } catch {
    return false;
  }
};

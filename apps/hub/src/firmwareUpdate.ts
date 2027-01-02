// Signed firmware update bundles (F12-08) and staged install/rollback (F13-03).
// A bundle is a manifest over file digests plus an Ed25519 signature; applying it stages files under
// dataDir/firmware/<version> and switches dataDir/firmware/state.json atomically. Failures leave the
// previous version active, and one previous generation can be rolled back to.
import { createHash, sign, verify } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { parseAnchorPrivateKey, parseAnchorPublicKey } from './replaySigning.ts';

export const FIRMWARE_DIR = 'firmware';
export const FIRMWARE_STATE_FILE = 'state.json';
const SIGNATURE_DOMAIN = 'hearth-firmware-manifest-v1\n';
const VERSION_RE = /^(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})$/;
const SHA256_RE = /^[0-9a-f]{64}$/;
const PATH_RE = /^[A-Za-z0-9._/-]+$/;

export interface FirmwareFile {
  path: string;
  sha256: string;
  size: number;
}

export interface FirmwareSignature {
  alg: 'ed25519';
  value: string;
}

export interface FirmwareManifest {
  schemaVersion: 1;
  version: string;
  createdAt: string;
  files: FirmwareFile[];
  notes?: string;
  signature?: FirmwareSignature;
}
export type UnsignedFirmwareManifest = Omit<FirmwareManifest, 'signature'>;

export interface FirmwareState {
  current: string;
  previous?: string;
  updatedAt: string;
}

export interface FirmwareUpdateHooks {
  /** Called after all files are staged and before the version directory/state pointer is committed. */
  beforeCommit?: () => void;
}

export interface ApplyFirmwareOptions {
  dataDir: string;
  manifest: unknown;
  payloads: Readonly<Record<string, Uint8Array>>;
  publicKeyPem: string;
  now?: () => string;
  hooks?: FirmwareUpdateHooks;
}

export interface ApplyFirmwareResult {
  version: string;
  previous?: string;
  files: string[];
  state: FirmwareState;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const safeFirmwarePath = (value: string): boolean => {
  if (value.length === 0 || value.length > 256 || !PATH_RE.test(value)) return false;
  return value.split('/').every((part) => part.length > 0 && part !== '.' && part !== '..');
};

/** Validate and canonicalise a manifest (files sorted by path, no signature check yet). */
export function validateFirmwareManifest(input: unknown): FirmwareManifest {
  if (!isRecord(input)) throw new Error('固件更新清单格式无效');
  if (input.schemaVersion !== 1) throw new Error('固件更新清单版本不受支持');
  if (typeof input.version !== 'string' || !VERSION_RE.test(input.version)) throw new Error('固件版本号无效（需要 x.y.z）');
  if (typeof input.createdAt !== 'string' || !Number.isFinite(Date.parse(input.createdAt))) throw new Error('固件创建时间无效');
  if (!Array.isArray(input.files) || input.files.length === 0) throw new Error('固件更新包没有文件');
  if (input.files.length > 512) throw new Error('固件更新包文件过多');
  const seen = new Set<string>();
  const files: FirmwareFile[] = [];
  for (const raw of input.files) {
    if (!isRecord(raw)) throw new Error('固件文件条目格式无效');
    if (typeof raw.path !== 'string' || !safeFirmwarePath(raw.path)) throw new Error('固件文件路径无效');
    if (seen.has(raw.path)) throw new Error(`固件文件路径重复：${raw.path}`);
    if (typeof raw.sha256 !== 'string' || !SHA256_RE.test(raw.sha256)) throw new Error(`固件文件摘要无效：${raw.path}`);
    if (typeof raw.size !== 'number' || !Number.isInteger(raw.size) || raw.size < 0) throw new Error(`固件文件大小无效：${raw.path}`);
    seen.add(raw.path);
    files.push({ path: raw.path, sha256: raw.sha256, size: raw.size });
  }
  files.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  let notes: string | undefined;
  if (input.notes !== undefined) {
    if (typeof input.notes !== 'string' || input.notes.length > 2000) throw new Error('固件备注格式无效');
    notes = input.notes;
  }
  let signature: FirmwareSignature | undefined;
  if (input.signature !== undefined) {
    if (!isRecord(input.signature) || input.signature.alg !== 'ed25519'
      || typeof input.signature.value !== 'string' || !/^[0-9a-f]{128}$/.test(input.signature.value)) {
      throw new Error('固件签名格式无效');
    }
    signature = { alg: 'ed25519', value: input.signature.value };
  }
  return {
    schemaVersion: 1,
    version: input.version,
    createdAt: input.createdAt,
    files,
    ...(notes === undefined ? {} : { notes }),
    ...(signature === undefined ? {} : { signature }),
  };
}

/** Deterministic bytes covered by the signature (the signature field itself is excluded). */
export function canonicalFirmwareManifest(manifest: FirmwareManifest): string {
  const normalized = validateFirmwareManifest(manifest);
  return JSON.stringify({
    schemaVersion: normalized.schemaVersion,
    version: normalized.version,
    createdAt: normalized.createdAt,
    files: normalized.files.map((file) => ({ path: file.path, sha256: file.sha256, size: file.size })),
    ...(normalized.notes === undefined ? {} : { notes: normalized.notes }),
  });
}

/** Sign a manifest with a PKCS8 PEM Ed25519 key; returns the normalised manifest with a 128-hex signature. */
export function signFirmwareManifest(manifest: UnsignedFirmwareManifest | FirmwareManifest, privateKeyPem: string): FirmwareManifest {
  const key = parseAnchorPrivateKey(privateKeyPem);
  if (!key) throw new Error('固件签名私钥无效');
  const normalized = validateFirmwareManifest(manifest);
  const payload = Buffer.from(`${SIGNATURE_DOMAIN}${canonicalFirmwareManifest(normalized)}`);
  return { ...normalized, signature: { alg: 'ed25519', value: sign(null, payload, key).toString('hex') } };
}

/** Reject unsigned, malformed or wrongly signed manifests; returns the normalised manifest. */
export function verifyFirmwareManifest(input: unknown, publicKeyPem: string): FirmwareManifest {
  const manifest = validateFirmwareManifest(input);
  if (!manifest.signature) throw new Error('未签名固件更新包被拒绝');
  const key = parseAnchorPublicKey(publicKeyPem);
  if (!key) throw new Error('固件公钥无效');
  const payload = Buffer.from(`${SIGNATURE_DOMAIN}${canonicalFirmwareManifest(manifest)}`);
  let ok = false;
  try {
    ok = verify(null, payload, key, Buffer.from(manifest.signature.value, 'hex'));
  } catch {
    ok = false;
  }
  if (!ok) throw new Error('固件签名校验失败');
  return manifest;
}

const versionParts = (version: string): [number, number, number] => {
  const match = VERSION_RE.exec(version);
  if (!match) throw new Error('固件版本号无效（需要 x.y.z）');
  return [Number(match[1]), Number(match[2]), Number(match[3])];
};

export function compareFirmwareVersions(a: string, b: string): number {
  const left = versionParts(a);
  const right = versionParts(b);
  if (left[0] !== right[0]) return left[0] - right[0];
  if (left[1] !== right[1]) return left[1] - right[1];
  return left[2] - right[2];
}

const firmwareDir = (dataDir: string): string => join(dataDir, FIRMWARE_DIR);
const firmwareStatePath = (dataDir: string): string => join(firmwareDir(dataDir), FIRMWARE_STATE_FILE);
const firmwareVersionDir = (dataDir: string, version: string): string => join(firmwareDir(dataDir), version);

export function readFirmwareState(dataDir: string): FirmwareState | undefined {
  const file = firmwareStatePath(dataDir);
  if (!existsSync(file)) return undefined;
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(file, 'utf8')) as unknown;
  } catch {
    throw new Error('固件状态文件损坏');
  }
  if (!isRecord(raw) || typeof raw.current !== 'string' || !VERSION_RE.test(raw.current) || typeof raw.updatedAt !== 'string') {
    throw new Error('固件状态文件损坏');
  }
  let previous: string | undefined;
  if (raw.previous !== undefined) {
    if (typeof raw.previous !== 'string' || !VERSION_RE.test(raw.previous)) throw new Error('固件状态文件损坏');
    previous = raw.previous;
  }
  return { current: raw.current, ...(previous === undefined ? {} : { previous }), updatedAt: raw.updatedAt };
}

const writeFirmwareState = (dataDir: string, state: FirmwareState): void => {
  mkdirSync(firmwareDir(dataDir), { recursive: true });
  const file = firmwareStatePath(dataDir);
  const tmp = `${file}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(state)}\n`, 'utf8');
  renameSync(tmp, file);
};

const payloadOf = (payloads: Readonly<Record<string, Uint8Array>>, path: string): Uint8Array | undefined =>
  Object.prototype.hasOwnProperty.call(payloads, path) ? payloads[path] : undefined;

/** Verify digests/sizes of every file and return the checked bytes keyed by manifest path. */
const verifyPayloads = (manifest: FirmwareManifest, payloads: Readonly<Record<string, Uint8Array>>): Map<string, Buffer> => {
  const checked = new Map<string, Buffer>();
  for (const file of manifest.files) {
    const payload = payloadOf(payloads, file.path);
    if (payload === undefined) throw new Error(`缺少固件文件载荷：${file.path}`);
    const bytes = Buffer.from(payload);
    if (bytes.byteLength !== file.size) throw new Error(`固件文件大小不匹配：${file.path}`);
    const digest = createHash('sha256').update(bytes).digest('hex');
    if (digest !== file.sha256) throw new Error(`固件文件摘要不匹配：${file.path}`);
    checked.set(file.path, bytes);
  }
  return checked;
};

/**
 * Verify, stage and activate a signed bundle. Only a strictly newer version than the active state is
 * accepted; on any error the staging directory is removed and the old state stays active.
 */
export function applyFirmwareUpdate(options: ApplyFirmwareOptions): ApplyFirmwareResult {
  const manifest = verifyFirmwareManifest(options.manifest, options.publicKeyPem);
  const state = readFirmwareState(options.dataDir);
  if (state && compareFirmwareVersions(manifest.version, state.current) <= 0) {
    throw new Error(`固件版本不高于当前版本，已拒绝降级：${state.current} -> ${manifest.version}`);
  }
  const checked = verifyPayloads(manifest, options.payloads);
  const dir = firmwareDir(options.dataDir);
  const staging = join(dir, `.staging-${manifest.version}`);
  const target = firmwareVersionDir(options.dataDir, manifest.version);
  mkdirSync(dir, { recursive: true });
  let moved = false;
  let committed = false;
  try {
    rmSync(staging, { recursive: true, force: true });
    for (const file of manifest.files) {
      const bytes = checked.get(file.path);
      if (bytes === undefined) throw new Error(`缺少固件文件载荷：${file.path}`);
      const dest = join(staging, ...file.path.split('/'));
      mkdirSync(dirname(dest), { recursive: true });
      writeFileSync(dest, bytes);
    }
    options.hooks?.beforeCommit?.();
    rmSync(target, { recursive: true, force: true });
    renameSync(staging, target);
    moved = true;
    const now = options.now ?? (() => new Date().toISOString());
    const nextState: FirmwareState = {
      current: manifest.version,
      ...(state ? { previous: state.current } : {}),
      updatedAt: now(),
    };
    writeFirmwareState(options.dataDir, nextState);
    committed = true;
    return {
      version: manifest.version,
      ...(state ? { previous: state.current } : {}),
      files: manifest.files.map((file) => file.path),
      state: nextState,
    };
  } catch (error) {
    rmSync(staging, { recursive: true, force: true });
    if (moved && !committed) rmSync(target, { recursive: true, force: true });
    throw error;
  }
}

export interface RollbackFirmwareOptions {
  dataDir: string;
  now?: () => string;
}

/** Restore the previous generation recorded in state.json (single generation; missing files fail closed). */
export function rollbackFirmwareUpdate(options: RollbackFirmwareOptions): FirmwareState {
  const state = readFirmwareState(options.dataDir);
  if (!state) throw new Error('没有可回滚的固件状态');
  if (state.previous === undefined) throw new Error('没有上一版本可回滚');
  if (!existsSync(firmwareVersionDir(options.dataDir, state.previous))) {
    throw new Error(`上一版本固件文件缺失：${state.previous}`);
  }
  const now = options.now ?? (() => new Date().toISOString());
  const next: FirmwareState = { current: state.previous, updatedAt: now() };
  writeFirmwareState(options.dataDir, next);
  return next;
}

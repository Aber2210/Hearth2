// Scene JSON import/export with field-level errors and provenance helpers (F16-01 / F16-04).
import { Scene, type Provenance, type Scene as SceneType } from './scene.ts';

export const MAX_SCENE_JSON_CHARS = 2_000_000;

export interface SceneImportIssue {
  path: string;
  message: string;
}

export type SceneImportResult =
  | { ok: true; scene: SceneType; warnings: string[] }
  | { ok: false; errors: SceneImportIssue[] };

/** Parse and validate an imported Scene JSON. Returns field paths instead of throwing. */
export function parseSceneImport(text: string): SceneImportResult {
  if (typeof text !== 'string' || text.trim() === '') {
    return { ok: false, errors: [{ path: '', message: '场景 JSON 为空' }] };
  }
  if (text.length > MAX_SCENE_JSON_CHARS) {
    return { ok: false, errors: [{ path: '', message: `场景 JSON 超过 ${MAX_SCENE_JSON_CHARS} 字符上限` }] };
  }
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (error) {
    return { ok: false, errors: [{ path: '', message: `JSON 解析失败：${error instanceof Error ? error.message : String(error)}` }] };
  }
  const parsed = Scene.safeParse(raw);
  if (!parsed.success) {
    return {
      ok: false,
      errors: parsed.error.issues.map((issue) => ({
        path: issue.path.map(String).join('.'),
        message: issue.message,
      })),
    };
  }
  const warnings: string[] = [];
  if (Object.keys(parsed.data.provenance).length === 0) {
    warnings.push('场景未携带字段来源/置信度；所有字段按默认来源处理，不等同于实测。');
  }
  return { ok: true, scene: parsed.data, warnings };
}

export function serializeScene(scene: SceneType): string {
  return JSON.stringify(scene, null, 2);
}

/** Add or replace provenance entries without mutating the input scene. */
export function withProvenance(scene: SceneType, entries: Record<string, Provenance>): SceneType {
  return Scene.parse({ ...scene, provenance: { ...scene.provenance, ...entries } });
}

/** Record a user edit marker; the caller should pass the specific edited field paths too. */
export function markUserEdited(scene: SceneType, fields: readonly string[]): SceneType {
  const entries: Record<string, Provenance> = {};
  for (const field of fields) entries[field] = { source: 'user', confidence: 1, note: 'manual edit' };
  return withProvenance(scene, entries);
}

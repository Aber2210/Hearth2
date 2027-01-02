import { z } from 'zod';

/**
 * Parse `undefined` as `fallback`, then run the result through `schema`.
 * (zod's `.default()` returns its value unparsed, which would drop nested defaults.)
 */
export function withDefault<T extends z.ZodType>(schema: T, fallback: Partial<z.input<T>>) {
  return z.preprocess((v) => (v === undefined ? fallback : v), schema);
}

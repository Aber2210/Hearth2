// Encrypted API tunnel frames (F12-02 extension): inside an end-to-end sealed envelope a remote viewer can ask the
// hub to run one local HTTP API call (same auth, RBAC and audit as direct HTTP). The relay only forwards ciphertext.

import { z } from 'zod';

export const ApiTunnelMethods = ['GET', 'POST'] as const;

export const ApiTunnelRequestSchema = z.object({
  type: z.literal('api.request'),
  id: z.string().min(1).max(64),
  method: z.enum(ApiTunnelMethods),
  /** Path beginning with /api/, including any query string. */
  path: z.string().min(1).max(2048),
  token: z.string().max(512).optional(),
  code: z.string().max(32).optional(),
  body: z.unknown().optional(),
});
export type ApiTunnelRequest = z.infer<typeof ApiTunnelRequestSchema>;

export const ApiTunnelResponseSchema = z.object({
  type: z.literal('api.response'),
  id: z.string().min(1).max(64),
  status: z.number().int().min(100).max(599),
  body: z.unknown().optional(),
});
export type ApiTunnelResponse = z.infer<typeof ApiTunnelResponseSchema>;

/** What the browser passes to its remote session when making one tunnelled API call. */
export type ApiTunnelRequestInput = Omit<ApiTunnelRequest, 'type' | 'id'> & {
  /**
   * Rate-limit bucket identity for this call. Only the hub's tunnel sets it (relay channel plus viewer); a
   * viewer-sent value never survives the request schema, so a viewer cannot pick its own bucket.
   */
  sourceKey?: string;
};
/** What the remote session resolves with. */
export interface ApiTunnelAnswer {
  status: number;
  body: unknown;
}

export const parseApiTunnelMessage = (data: string): ApiTunnelRequest | ApiTunnelResponse | undefined => {
  let raw: unknown;
  try {
    raw = JSON.parse(data);
  } catch {
    return undefined;
  }
  const request = ApiTunnelRequestSchema.safeParse(raw);
  if (request.success) return request.data;
  const response = ApiTunnelResponseSchema.safeParse(raw);
  return response.success ? response.data : undefined;
};

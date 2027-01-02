// Response component schemas for the account administration routes (F15-03 / F12-03, WU-267).
// Pure JSON Schema objects mirrored from `packages/protocol/src/admin.ts`; no runtime I/O.

const accountRef = { $ref: '#/components/schemas/AccountSummary' } as const;

export const ACCOUNT_RESPONSE_SCHEMAS: Record<string, Record<string, unknown>> = {
  AccountSummary: {
    type: 'object',
    required: ['id', 'role', 'totpRequired', 'revoked'],
    properties: {
      id: { type: 'string', minLength: 1 },
      name: { type: 'string' },
      role: { type: 'string', enum: ['owner', 'caregiver', 'guest'] },
      totpRequired: { type: 'boolean' },
      revoked: { type: 'boolean' },
      revokedAt: { type: 'string' },
      revokedBy: { type: 'string' },
    },
  },
  AccountsResponse: {
    type: 'object',
    required: ['accounts', 'at'],
    properties: {
      accounts: { type: 'array', items: accountRef },
      at: { type: 'string' },
    },
  },
  AccountCreateResponse: {
    type: 'object',
    required: ['ok', 'account', 'token', 'at'],
    properties: {
      ok: { type: 'boolean', description: '成功时恒为 true' },
      account: accountRef,
      token: { type: 'string', minLength: 1, description: '新账号令牌（仅返回一次）' },
      totpSecret: { type: 'string', minLength: 1, description: 'TOTP 密钥（仅返回一次，可选）' },
      at: { type: 'string' },
    },
  },
  AccountUpdateResponse: {
    type: 'object',
    required: ['ok', 'account', 'at'],
    properties: {
      ok: { type: 'boolean', description: '成功时恒为 true' },
      account: accountRef,
      at: { type: 'string' },
    },
  },
  AccountTokenResponse: {
    type: 'object',
    required: ['ok', 'account', 'token', 'at'],
    properties: {
      ok: { type: 'boolean', description: '成功时恒为 true' },
      account: accountRef,
      token: { type: 'string', minLength: 1, description: '轮换后的新令牌（仅返回一次）' },
      at: { type: 'string' },
    },
  },
  AccountTotpResponse: {
    type: 'object',
    required: ['ok', 'account', 'at'],
    properties: {
      ok: { type: 'boolean', description: '成功时恒为 true' },
      account: accountRef,
      totpSecret: { type: 'string', minLength: 1, description: '启用/轮换时的新 TOTP 密钥（仅返回一次，可选）' },
      at: { type: 'string' },
    },
  },
  AccountRevokeResponse: {
    type: 'object',
    required: ['ok', 'at'],
    properties: {
      ok: { type: 'boolean', description: '成功时恒为 true' },
      account: accountRef,
      at: { type: 'string' },
    },
  },
};

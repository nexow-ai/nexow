// The DAO routes' error and transaction-size helpers, with no request plumbing
// attached: modules that only build or check chain transactions (nxw.ts) depend on
// these, not on route.ts and the auth/database clients it pulls in.

import type { DaoErrorCode } from '../../../app/dao/types'

/** A 4xx with a machine-readable code the client translates (community.dao.errors.*). */
export function daoError(statusCode: number, code: DaoErrorCode, detail?: string): never {
  throw createError({ statusCode, statusMessage: code, data: { code, detail } })
}

/** Base64 → bytes, bounded (a Solana packet is 1232 bytes). */
export function txBytes(value: unknown): Buffer {
  if (typeof value !== 'string' || value.length > 4096) daoError(400, 'invalid', 'transaction')
  const bytes = Buffer.from(value, 'base64')
  if (bytes.length === 0 || bytes.length > 1232) daoError(400, 'invalid', 'transaction size')
  return bytes
}

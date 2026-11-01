// Shared plumbing for /api/dao/* routes.

import type { H3Event } from 'h3'
import { requestUserId } from '../requestUser'
import { serviceRoleClient } from '../supabaseService'
import { requireDao, type DaoSettings } from './settings'
import type { Db } from './db'
import type { DaoErrorCode } from '../../../app/dao/types'

export interface DaoRoute {
  settings: DaoSettings
  db: Db
  userId: string
}

/** A signed-in caller on a deployment with the DAO configured. */
export async function daoRoute(event: H3Event): Promise<DaoRoute> {
  const settings = requireDao(event)
  const userId = await requestUserId(event)
  if (!userId) throw createError({ statusCode: 401, statusMessage: 'Sign in to take part in the DAO' })
  return { settings, db: serviceRoleClient(), userId }
}

/** A 4xx with a machine-readable code the client translates (community.dao.errors.*). */
export function daoError(statusCode: number, code: DaoErrorCode, detail?: string): never {
  throw createError({ statusCode, statusMessage: code, data: { code, detail } })
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export function routeUuid(event: H3Event, name = 'id'): string {
  const value = String(getRouterParam(event, name) ?? '')
  if (!UUID_RE.test(value)) daoError(400, 'invalid', `${name} must be a uuid`)
  return value.toLowerCase()
}

/** Base64 → bytes, bounded (a Solana packet is 1232 bytes). */
export function txBytes(value: unknown): Buffer {
  if (typeof value !== 'string' || value.length > 4096) daoError(400, 'invalid', 'transaction')
  const bytes = Buffer.from(value, 'base64')
  if (bytes.length === 0 || bytes.length > 1232) daoError(400, 'invalid', 'transaction size')
  return bytes
}

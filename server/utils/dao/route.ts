// Shared plumbing for /api/dao/* routes.

import type { H3Event } from 'h3'
import { requestUserId } from '../requestUser'
import { serviceRoleClient } from '../supabaseService'
import { requireDao, type DaoSettings } from './settings'
import type { Db } from './db'
import { daoError } from './errors'

export { daoError, txBytes } from './errors'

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

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export function routeUuid(event: H3Event, name = 'id'): string {
  const value = String(getRouterParam(event, name) ?? '')
  if (!UUID_RE.test(value)) daoError(400, 'invalid', `${name} must be a uuid`)
  return value.toLowerCase()
}

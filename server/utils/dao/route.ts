// Shared plumbing for /api/dao/* routes.

import type { H3Event } from 'h3'
import { requireUserId } from '../requestUser'
import { serviceRoleClient } from '../supabaseService'
import { requireDao, type DaoSettings } from './settings'
import type { Db } from './db'
import { daoError } from './errors'
import { isUuid } from '#shared/utils/uuid'

export interface DaoRoute {
  settings: DaoSettings
  db: Db
  userId: string
}

/** A signed-in caller on a deployment with the DAO configured. */
export async function daoRoute(event: H3Event): Promise<DaoRoute> {
  const settings = requireDao(event)
  const userId = await requireUserId(event, 'Sign in to take part in the DAO')
  return { settings, db: serviceRoleClient(), userId }
}

export function routeUuid(event: H3Event, name = 'id'): string {
  const value = String(getRouterParam(event, name) ?? '')
  if (!isUuid(value)) daoError(400, 'invalid', `${name} must be a uuid`)
  return value.toLowerCase()
}

// Shared by the DM call routes (server/api/calls/*): the call id from the path and the RPCs'
// error tokens turned into the HTTP statuses the client maps to i18n. Same shape as
// roomLive.ts (whose body/uuid helpers it reuses).

import { createError, getRouterParam, type H3Event } from 'h3'
import { isUuid } from '#shared/utils/uuid'

export function callIdParam(event: H3Event): string {
  const id = String(getRouterParam(event, 'id') ?? '').trim().toLowerCase()
  if (!isUuid(id)) throw createError({ statusCode: 404, statusMessage: 'call_not_found' })
  return id
}

const STATUS: Record<string, number> = {
  not_signed_in: 401,
  cannot_call: 403,
  not_member: 403,
  not_participant: 403,
  not_initiator: 403,
  call_not_found: 404,
  call_ended: 409,
  invalid_target: 400,
  invalid_mode: 400,
  rate_limited: 429
}

/** An RPC error as the HTTP error the client reads (statusMessage = the token). */
export function callRpcError(error: { message?: string } | null | undefined): never {
  const message = error?.message ?? ''
  const token = Object.keys(STATUS).find((t) => message.includes(t))
  if (token) throw createError({ statusCode: STATUS[token], statusMessage: token })
  console.error('[calls] rpc failed', message)
  throw createError({ statusCode: 500, statusMessage: 'call_failed' })
}

/** The named LiveKit agent that is Kwami (NUXT_LIVEKIT_KWAMI_AGENT, default `nexow-kwami-call`). */
export const KWAMI_AGENT_DEFAULT = 'nexow-kwami-call'
export const KWAMI_DATA_TOPIC = 'kwami'

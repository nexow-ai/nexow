// Shared by the room live-session routes (server/api/rooms/[id]/live/*): the room id from
// the path, the body read defensively (sendBeacon posts text), and the RPCs' error tokens
// turned into HTTP statuses the client maps to i18n.

import { createError, getRouterParam, readRawBody, type H3Event } from 'h3'

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export function roomIdParam(event: H3Event): string {
  const id = String(getRouterParam(event, 'id') ?? '').trim().toLowerCase()
  if (!UUID_RE.test(id)) throw createError({ statusCode: 404, statusMessage: 'room_not_found' })
  return id
}

export function isUuid(value: unknown): value is string {
  return typeof value === 'string' && UUID_RE.test(value)
}

/** A JSON body, whether it came as application/json or as a beacon's plain text. */
export async function readJsonBody(event: H3Event): Promise<Record<string, unknown>> {
  const raw = await readRawBody(event, 'utf8').catch(() => undefined)
  if (!raw) return {}
  try {
    const parsed: unknown = JSON.parse(raw)
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {}
  } catch {
    return {}
  }
}

const STATUS: Record<string, number> = {
  not_signed_in: 401,
  not_owner: 403,
  room_not_found: 404,
  main_room: 409,
  invalid_sources: 400,
  invalid_recording: 400,
  rate_limited: 429
}

/** An RPC error as the HTTP error the client reads (statusMessage = the token). */
export function liveRpcError(error: { message?: string } | null | undefined): never {
  const message = error?.message ?? ''
  const token = Object.keys(STATUS).find((t) => message.includes(t))
  if (token) throw createError({ statusCode: STATUS[token], statusMessage: token })
  console.error('[room-live] rpc failed', message)
  throw createError({ statusCode: 500, statusMessage: 'live_failed' })
}

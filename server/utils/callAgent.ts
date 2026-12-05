// Shared by the Kwami call agent's routes (server/api/calls/agent/*). The agent is a separate
// long-running process (agents/kwami-call, on LiveKit Cloud Agents) — it is not a user, so it
// authenticates with a shared secret (NUXT_KWAMI_AGENT_SECRET) and acts with the service role.
// It never gets more authority than the call gives it: every route re-reads the call and checks
// Kwami was actually invited and the call is still open, and orders run as the SPEAKER.

import { timingSafeEqual } from 'node:crypto'
import { createError, getHeader, type H3Event } from 'h3'
import type { SupabaseClient } from '@supabase/supabase-js'
import type { Database } from '~/types/database.types'
import { readEventEnv } from './runtimeEnv'
import { isUuid } from '#shared/utils/uuid'

type Db = SupabaseClient<Database>
export type CallRow = Database['public']['Tables']['calls']['Row']

export const AGENT_SECRET_HEADER = 'x-nexow-agent-secret'

/** 503 when the secret isn't configured (the feature is off), 401 on a wrong one. */
export function requireAgent(event: H3Event): void {
  const secret = (readEventEnv(event, 'NUXT_KWAMI_AGENT_SECRET') ?? '').trim()
  if (secret.length < 24) throw createError({ statusCode: 503, statusMessage: 'agent_unavailable' })
  const given = String(getHeader(event, AGENT_SECRET_HEADER) ?? '')
  const a = Buffer.from(given)
  const b = Buffer.from(secret)
  if (a.length !== b.length || !timingSafeEqual(a, b)) throw createError({ statusCode: 401, statusMessage: 'bad_agent_secret' })
}

export function agentCallId(value: unknown): string {
  const id = typeof value === 'string' ? value.trim().toLowerCase() : ''
  if (!isUuid(id)) throw createError({ statusCode: 400, statusMessage: 'invalid_call' })
  return id
}

/**
 * The call, only while it is open AND Kwami was invited (`kwami_mode` is not 'off').
 * `allowEnded` is for the post-call summary.
 */
export async function loadAgentCall(db: Db, callId: string, opts: { allowEnded?: boolean } = {}): Promise<CallRow> {
  const { data, error } = await db.from('calls').select('*').eq('id', callId).maybeSingle()
  if (error) throw createError({ statusCode: 500, statusMessage: 'call_failed' })
  if (!data) throw createError({ statusCode: 404, statusMessage: 'call_not_found' })
  if (!opts.allowEnded && data.ended_at) throw createError({ statusCode: 409, statusMessage: 'call_ended' })
  if (!opts.allowEnded && data.kwami_mode === 'off') throw createError({ statusCode: 409, statusMessage: 'kwami_not_invited' })
  return data
}

/** Is `userId` in the call right now? Orders are only taken from people who are. */
export async function isJoined(db: Db, callId: string, userId: string): Promise<boolean> {
  const { data } = await db.from('call_participants').select('state').eq('call_id', callId).eq('user_id', userId).maybeSingle()
  return data?.state === 'joined'
}

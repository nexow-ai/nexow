// The caller's call history, newest first: one row per call with who was on it, how it ended
// and Kwami's summary when there is one. RLS (participants only) does the authorization; the
// cursor is the oldest started_at already shown.

import { requestClient, requestUserId } from '../../utils/requestUser'
import { isUuid } from '../../utils/roomLive'

export default defineEventHandler(async (event) => {
  const userId = await requestUserId(event)
  if (!userId) throw createError({ statusCode: 401, statusMessage: 'not_signed_in' })
  const q = getQuery(event)
  const limit = Math.min(Math.max(Number(q.limit) || 30, 1), 100)
  const before = typeof q.before === 'string' && !Number.isNaN(Date.parse(q.before)) ? q.before : null

  const client = await requestClient(event)
  let query = client
    .from('calls')
    .select('id, kind, peer_id, group_id, initiator_id, media, status, started_at, answered_at, ended_at, ended_reason, kwami_mode, call_participants(user_id, state, joined_at, left_at), call_summaries(summary, action_items)')
    .not('ended_at', 'is', null)
    .order('started_at', { ascending: false })
    .limit(limit)
  if (before) query = query.lt('started_at', before)
  // One conversation's calls (the thread's call rows): a person you called, or a group.
  // RLS already limits this to calls you were on, so the filter only narrows.
  if (isUuid(q.group)) query = query.eq('group_id', q.group)
  else if (isUuid(q.peer)) query = query.eq('kind', 'dm').or(`peer_id.eq.${q.peer},initiator_id.eq.${q.peer}`)
  const { data, error } = await query
  if (error) {
    console.error('[calls] history failed', error.message)
    throw createError({ statusCode: 500, statusMessage: 'call_failed' })
  }
  return { calls: data ?? [], hasMore: (data?.length ?? 0) === limit }
})

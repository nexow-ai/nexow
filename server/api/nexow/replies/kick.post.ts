// POST /api/nexow/replies/kick — "I just asked @nexow, start now".
//
// Best effort by design: the client posts its comment (or post) straight to Supabase
// as it always has, the notification trigger files the job, and this call only saves
// the up-to-a-minute wait for the nexow:replies sweep. If it fails, nothing is lost.
//
// It only ever runs the CALLER'S OWN queued job — the newest one, or the one for the
// comment / post it names — so a client cannot make the server spend anyone else's
// credits or jump anyone else's queue. The run happens inside waitUntil, boxed at
// 25 s (the Workers extension is ~30 s); a run that does not finish goes back to the
// queue for the sweep, which has a longer box.
//
// Body: { commentId?: string, postId?: string }. Answers 202 { jobId } or 202 { jobId: null }.

import { requestUserId } from '../../../utils/requestUser'
import { serviceRoleClient } from '../../../utils/supabaseService'
import { readEventEnv } from '../../../utils/runtimeEnv'
import {
  NEXOW_REPLY_KICK_TIMEOUT_MS,
  claimNexowJob,
  defaultModelCall,
  nexowRepliesEnabled,
  runClaimedNexowJob,
  type NexowJob
} from '../../../utils/nexowReplies'

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export default defineEventHandler(async (event) => {
  const userId = await requestUserId(event)
  if (!userId) throw createError({ statusCode: 401, statusMessage: 'Sign in first' })

  const body = (await readBody<{ commentId?: unknown; postId?: unknown }>(event).catch(() => null)) ?? {}
  const commentId = typeof body.commentId === 'string' && UUID_RE.test(body.commentId) ? body.commentId : null
  const postId = typeof body.postId === 'string' && UUID_RE.test(body.postId) ? body.postId : null

  setResponseStatus(event, 202)
  if (!nexowRepliesEnabled(readEventEnv(event, 'NEXOW_REPLIES_ENABLED') ?? process.env.NEXOW_REPLIES_ENABLED)) {
    return { jobId: null }
  }
  const config = useRuntimeConfig(event)
  const apiKey = config.anthropicApiKey || readEventEnv(event, 'NUXT_ANTHROPIC_API_KEY') || process.env.ANTHROPIC_API_KEY
  if (!apiKey) return { jobId: null }

  let db
  try {
    db = serviceRoleClient()
  } catch {
    return { jobId: null }
  }

  let query = db
    .from('nexow_replies')
    .select('*')
    .eq('requester_id', userId)
    .eq('status', 'queued')
    // A kick is about something just posted; an older queued job is the sweep's.
    .gt('created_at', new Date(Date.now() - 5 * 60_000).toISOString())
    .order('created_at', { ascending: false })
    .limit(1)
  if (commentId) query = query.eq('source_comment_id', commentId)
  else if (postId) query = query.eq('post_id', postId).is('source_comment_id', null)
  const { data } = await query
  const row = (data?.[0] ?? null) as NexowJob | null
  if (!row) return { jobId: null }

  const job = await claimNexowJob(db, row)
  if (!job) return { jobId: row.id } // a sweep got there first

  const run = runClaimedNexowJob(db, job, {
    timeoutMs: NEXOW_REPLY_KICK_TIMEOUT_MS,
    deps: { call: defaultModelCall(apiKey) },
    requeueOnTimeout: true
  }).catch((err) => console.error('[nexow] kick run failed', job.id, err))
  const ctx = event as unknown as { waitUntil?: (p: Promise<unknown>) => void }
  if (typeof ctx.waitUntil === 'function') ctx.waitUntil(run)
  return { jobId: job.id }
})

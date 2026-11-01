// Drive the NEXT SLICE of a durable widget build from the tab that is watching it.
//
// A long build runs as slices (see WIDGET_BUILD_SLICE_MS): when one hands over, its job
// goes back to 'queued' with the checkpoint on its payload, and the every-minute
// widgets:build sweep resumes it. That works with every window closed — but it means up
// to a minute of nothing between slices, and in plain `nuxt dev` (no scheduled tasks) it
// never resumes at all. So the owner's tab, when it sees its build waiting, claims the
// next slice here and runs it ATTACHED: the same runner the sweep uses (executeBuildJob),
// resumed from the same checkpoint, streaming the same activity records the generate
// route sends — the agents' rows keep moving without a gap.
//
// Ownership of the outcome is the server's from the first hand-over on: the finished turn
// is persisted into user_docs here (as the sweep would), and the client adopts it through
// replication — it never commits a continued turn itself. The stream ends with:
//   `persisted` + `done`  — the turn finished; the version + reply are in user_docs
//   `continue`            — this slice handed over too; POST again for the next one
//   `error`               — a real failure (the row says why)
// A client that goes away mid-slice aborts it, and the turn hands over from its last
// completed round (the sweep, or the next continue, picks it up) — never a lost build.

import { encodeActivity } from '../../../../../app/codegen/activity'
import { BUILD_STREAM_KEEPALIVE_MS } from '../../../../../app/codegen/streamWatchdog'
import { requestUserId } from '../../../../utils/requestUser'
import { serviceRoleClient } from '../../../../utils/supabaseService'
import { closeAiTextStream, failAiTextStream } from '../../../../utils/aiStreamFrames'
import { BUILD_LEASE_MS, executeBuildJob, isContinuation, markJobError } from '../../../../utils/widgetBuildJobs'

/** Failed slices allowed before the row is failed (mirror of the sweep's MAX_ATTEMPTS). */
const MAX_ATTEMPTS = 3
/** Separates a run's prose rounds on the wire (the generate route's marker). */
const TURN_RESET = '\f'

export default defineEventHandler(async (event) => {
  const userId = await requestUserId(event)
  if (!userId) throw createError({ statusCode: 401, statusMessage: 'Sign in first' })
  const id = getRouterParam(event, 'id') ?? ''
  if (!/^[0-9a-f-]{36}$/i.test(id)) throw createError({ statusCode: 400, statusMessage: 'Bad job id' })

  const db = serviceRoleClient()
  const { data: row, error } = await db.from('widget_build_jobs').select('*').eq('id', id).maybeSingle()
  if (error) throw createError({ statusCode: 500, statusMessage: 'Could not read the build' })
  // Not found and not yours answer the same: the row's existence is the owner's business.
  if (!row || row.user_id !== userId) throw createError({ statusCode: 404, statusMessage: 'No such build' })
  // A BYOK marker has no server-side key to run with; a cancelled or settled turn is over.
  if (row.byok || row.cancelled_at) throw createError({ statusCode: 409, statusMessage: 'not_claimable' })

  // The same optimistic claim the sweep makes — status (and for a dead worker, an expired
  // lease) re-asserted in the UPDATE, so a tab and the sweep can never both run a slice.
  const nowIso = new Date().toISOString()
  const due = row.status === 'queued' || (row.status === 'running' && !!row.lease_until && row.lease_until < nowIso)
  if (!due) throw createError({ statusCode: 409, statusMessage: 'not_claimable' })
  const continuation = row.status === 'queued' && isContinuation(row)
  const claim = db
    .from('widget_build_jobs')
    .update({
      status: 'running',
      attempts: row.attempts + (continuation ? 0 : 1),
      lease_until: new Date(Date.now() + BUILD_LEASE_MS).toISOString()
    })
    .eq('id', id)
    .is('cancelled_at', null)
  const { data: claimed, error: claimError } = await (
    row.status === 'queued' ? claim.eq('status', 'queued') : claim.eq('status', 'running').lt('lease_until', nowIso)
  ).select('id, attempts')
  if (claimError || !claimed?.length) throw createError({ statusCode: 409, statusMessage: 'not_claimable' })
  const job = { ...row, status: 'running', attempts: claimed[0]!.attempts }
  if (job.attempts > MAX_ATTEMPTS) {
    await markJobError(db, id, 'build kept failing — retry from the widget chat')
    throw createError({ statusCode: 409, statusMessage: 'build_failed' })
  }

  setHeader(event, 'content-type', 'text/plain; charset=utf-8')
  setHeader(event, 'cache-control', 'no-cache, no-transform')

  const encoder = new TextEncoder()
  const ac = new AbortController()
  let gone = false
  let run: Promise<unknown> | null = null
  return new ReadableStream<Uint8Array>({
    async start(controller) {
      const send = (bytes: string) => {
        if (gone) return
        try { controller.enqueue(encoder.encode(bytes)) } catch { gone = true }
      }
      // Headers now (the client's open deadline), before the credit gate and the doc reads.
      send(encodeActivity({ t: 'phase', phase: 'thinking' }))
      // Never quiet for longer than the browser's stall window (see BUILD_STREAM_KEEPALIVE_MS).
      const keepalive = setInterval(() => send(encodeActivity({ t: 'ping' })), BUILD_STREAM_KEEPALIVE_MS)
      try {
        const work = executeBuildJob(db, job, {
          signal: ac.signal,
          sink: {
            event: (ev) => send(encodeActivity(ev)),
            text: (delta) => send(delta),
            boundary: () => send(TURN_RESET)
          }
        })
        run = work
        const outcome = await work
        if (gone) return
        if (outcome.status === 'done') {
          send(encodeActivity({ t: 'persisted', versionId: outcome.versionId }))
          closeAiTextStream(controller)
          return
        }
        if (outcome.status === 'continued') {
          send(encodeActivity({ t: 'continue', jobId: id, slice: outcome.slice }))
          controller.close()
          return
        }
        failAiTextStream(controller, new Error(outcome.reason), '/api/widgets/jobs/continue')
      } catch (err) {
        // A real failure of this slice: back to the queue (the checkpoint stays — the retry
        // resumes from the last round) or terminal on the last attempt, as the sweep does.
        if (job.attempts >= MAX_ATTEMPTS) {
          await markJobError(db, id, err instanceof Error ? err.message : String(err))
        } else {
          await db.from('widget_build_jobs').update({ status: 'queued', phase: 'retrying', lease_until: null }).eq('id', id).eq('status', 'running')
        }
        if (!gone) failAiTextStream(controller, err, '/api/widgets/jobs/continue')
      } finally {
        clearInterval(keepalive)
      }
    },
    cancel() {
      // The tab went away. Abort the slice: executeBuildJob hands the turn over from its
      // last completed round (inside waitUntil's grace), and the sweep or the next continue
      // carries on. Nothing is lost and nothing is failed.
      gone = true
      ac.abort()
      if (run) event.waitUntil?.(run.catch(() => {}))
    }
  })
})

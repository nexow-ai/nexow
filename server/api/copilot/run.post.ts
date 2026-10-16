// Start a durable Copilot turn (platform mode) and stream it while the browser stays.
//
// The browser used to own the whole agent loop and only relay each Anthropic round
// through /api/copilot/stream — so the turn died with the tab. Here the turn is a
// `copilot_runs` row executed by server/utils/copilotRunner.ts; this route is the
// ATTACHED case: it records the row, runs the turn, and streams the loop's step
// events back as NDJSON (one CopilotRunFrame per line) so the panel paints exactly
// what it painted before. Tools run server-side (copilotServerTools.ts).
//
// If the browser goes away mid-turn, the run does not: cancel() lets the in-flight
// attempt continue for a short grace inside waitUntil (a turn that is nearly done
// finishes right here), then aborts it with a 'detach' reason — the runner
// checkpoints and requeues, and the copilot:run sweep resumes it from the checkpoint
// within a minute. A deliberate Stop goes through /api/copilot/runs/:id/cancel FIRST,
// so a disconnect that follows a Stop is honoured as a cancel, not a detach.
//
// Failures ride IN BAND (`__error` frames): the route has answered 200 by the time
// the model can fail (see server/utils/aiStreamFrames.ts).

import { serverSupabaseUser } from '#supabase/server'
import { validateCopilotRunBody, type CopilotRunFrame } from '../../../app/copilot/copilotRun'
import { authUserId } from '../../utils/authUserId'
import { requestClient } from '../../utils/requestUser'
import { serviceRoleClient } from '../../utils/supabaseService'
import { readEventEnv } from '../../utils/runtimeEnv'
import { COPILOT_RUN_LEASE_MS, createCopilotRun, executeCopilotRun, requeueCopilotRun, runWasCancelled, type AbortReason } from '../../utils/copilotRunner'

/** How long a disconnected attempt keeps running before it is handed to the sweep.
 *  Inside Workers' ~30s waitUntil extension, with room for the checkpoint write. */
const DETACH_GRACE_MS = 20_000

export default defineEventHandler(async (event) => {
  const config = useRuntimeConfig(event)
  const apiKey = config.anthropicApiKey || readEventEnv(event, 'NUXT_ANTHROPIC_API_KEY') || process.env.ANTHROPIC_API_KEY
  if (!apiKey) {
    throw createError({ statusCode: 500, statusMessage: 'Anthropic API key not configured (set NUXT_ANTHROPIC_API_KEY)' })
  }

  const user = await serverSupabaseUser(event)
  if (!user) throw createError({ statusCode: 401, statusMessage: 'Sign in to use platform AI' })
  const userId = authUserId(user)

  const parsed = validateCopilotRunBody(await readBody(event))
  if (!parsed.ok) throw createError({ statusCode: 400, statusMessage: parsed.message })
  const { payload, conversationId, turnId } = parsed

  // The user's own client (cookie or bearer session, RLS-scoped): the run reads and
  // edits their canvas through it while this request carries the session. Best effort —
  // without it the run falls back to the service role (see withLayoutClient).
  const layoutDb = await requestClient(event).catch(() => undefined)

  let db: ReturnType<typeof serviceRoleClient>
  try {
    db = serviceRoleClient()
  } catch (err) {
    console.error('[copilot-run] no service-role client', err)
    throw createError({ statusCode: 503, statusMessage: 'Copilot runs are not available right now' })
  }

  // Privacy mode (profiles.storage_mode = 'local') keeps the account's screens,
  // widgets and conversations off our servers. A run could not see any of them — its
  // tools read user_docs — and settling it would write the conversation there. Refuse
  // BEFORE the row exists; the client runs the turn in the browser loop instead. Read
  // from the profile, not the request, so the client cannot choose which side of
  // this line it falls on.
  const { data: profileRow } = await db.from('profiles').select('storage_mode').eq('id', userId).maybeSingle()
  if (profileRow?.storage_mode === 'local') {
    throw createError({ statusCode: 412, statusMessage: 'copilot_run_private_mode', message: 'Copilot runs are not available in privacy mode' })
  }

  // The row FIRST, before any model call: from this point the turn exists somewhere
  // that outlives this request. A retried POST for the same turn gets its existing row.
  const run = await createCopilotRun(db, { userId, conversationId, turnId, payload })
  if (!run) throw createError({ statusCode: 503, statusMessage: 'Could not record the Copilot run' })
  if (run.status === 'done' || run.status === 'error' || run.status === 'cancelled') {
    // Already settled (a retried POST after the answer landed): nothing to stream —
    // the conversation doc carries the result and the client adopts it.
    throw createError({ statusCode: 409, statusMessage: 'This turn has already run' })
  }
  if (run.status === 'queued') {
    // A dropped earlier attempt handed it to the sweep; take it back for the live view.
    await db.from('copilot_runs').update({ status: 'running', lease_until: new Date(Date.now() + COPILOT_RUN_LEASE_MS).toISOString() }).eq('id', run.id).eq('status', 'queued')
  }

  setHeader(event, 'content-type', 'application/x-ndjson; charset=utf-8')
  setHeader(event, 'cache-control', 'no-cache, no-transform')

  const encoder = new TextEncoder()
  const abort = new AbortController()
  let abortReason: AbortReason = 'cancel'
  let attached = true
  let runPromise: Promise<unknown> | null = null

  return new ReadableStream<Uint8Array>({
    start(controller) {
      const send = (frame: CopilotRunFrame) => {
        if (!attached) return
        try {
          controller.enqueue(encoder.encode(JSON.stringify(frame) + '\n'))
        } catch {
          attached = false
        }
      }
      send({ type: 'run', id: run.id })

      runPromise = executeCopilotRun(db, { ...run, status: 'running' }, {
        attached: send,
        signal: abort.signal,
        abortReason: () => abortReason,
        route: '/api/copilot/run',
        layoutDb
      })
        .catch((err) => {
          // Infrastructure failure (a DB write) — the lease expires and the sweep
          // retries from the checkpoint; tell the attached client honestly.
          console.error('[copilot-run] attempt failed', run.id, err)
          send({ type: '__error', code: 'interrupted', message: err instanceof Error ? err.message : String(err) })
        })
        .finally(() => {
          if (!attached) return
          attached = false
          try {
            controller.close()
          } catch {
            /* already closed */
          }
        })
    },
    cancel() {
      // The consumer went away: Stop (which already cancelled the row), a closed tab,
      // or a dead network — indistinguishable here. Keep the attempt alive for a
      // short grace so a nearly-finished turn lands now; otherwise detach it to the
      // sweep with its checkpoint intact. waitUntil keeps the Worker alive for it.
      attached = false
      const p = (async () => {
        if (await runWasCancelled(db, run.id)) {
          abortReason = 'cancel'
          abort.abort()
          await runPromise
          return
        }
        abortReason = 'detach'
        const timer = setTimeout(() => abort.abort(), DETACH_GRACE_MS)
        try {
          await runPromise
        } finally {
          clearTimeout(timer)
        }
        // Belt and braces: an attempt that ended without settling the row (a throw
        // before its own requeue) must not sit 'running' until the lease dies.
        await requeueCopilotRun(db, run.id)
      })()
      event.waitUntil?.(p)
    }
  })
})

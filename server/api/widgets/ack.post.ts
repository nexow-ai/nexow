// "I have durably persisted this build turn."
//
// The second half of a two-phase handoff. The attached run used to mark its job 'done' the
// moment the stream closed — but at that instant the only copy of the result was still in
// the browser, waiting behind the outbox debounce. So there was a window where a completed,
// paid-for build existed nowhere durable AND the sweep would never rescue it, because the
// sweep only scans queued / expired-running jobs. 'done' asserted by the producer means
// nothing; it has to be acknowledged by whoever actually stored the result.
//
// The client calls this once the version and chat turn are committed. If it never does — tab
// closed, crash, offline — the lease simply expires and the sweep re-runs the turn, which is
// safe now that persistBuildResult is idempotent on turnId.

import { serverSupabaseClient } from '#supabase/server'
import { requireUserId } from '../../utils/requestUser'
import type { Database } from '~/types/database.types'

export default defineEventHandler(async (event) => {
  await requireUserId(event)
  const body = await readBody<{ turnId?: unknown, versionId?: unknown }>(event)
  const turnId = typeof body?.turnId === 'string' ? body.turnId.trim() : ''
  if (!turnId || turnId.length > 200) {
    throw createError({ statusCode: 400, statusMessage: 'turnId is required' })
  }
  const versionId =
    typeof body?.versionId === 'string' && body.versionId.length > 0 && body.versionId.length <= 200
      ? body.versionId
      : null

  // Scoped to the caller's own jobs by the RPC's auth.uid() filter; the owner has SELECT
  // only on the table, so the state change goes through the same security-definer pattern
  // as the cancel path.
  const client = await serverSupabaseClient<Database>(event)
  const { data, error } = await client.rpc('ack_widget_build', {
    p_turn_id: turnId,
    p_version_id: versionId
  })
  if (error) {
    // Best-effort: failing to ack only means the sweep may re-run the turn, and that re-run
    // is idempotent. Never surface this to the user, who has their widget already.
    console.warn('[widget-build] ack failed', error.message)
    return { acked: false }
  }
  return { acked: data === true }
})

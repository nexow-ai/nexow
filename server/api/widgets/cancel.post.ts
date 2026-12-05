// Cancel an in-flight widget build turn ON PURPOSE.
//
// WHY THIS ROUTE EXISTS. Pressing Stop aborts the fetch, which cancels the response body,
// which fires the generate route's ReadableStream.cancel(). That handler is shared by three
// completely different events — Stop, tab close, and network loss — and it cannot tell them
// apart, so it requeued the job for the widgets:build sweep. The sweep then re-ran the full
// turn within ~60s and persisted a version plus an assistant reply, while the client had
// already REMOVED both messages from the stored thread (a cancel is not an error). The
// cancelled turn came back with a build attached, and the credit gate was paid twice.
//
// The client therefore has to say "this was deliberate" out of band, before aborting. It
// addresses the turn by its own idempotency key (turnId) because it never learns the job id.
//
// The RPC is security definer and filters on auth.uid(), so a caller can only cancel their
// own turn and no service-role key is needed here.

import { serverSupabaseClient } from '#supabase/server'
import { requireUserId } from '../../utils/requestUser'
import type { Database } from '~/types/database.types'

export default defineEventHandler(async (event) => {
  await requireUserId(event)
  const body = await readBody<{ turnId?: unknown }>(event)
  const turnId = typeof body?.turnId === 'string' ? body.turnId.trim() : ''
  if (!turnId || turnId.length > 200) {
    throw createError({ statusCode: 400, statusMessage: 'turnId is required' })
  }

  const client = await serverSupabaseClient<Database>(event)
  const { data, error } = await client.rpc('cancel_widget_build', { p_turn_id: turnId })
  if (error) {
    // Never fail the user's Stop over bookkeeping: the local abort has already happened and
    // is what they actually see. Worst case the sweep re-runs the turn, which is the old
    // behaviour — and persistBuildResult's turn-id idempotency stops it duplicating anything.
    console.warn('[widget-build] cancel failed', error.message)
    return { cancelled: false }
  }
  return { cancelled: data === true }
})

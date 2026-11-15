// Start a live session on one of the caller's screens, and seat the people they
// picked, in one call.
//
// One call because the UI is one step: choosing who to invite IS going live.
// There is deliberately no "create an empty session, then add people" state —
// that is a mode with nothing in it that someone has to be taught to leave.
//
// This route exists at all because hosting is the paid gate, and the two RPCs it
// wraps (`create_collab_session`, `add_collab_member`) are granted to service_role
// only in 0129. Everything else about a session is client-callable; these two are
// the ones that decide what it costs.

import { serverSupabaseUser } from '#supabase/server'
import { collabSessionLimit } from '~/billing/collabTiers'
import { requireCollabSeat, requireCollabSessionSlot, requireCollabTier } from '~~/server/utils/collabAccess'
import { serviceRoleClient } from '~~/server/utils/supabaseService'

interface Body {
  dashboardId?: string
  workspaceId?: string
  title?: string
  memberIds?: string[]
  allowEdit?: boolean
}

/** Maps a bare RPC error key onto itself, and anything unrecognised onto the
 *  generic one — the client turns these into `collab.errors.*` sentences, so an
 *  unmapped Postgres string must never reach it. */
const KNOWN_ERRORS = new Set([
  'notSignedIn',
  'notAFriend',
  'tooManyMembers',
  'tooManySessions',
  'notOwner',
  'sessionEnded',
  'sessionPaused',
  'alreadyLive'
])

function errorKey(message: string | undefined): string {
  const raw = (message ?? '').trim()
  for (const key of KNOWN_ERRORS) if (raw.includes(key)) return key
  return 'generic'
}

export default defineEventHandler(async (event) => {
  const t0 = Date.now()
  const step = (name: string) => console.log(`[collab-probe] ${name} +${Date.now() - t0}ms`)
  step('enter')
  const user = await serverSupabaseUser(event)
  step('serverSupabaseUser')
  if (!user) throw createError({ statusCode: 401, statusMessage: 'Sign in to collaborate' })

  const { userId, tier } = await requireCollabTier(event, 'host')
  step(`requireCollabTier tier=${tier}`)
  await requireCollabSessionSlot(event, userId, tier)
  step('requireCollabSessionSlot')

  const body = await readBody<Body>(event)
  step('readBody')
  const dashboardId = (body?.dashboardId ?? '').trim()
  const workspaceId = (body?.workspaceId ?? '').trim()
  if (!dashboardId || !workspaceId) {
    throw createError({ statusCode: 400, statusMessage: 'Missing screen' })
  }

  const db = serviceRoleClient()
  const { data: sessionId, error } = await db.rpc('create_limited_collab_session', {
    p_owner: userId,
    p_dashboard: dashboardId,
    p_workspace: workspaceId,
    p_title: (body?.title ?? '').slice(0, 120),
    p_allow_edit: body?.allowEdit !== false,
    p_session_limit: collabSessionLimit(tier)
  })
  step(`create_collab_session id=${String(sessionId)} err=${error?.message ?? 'none'}`)
  if (error || !sessionId) {
    const key = errorKey(error?.message)
    throw createError({
      statusCode: key === 'generic' ? 500 : 400,
      statusMessage: 'Could not start the live session',
      data: { error: key }
    })
  }

  // Seat the initial picks one at a time so one bad id (unfriended since the
  // list loaded, blocked in the meantime) doesn't cost the others their invite.
  // The session is already live either way — the owner can add whoever failed.
  const invited: string[] = []
  const failed: { id: string; error: string }[] = []
  for (const raw of body?.memberIds ?? []) {
    const profileId = String(raw ?? '').trim()
    if (!profileId || profileId === userId) continue
    try {
      await requireCollabSeat(event, sessionId, userId, tier)
    } catch {
      failed.push({ id: profileId, error: 'tooManyMembers' })
      continue
    }
    const { error: addError } = await db.rpc('add_collab_member', {
      p_actor: userId,
      p_session: sessionId,
      p_profile: profileId
    })
    step(`add_collab_member ${profileId} err=${addError?.message ?? 'none'}`)
    if (addError) failed.push({ id: profileId, error: errorKey(addError.message) })
    else invited.push(profileId)
  }

  step(`done invited=${invited.length} failed=${failed.length}`)
  return { id: sessionId, invited, failed }
})

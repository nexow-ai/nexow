// Seat one more collaborator on an existing live session.
//
// Separate from the create route for the same reason it exists at all: the seat
// count is graded by plan, and `add_collab_member` is service-role only (0129)
// precisely so this check cannot be walked around by calling PostgREST directly.
//
// Ownership is verified twice, deliberately: here, so the seat is counted against
// the right account's plan, and again inside the RPC, so the rule survives a
// future caller that forgets.

import { serverSupabaseUser } from '#supabase/server'
import { requireCollabSeat, requireCollabTier } from '~~/server/utils/collabAccess'
import { serviceRoleClient } from '~~/server/utils/supabaseService'

interface Body {
  sessionId?: string
  profileId?: string
}

const KNOWN_ERRORS = new Set([
  'notSignedIn',
  'notAFriend',
  'tooManyMembers',
  'notOwner',
  'sessionEnded',
  'sessionPaused'
])

function errorKey(message: string | undefined): string {
  const raw = (message ?? '').trim()
  for (const key of KNOWN_ERRORS) if (raw.includes(key)) return key
  return 'generic'
}

export default defineEventHandler(async (event) => {
  const user = await serverSupabaseUser(event)
  if (!user) throw createError({ statusCode: 401, statusMessage: 'Sign in to collaborate' })

  const { userId, tier } = await requireCollabTier(event, 'host')

  const body = await readBody<Body>(event)
  const sessionId = (body?.sessionId ?? '').trim()
  const profileId = (body?.profileId ?? '').trim()
  if (!sessionId || !profileId) throw createError({ statusCode: 400, statusMessage: 'Missing session or person' })

  const db = serviceRoleClient()
  const { data: session } = await db
    .from('screen_collab_sessions')
    .select('owner_id, status')
    .eq('id', sessionId)
    .maybeSingle()
  if (!session) throw createError({ statusCode: 404, statusMessage: 'No such live session' })
  // The seat is charged to the OWNER's plan, so a non-owner asking is refused
  // here rather than being silently counted against someone else's allowance.
  if (session.owner_id !== userId) {
    throw createError({ statusCode: 403, statusMessage: 'Not your screen', data: { error: 'notOwner' } })
  }

  await requireCollabSeat(event, sessionId, userId, tier)

  const { error } = await db.rpc('add_collab_member', {
    p_actor: userId,
    p_session: sessionId,
    p_profile: profileId
  })
  if (error) {
    const key = errorKey(error.message)
    throw createError({
      statusCode: key === 'generic' ? 500 : 400,
      statusMessage: 'Could not add that person',
      data: { error: key }
    })
  }

  return { ok: true }
})

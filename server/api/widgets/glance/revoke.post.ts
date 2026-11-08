// POST /api/widgets/glance/revoke — retire a glance token (X-Glance-Token).
// Called by the app on sign-out, when the session may already be gone: the
// token is its own proof, and revoking it is all it can do here.

import { serviceRoleClient } from '~~/server/utils/supabaseService'
import { requireGlanceFeedToken, revokeGlanceFeedToken } from '~~/server/utils/glanceFeed'

export default defineEventHandler(async (event) => {
  const token = requireGlanceFeedToken(event)
  const revoked = await revokeGlanceFeedToken(serviceRoleClient(), token)
  return { ok: true, revoked }
})

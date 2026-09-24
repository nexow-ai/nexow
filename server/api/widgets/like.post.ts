// "Went well" — a lightweight positive signal on one widget-chat build turn
// (server/api/widgets/like.post.ts, see supabase/migrations/0126).
//
// One click, no free text: the session stamps liker_id, the body only carries
// which turn/version it's for. A second like for the same version — a reload
// that lost the client's session-only "already liked" state, or another device —
// hits the table's unique constraint (liker_id, version_id); that is treated as
// an idempotent success here, not an error, so the client never has to ask
// "have I already liked this?" before it can render its checked state.

import { serverSupabaseUser } from '#supabase/server'
import { authUserId } from '../../utils/authUserId'
import { serviceRoleClient } from '../../utils/supabaseService'
import { validateWidgetLikeBody } from '../../utils/requestGuards'

interface LikeBody {
  widgetId?: string
  messageId?: string | null
  turnId?: string | null
  versionId?: string
}

const strOrNull = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v.trim() : null)

export default defineEventHandler(async (event) => {
  const user = await serverSupabaseUser(event)
  if (!user) throw createError({ statusCode: 401, statusMessage: 'Sign in to send feedback' })
  const userId = authUserId(user)

  const body = await readBody<LikeBody>(event)
  const widgetId = strOrNull(body?.widgetId)
  const versionId = strOrNull(body?.versionId)
  if (!widgetId) throw createError({ statusCode: 400, statusMessage: 'Missing widgetId' })
  if (!versionId) throw createError({ statusCode: 400, statusMessage: 'Missing versionId' })

  const violation = validateWidgetLikeBody(body)
  if (violation) throw createError({ statusCode: violation.statusCode, statusMessage: violation.message })

  const supabase = serviceRoleClient()
  const { error } = await supabase
    .from('widget_build_likes')
    .insert({
      liker_id: userId,
      widget_id: widgetId,
      message_id: strOrNull(body?.messageId),
      turn_id: strOrNull(body?.turnId),
      version_id: versionId
    })
  // 23505 = unique_violation — already liked, nothing more to do.
  if (error && error.code !== '23505') {
    throw createError({ statusCode: 500, statusMessage: 'Could not send your feedback' })
  }

  return { ok: true }
})

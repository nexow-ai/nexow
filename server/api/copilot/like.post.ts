// "Went well" — a lightweight positive signal on one Copilot chat turn
// (server/api/copilot/like.post.ts, see supabase/migrations/0130).
//
// One click, no free text: the session stamps liker_id, the body only carries
// which conversation/message it's for. A second like for the same message —
// a reload that lost the client's session-only "already liked" state — hits
// the table's unique constraint (liker_id, message_id); that is treated as an
// idempotent success here, not an error, so the client never has to ask
// "have I already liked this?" before it can render its checked state.

import { serverSupabaseUser } from '#supabase/server'
import { authUserId } from '../../utils/authUserId'
import { serviceRoleClient } from '../../utils/supabaseService'
import { validateCopilotLikeBody } from '../../utils/requestGuards'

interface LikeBody {
  conversationId?: string
  messageId?: string
}

const strOrNull = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v.trim() : null)

export default defineEventHandler(async (event) => {
  const user = await serverSupabaseUser(event)
  if (!user) throw createError({ statusCode: 401, statusMessage: 'Sign in to send feedback' })
  const userId = authUserId(user)

  const body = await readBody<LikeBody>(event)
  const conversationId = strOrNull(body?.conversationId)
  const messageId = strOrNull(body?.messageId)
  if (!conversationId) throw createError({ statusCode: 400, statusMessage: 'Missing conversationId' })
  if (!messageId) throw createError({ statusCode: 400, statusMessage: 'Missing messageId' })

  const violation = validateCopilotLikeBody(body)
  if (violation) throw createError({ statusCode: violation.statusCode, statusMessage: violation.message })

  const supabase = serviceRoleClient()
  const { error } = await supabase
    .from('copilot_turn_likes')
    .insert({
      liker_id: userId,
      conversation_id: conversationId,
      message_id: messageId
    })
  // 23505 = unique_violation — already liked, nothing more to do.
  if (error && error.code !== '23505') {
    throw createError({ statusCode: 500, statusMessage: 'Could not send your feedback' })
  }

  return { ok: true }
})

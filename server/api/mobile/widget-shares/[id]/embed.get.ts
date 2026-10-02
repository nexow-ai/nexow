import { createError, getRouterParam, setResponseHeader } from 'h3'
import type { SupabaseClient } from '@supabase/supabase-js'
import { requireBearerToken, userIdFromBearerToken } from '~~/server/utils/widgetEmbed'
import { assertSafeShareId, readWidgetShareEmbed } from '~~/server/utils/widgetShareEmbed'
import { serviceRoleClient } from '~~/server/utils/supabaseService'

// The snapshot a private widget share carries, for /embed/ws/<id> — what the
// mobile app runs when a share's sender (whose original is gone) or its
// recipient presses "Run". Bearer only, and only for the share's two parties:
// anyone else gets the same 404 as a share that was taken back.
export default defineEventHandler(async (event) => {
  const shareId = assertSafeShareId(getRouterParam(event, 'id') ?? '')
  const token = requireBearerToken(event)
  const userId = await userIdFromBearerToken(token)
  // Untyped: 0156 is newer than the generated database types.
  const db = serviceRoleClient() as unknown as SupabaseClient
  const embed = await readWidgetShareEmbed(db, userId, shareId)
  if (!embed) {
    throw createError({ statusCode: 404, statusMessage: 'Share not found or carries no runnable widget' })
  }
  setResponseHeader(event, 'cache-control', 'no-store')
  return embed
})

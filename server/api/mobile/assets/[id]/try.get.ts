import { createError, getRouterParam } from 'h3'
import { assertSafePostId, readAssetTryEmbed } from '~~/server/utils/postEmbed'

// A store listing's widget, for /embed/try/<asset> — the phone store's "Try". The
// listing's public preview through the caller's RLS (Bearer or cookie, or none): a
// free listing answers anonymously, a priced one only to whoever bought it. Nothing
// is installed or counted; the page runs it under a throwaway widget id.
export default defineEventHandler(async (event) => {
  const assetId = assertSafePostId(getRouterParam(event, 'id') ?? '')
  const embed = await readAssetTryEmbed(event, assetId)
  if (!embed) {
    throw createError({ statusCode: 404, statusMessage: 'Listing not found or carries no runnable widget' })
  }
  return embed
})

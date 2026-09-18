import { createError, getRouterParam } from 'h3'
import { assertSafePostId, readPostEmbed } from '~~/server/utils/postEmbed'

// The widget attached to a community post, for /embed/p/<id>. Public posts
// answer anonymously; a restricted one needs the caller's session (Bearer or
// cookie) and resolves through RLS, exactly like the /p/<id> permalink.
export default defineEventHandler(async (event) => {
  const postId = assertSafePostId(getRouterParam(event, 'id') ?? '')
  const embed = await readPostEmbed(event, postId)
  if (!embed) {
    throw createError({ statusCode: 404, statusMessage: 'Post not found or carries no runnable widget' })
  }
  return embed
})

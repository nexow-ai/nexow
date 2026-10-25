import { createError, getRouterParam } from 'h3'
import { assertSafePostId, readCommentEmbed } from '~~/server/utils/postEmbed'

// The widget a comment answered with (0174), for /embed/c/<id>. The comment is
// read through the caller's own RLS (Bearer or cookie), which follows its post's
// visibility: a comment on a public post runs anonymously, one on a restricted
// post needs a reader who may see that post.
export default defineEventHandler(async (event) => {
  const commentId = assertSafePostId(getRouterParam(event, 'id') ?? '')
  const embed = await readCommentEmbed(event, commentId)
  if (!embed) {
    throw createError({ statusCode: 404, statusMessage: 'Comment not found or carries no runnable widget' })
  }
  return embed
})

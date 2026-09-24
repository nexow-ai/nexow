// Resolve a shared URL into a board-link preview (title/thumbnail/author).
// Auth-gated: it makes the server fetch an arbitrary URL on the caller's
// behalf, which is not something anonymous traffic gets to do. The SSRF gate
// lives in resolveLinkPreview (shared with the web-embed service).
import { createError, defineEventHandler, readBody, setResponseHeader } from 'h3'
import { serverSupabaseUser } from '#supabase/server'
import { resolveLinkPreview } from '../../utils/linkPreview'

interface Body {
  url?: string
}

export default defineEventHandler(async (event) => {
  const user = await serverSupabaseUser(event)
  if (!user) throw createError({ statusCode: 401, statusMessage: 'Sign in to save links' })

  const body = await readBody<Body>(event)
  setResponseHeader(event, 'cache-control', 'no-store')
  try {
    return await resolveLinkPreview(body?.url)
  } catch (err) {
    throw createError({
      statusCode: 400,
      statusMessage: err instanceof Error ? err.message : 'Could not read that link'
    })
  }
})

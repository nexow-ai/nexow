import { createError, defineEventHandler, readBody, setResponseHeader } from 'h3'
import { serverSupabaseUser } from '#supabase/server'
import { fetchServerEmbed } from '../../../utils/webEmbeds'

interface Body {
  url?: string
}

export default defineEventHandler(async (event) => {
  const user = await serverSupabaseUser(event)
  if (!user) throw createError({ statusCode: 401, statusMessage: 'Sign in to use server service' })

  const body = await readBody<Body>(event)
  setResponseHeader(event, 'cache-control', 'no-store')
  try {
    return await fetchServerEmbed(body?.url)
  } catch (err) {
    throw createError({
      statusCode: 400,
      statusMessage: err instanceof Error ? err.message : 'Server preview failed'
    })
  }
})

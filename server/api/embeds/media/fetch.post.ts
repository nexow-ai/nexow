// Download a public image / video / PDF so the app can store it as a widget file.
// Used by Copilot's add_content tool (and anything else that has a URL, not a File).
//
// Signed-in only (egress to arbitrary public HTTPS on the caller's behalf) and under the
// `embed` guard scope: 60 requests a minute per client, 8 KB body (just a URL). It does
// NOT consult the plan — attaching a picture isn't a paid rung.
//
// Returns the raw bytes with the format the BYTES are (never the upstream's claim) and a
// safe file name in headers. All SSRF / size / format rules: ../../../utils/mediaFetch.

import { createError, defineEventHandler, readBody, setResponseHeader } from 'h3'
import { serverSupabaseUser } from '#supabase/server'
import { OpenHttpError } from '../../../utils/openHttp'
import { fetchMedia } from '../../../utils/mediaFetch'

interface Body { url?: unknown }

export default defineEventHandler(async (event) => {
  const user = await serverSupabaseUser(event)
  if (!user) throw createError({ statusCode: 401, statusMessage: 'Sign in to add files' })

  const body = await readBody<Body>(event)
  const url = typeof body?.url === 'string' ? body.url.trim() : ''
  if (!url) throw createError({ statusCode: 400, statusMessage: 'A url is required' })
  if (url.length > 2000) throw createError({ statusCode: 414, statusMessage: 'That URL is too long' })

  try {
    const media = await fetchMedia(url)
    setResponseHeader(event, 'content-type', media.mime)
    setResponseHeader(event, 'cache-control', 'no-store')
    setResponseHeader(event, 'x-content-type-options', 'nosniff')
    // The bytes are data for the app to store, never a document to render here.
    setResponseHeader(event, 'content-security-policy', "default-src 'none'; sandbox")
    setResponseHeader(event, 'x-nexow-media-name', encodeURIComponent(media.name))
    setResponseHeader(event, 'x-nexow-media-ext', media.ext)
    setResponseHeader(event, 'x-nexow-media-kind', media.kind)
    setResponseHeader(event, 'access-control-expose-headers', 'x-nexow-media-name, x-nexow-media-ext, x-nexow-media-kind')
    return new Response(media.bytes as BodyInit, { headers: { 'content-type': media.mime } })
  } catch (err) {
    if (err instanceof OpenHttpError) throw createError({ statusCode: err.statusCode, statusMessage: err.message })
    throw createError({ statusCode: 502, statusMessage: 'The download failed' })
  }
})

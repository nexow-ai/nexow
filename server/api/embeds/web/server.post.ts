// Rung 2 of the web-embed ladder: we fetch the page ourselves, strip everything
// that executes, and hand back static HTML for an srcdoc iframe. Enough to read a
// site that refuses to be framed; not enough to use one.
//
// Paid-plan gated, Lite and up (server/utils/webEmbedAccess.ts) — it spends a
// server fetch on an arbitrary third-party URL, so it is not something an unpaid
// account gets to point wherever it likes. The client only reaches for it once the
// cloud browser has failed: it is the last thing a blocked page can show.

import { createError, defineEventHandler, readBody, setResponseHeader } from 'h3'
import { fetchServerEmbed } from '../../../utils/webEmbeds'
import { requireWebEmbedTier } from '../../../utils/webEmbedAccess'

interface Body {
  url?: string
}

export default defineEventHandler(async (event) => {
  await requireWebEmbedTier(event, 'serverPreview')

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

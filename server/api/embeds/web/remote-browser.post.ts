// Rung 3 of the web-embed ladder: a real browser, running at the provider,
// streamed into an iframe. The only rung that can show a site which refuses both
// framing and script-free rendering.
//
// Sponsor-gated because it costs money per browser-hour and the provider plan
// caps concurrent sessions — see server/utils/webEmbedAccess.ts. A caller with
// their own Browserbase key still passes through the same gate: the key decides
// who pays, not who is allowed.

import { createError, defineEventHandler, readBody, setResponseHeader } from 'h3'
import { startRemoteBrowserEmbed } from '../../../utils/webEmbeds'
import { remoteBrowserConfig, requireWebEmbedTier } from '../../../utils/webEmbedAccess'

interface Body {
  url?: string
  viewport?: {
    width?: number
    height?: number
  }
  browserbase?: {
    apiKey?: string
    projectId?: string
  }
}

export default defineEventHandler(async (event) => {
  await requireWebEmbedTier(event, 'remoteBrowser')

  const body = await readBody<Body>(event)
  setResponseHeader(event, 'cache-control', 'no-store')
  try {
    return await startRemoteBrowserEmbed(body?.url, remoteBrowserConfig(event, body))
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Remote browser failed'
    throw createError({
      statusCode: message === 'Remote browser is not configured' ? 503 : 400,
      statusMessage: message
    })
  }
})

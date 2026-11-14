// Rung 3 of the web-embed ladder: a real browser, running at the provider,
// streamed into an iframe. The only rung that can show a site which refuses both
// framing and script-free rendering.
//
// Paid-plan gated (Lite and up) because it costs money per browser-hour — see
// server/utils/webEmbedAccess.ts. A caller with their own Browserbase key still
// passes through the same gate: the key decides who pays, not who is allowed.
//
// With a `widgetId`, the session runs in that widget's own Browserbase context (its
// cookies and logins, kept between sessions), reopens on the page it was last on,
// and starts on the residential proxy for a site known to need it — all looked up
// server-side, never taken from the body (server/utils/webBrowserMemory.ts).

import { createError, defineEventHandler, readBody, setResponseHeader } from 'h3'
import { normalizeWebEmbedUrl } from '../../../utils/webEmbeds'
import { callerBrowserbaseKey, remoteBrowserConfig, requireWebEmbedTier } from '../../../utils/webEmbedAccess'
import { normalizeWidgetKey, startRememberedRemoteBrowser } from '../../../utils/webBrowserMemory'

interface Body {
  url?: string
  /** The widget the browser belongs to. Optional: without it the session forgets. */
  widgetId?: string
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
  const { userId } = await requireWebEmbedTier(event, 'remoteBrowser')

  const body = await readBody<Body>(event)
  setResponseHeader(event, 'cache-control', 'no-store')
  try {
    // The URL gate runs first, before any memory is read or any socket opens.
    const url = normalizeWebEmbedUrl(body?.url)
    return await startRememberedRemoteBrowser({
      userId,
      url,
      widgetId: normalizeWidgetKey(body?.widgetId),
      config: remoteBrowserConfig(event, body),
      ownKey: callerBrowserbaseKey(body)
    })
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Remote browser failed'
    throw createError({
      statusCode: message === 'Remote browser is not configured' ? 503 : 400,
      statusMessage: message
    })
  }
})

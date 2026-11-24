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
import { BrowserbaseRefusedError, normalizeWebEmbedUrl } from '../../../utils/webEmbeds'
import { callerBrowserbaseKey, remoteBrowserConfig, requireWebEmbedTier } from '../../../utils/webEmbedAccess'
import { normalizeWidgetKey, startRememberedRemoteBrowser } from '../../../utils/webBrowserMemory'

interface Body {
  url?: string
  /** The widget the browser belongs to. Optional: without it the session forgets. */
  widgetId?: string
  /** The widget this one was opened from (a link's new tab): shares its sign-ins. */
  parentWidgetId?: string
  /** Show this widget in the caller's running session (another widget's browser):
   *  on the tab named, or a new tab. Owner-checked; an ended session opens fresh. */
  join?: { sessionId?: string, pageId?: string }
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
      parentWidgetId: normalizeWidgetKey(body?.parentWidgetId),
      join: typeof body?.join?.sessionId === 'string'
        ? { sessionId: body.join.sessionId, ...(normalizeWidgetKey(body.join.pageId) ? { pageId: body.join.pageId!.trim() } : {}) }
        : null,
      config: remoteBrowserConfig(event, body),
      ownKey: callerBrowserbaseKey(body)
    })
  } catch (err) {
    // Browserbase said no: its quota is spent or every concurrent browser is taken
    // (402/429) — a wait fixes that, so say so — or something else of its own.
    // Never its words: they name the platform's account and plan.
    if (err instanceof BrowserbaseRefusedError) {
      const busy = err.status === 402 || err.status === 429
      throw createError({
        statusCode: busy ? 429 : 502,
        statusMessage: busy ? 'The cloud browser is at capacity — try again in a minute' : 'The cloud browser could not start'
      })
    }
    const message = err instanceof Error ? err.message : 'Remote browser failed'
    throw createError({
      statusCode: message === 'Remote browser is not configured' ? 503 : 400,
      statusMessage: message
    })
  }
})

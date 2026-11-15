// Hand a remote browser back.
//
// The counterpart to remote-browser.post.ts. A Browserbase session is billed by
// the hour, so a widget that opened one and then closed must not leave a real
// Chrome idling until its `timeout` fires. The client calls this on teardown and
// whenever the widget is pointed at a different URL.
//
// With a `widgetId`, the page the session is on is noted first, so the widget
// reopens there next time; the session's context (cookies, logins) is saved by
// Browserbase itself as the session closes.
//
// Best-effort by contract: it always answers 200 with whether the provider actually
// confirmed the release. A failed hang-up is not something the user can act on, the
// session timeout is the backstop, and turning teardown into an error path would
// only produce noise while a widget is being destroyed. The one thing it does still
// refuse is a session id that isn't one — the id is interpolated into a provider URL.

import { defineEventHandler, readBody, setResponseHeader } from 'h3'
import { callerBrowserbaseKey, remoteBrowserConfig, requireWebEmbedTier } from '../../../utils/webEmbedAccess'
import { normalizeWidgetKey, releaseRememberedRemoteBrowser } from '../../../utils/webBrowserMemory'

interface Body {
  sessionId?: string
  widgetId?: string
  browserbase?: {
    apiKey?: string
    projectId?: string
  }
}

export default defineEventHandler(async (event): Promise<{ released: boolean }> => {
  const { userId } = await requireWebEmbedTier(event, 'remoteBrowser')

  const body = await readBody<Body>(event)
  setResponseHeader(event, 'cache-control', 'no-store')
  try {
    return {
      released: await releaseRememberedRemoteBrowser({
        userId,
        sessionId: body?.sessionId,
        widgetId: normalizeWidgetKey(body?.widgetId),
        config: remoteBrowserConfig(event, body),
        ownKey: callerBrowserbaseKey(body)
      })
    }
  } catch {
    return { released: false }
  }
})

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
//
// Sign-in only, no plan: releasing spends nothing, and a lapsed (or misread) plan must
// not leave a browser billing until its timeout. And only the caller's own session —
// a session id is not a secret, and the release notes the page it is on into the
// caller's memory.

import { defineEventHandler, readBody, setResponseHeader } from 'h3'
import { callerBrowserbaseKey, remoteBrowserConfig, requireEmbedUser } from '../../../utils/webEmbedAccess'
import { normalizeWidgetKey, releaseRememberedRemoteBrowser } from '../../../utils/webBrowserMemory'
import { forgetDriveHandle, readOwnedSession } from '../../../utils/webBrowserDriver'

interface Body {
  sessionId?: string
  widgetId?: string
  /** Every widget the session showed, and its tab — each notes its own last page. */
  pages?: Array<{ widgetId?: string, pageId?: string }>
  browserbase?: {
    apiKey?: string
    projectId?: string
  }
}

export default defineEventHandler(async (event): Promise<{ released: boolean }> => {
  const userId = await requireEmbedUser(event)

  const body = await readBody<Body>(event)
  setResponseHeader(event, 'cache-control', 'no-store')
  try {
    const config = remoteBrowserConfig(event, body)
    const { sessionId } = await readOwnedSession(body?.sessionId, config, userId)
    const released = await releaseRememberedRemoteBrowser({
      userId,
      sessionId,
      widgetId: normalizeWidgetKey(body?.widgetId),
      pages: (Array.isArray(body?.pages) ? body.pages : []).slice(0, 20).flatMap((p) => {
        const widgetId = normalizeWidgetKey(p?.widgetId)
        const pageId = normalizeWidgetKey(p?.pageId)
        return widgetId && pageId ? [{ widgetId, pageId }] : []
      }),
      config,
      ownKey: callerBrowserbaseKey(body)
    })
    forgetDriveHandle(sessionId)
    return { released }
  } catch {
    return { released: false }
  }
})

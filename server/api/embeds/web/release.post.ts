// Hand a remote browser back.
//
// The counterpart to remote-browser.post.ts. A Browserbase session is billed by
// the hour and the plan caps how many run at once, so a widget that opened one
// and then closed must not leave a real Chrome idling until its `timeout` fires.
// The client calls this on teardown and whenever the widget is pointed at a
// different URL.
//
// Best-effort by contract: it always answers 200 with whether the provider actually
// confirmed the release. A failed hang-up is not something the user can act on, the
// session timeout is the backstop, and turning teardown into an error path would
// only produce noise while a widget is being destroyed. The one thing it does still
// refuse is a session id that isn't one — the id is interpolated into a provider URL.

import { defineEventHandler, readBody, setResponseHeader } from 'h3'
import { releaseRemoteBrowser } from '../../../utils/webEmbeds'
import { remoteBrowserConfig, requireWebEmbedTier } from '../../../utils/webEmbedAccess'

interface Body {
  sessionId?: string
  browserbase?: {
    apiKey?: string
    projectId?: string
  }
}

export default defineEventHandler(async (event): Promise<{ released: boolean }> => {
  await requireWebEmbedTier(event, 'remoteBrowser')

  const body = await readBody<Body>(event)
  setResponseHeader(event, 'cache-control', 'no-store')
  try {
    return { released: await releaseRemoteBrowser(body?.sessionId, remoteBrowserConfig(event, body)) }
  } catch {
    return { released: false }
  }
})

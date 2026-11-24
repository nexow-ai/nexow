// The tabs of the caller's running cloud browser, each with its own live view.
//
// A link that opens a new tab inside a web widget becomes a widget of its own on the
// same browser: the widget whose live view has focus polls this while it does, and a
// tab it has not seen is placed beside it (MediaEmbed). Owner-checked like every route
// that takes a session id; the owner is remembered per isolate so a poll every few
// seconds costs one provider call, not two.
//
//   { sessionId } → { pages: [{ id, url, title, viewerUrl }] }   410 once the session ended

import { createError, defineEventHandler, readBody, setResponseHeader } from 'h3'
import { remoteBrowserConfig, requireEmbedUser } from '../../../utils/webEmbedAccess'
import { browserbasePages, type RemoteBrowserPageInfo } from '../../../utils/webEmbeds'
import { DriveError, readOwnedSession } from '../../../utils/webBrowserDriver'

interface Body {
  sessionId?: string
  browserbase?: { apiKey?: string, projectId?: string }
}

/** sessionId → the account it was checked to belong to. */
const owners = new Map<string, string>()

export default defineEventHandler(async (event): Promise<{ pages: RemoteBrowserPageInfo[] }> => {
  const userId = await requireEmbedUser(event)
  const body = await readBody<Body>(event)
  setResponseHeader(event, 'cache-control', 'no-store')
  const config = remoteBrowserConfig(event, body)
  const sessionId = typeof body?.sessionId === 'string' ? body.sessionId.trim() : ''
  try {
    if (owners.get(sessionId) !== userId) {
      await readOwnedSession(sessionId, config, userId)
      owners.set(sessionId, userId)
      if (owners.size > 500) owners.delete(owners.keys().next().value!)
    }
    return { pages: await browserbasePages(sessionId, config.browserbaseApiKey ?? '') }
  } catch (err) {
    if (err instanceof DriveError) throw createError({ statusCode: err.statusCode, statusMessage: err.message })
    // The debug view of a session that has ended is gone with it.
    owners.delete(sessionId)
    throw createError({ statusCode: 410, statusMessage: 'That browser session has ended' })
  }
})

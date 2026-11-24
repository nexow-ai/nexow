// The web-session history: every cloud browser the caller's website widgets have had —
// open ones and closed ones — for the "Insert website" form to list, reopen and forget.
//
//   { op: 'list' }                       → { sessions: BrowserHistoryEntry[] }
//   { op: 'reopen', from, to }           → { moved: boolean }   hand `from`'s browser
//                                          (its sign-ins, its last page) to widget `to`
//   { op: 'forget', widgetId }           → { forgotten: boolean } drop it, and its sign-ins
//                                          at Browserbase when nothing else runs in them
//
// A POST, not a GET: the caller's own Browserbase key rides in the body like on every
// other embed route, and decides which history (theirs or the platform's) is meant.
// Sign-in only, no plan: nothing here opens a browser — reopening one goes through the
// remote-browser route and its gate. Context ids never leave the server.

import { createError, defineEventHandler, readBody, setResponseHeader } from 'h3'
import { callerBrowserbaseKey, remoteBrowserConfig, requireEmbedUser } from '../../../utils/webEmbedAccess'
import {
  forgetBrowserMemory,
  listBrowserMemory,
  moveBrowserMemory,
  normalizeWidgetKey
} from '../../../utils/webBrowserMemory'

interface Body {
  op?: string
  from?: string
  to?: string
  widgetId?: string
  browserbase?: { apiKey?: string, projectId?: string }
}

function widgetKey(raw: unknown): string {
  const key = normalizeWidgetKey(raw)
  if (!key) throw createError({ statusCode: 400, statusMessage: 'Invalid widget id' })
  return key
}

export default defineEventHandler(async (event) => {
  const userId = await requireEmbedUser(event)
  const body = await readBody<Body>(event)
  setResponseHeader(event, 'cache-control', 'no-store')
  const scope = callerBrowserbaseKey(body) ? 'own' : 'platform'

  switch (body?.op) {
    case 'list':
      return { sessions: await listBrowserMemory(userId, scope) }
    case 'reopen':
      return { moved: await moveBrowserMemory(userId, scope, widgetKey(body.from), widgetKey(body.to)) }
    case 'forget':
      return {
        forgotten: await forgetBrowserMemory(
          userId,
          scope,
          widgetKey(body.widgetId),
          remoteBrowserConfig(event, body).browserbaseApiKey ?? ''
        )
      }
    default:
      throw createError({ statusCode: 400, statusMessage: 'Unknown operation' })
  }
})

// Drive a widget's open cloud browser: navigate, back / forward / reload, read the page,
// click, type, scroll, screenshot. Used by the Copilot's web_widget tool (and so by
// Kwami); see server/utils/webBrowserDriver.ts for the safety rules this enforces.
//
// Same gate as opening the browser (Lite and up: it is the same metered Chrome), under
// the `embed` guard scope. The session must be the CALLER's — checked against the owner
// stamped on it when it was opened. A caller with their own Browserbase key passes it
// exactly as they did to open the session; the key decides which Browserbase account is
// asked, never who may drive.

import { createError, defineEventHandler, readBody, setResponseHeader } from 'h3'
import { remoteBrowserConfig, requireWebEmbedTier } from '../../../utils/webEmbedAccess'
import { DRIVE_OPS, DriveError, attachOwnedSession, forgetDriveHandle, runDriveAction, switchToPage, type DriveAction, type DriveOp, type DriveResult } from '../../../utils/webBrowserDriver'

interface Body {
  sessionId?: string
  /** The tab to act on — a session can hold several (a link's new tab is a widget). */
  pageId?: string
  action?: Partial<DriveAction>
  browserbase?: { apiKey?: string, projectId?: string }
}

export default defineEventHandler(async (event): Promise<DriveResult> => {
  const { userId } = await requireWebEmbedTier(event, 'remoteBrowser')
  const body = await readBody<Body>(event)
  setResponseHeader(event, 'cache-control', 'no-store')

  const a = body?.action
  const op = a?.op
  if (!op || !(DRIVE_OPS as readonly string[]).includes(op)) {
    throw createError({ statusCode: 400, statusMessage: `action.op must be one of ${DRIVE_OPS.join(', ')}` })
  }
  const action: DriveAction = {
    op: op as DriveOp,
    ...(typeof a.url === 'string' ? { url: a.url.slice(0, 2000) } : {}),
    ...(typeof a.index === 'number' ? { index: a.index } : {}),
    ...(typeof a.text === 'string' ? { text: a.text.slice(0, 2000) } : {}),
    ...(typeof a.submit === 'boolean' ? { submit: a.submit } : {}),
    ...(typeof a.dir === 'string' ? { dir: a.dir.slice(0, 10) } : {}),
    ...(a.confirmed === true ? { confirmed: true } : {})
  }

  let sessionId = ''
  try {
    const session = await attachOwnedSession(body?.sessionId, remoteBrowserConfig(event, body), userId)
    sessionId = session.sessionId
    if (typeof body?.pageId === 'string' && body.pageId.trim()) await switchToPage(session.wd, body.pageId.trim())
    return await runDriveAction(session.wd, action)
  } catch (err) {
    if (err instanceof DriveError) {
      // An ended session's handle is dead; any other refusal leaves it good.
      if (sessionId && err.statusCode === 410) forgetDriveHandle(sessionId)
      throw createError({ statusCode: err.statusCode, statusMessage: err.message })
    }
    // Not ours to explain: the provider may no longer know the cached WebDriver handle,
    // so drop it and let the next call make a fresh one.
    if (sessionId) forgetDriveHandle(sessionId)
    throw createError({ statusCode: 502, statusMessage: err instanceof Error ? err.message : 'The cloud browser did not answer' })
  }
})

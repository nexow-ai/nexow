// Gmail proxy for the Fast Connector. No credential in the body: the caller's Nexow
// session identifies the owner and the server holds their (encrypted) Google tokens —
// see server/utils/googleOAuth.ts. Operates on the user's own mailbox only.
//
// `reply` SENDS mail from the user's account, inside an existing thread only (see
// replyInMailThread). Like calendar writes it is not exposed to widgets — callers are
// the signed-in owner's host UI / Copilot behind its confirmation gate.

import { getMailThread, gmailId, listMailThreads, replyInMailThread } from '../../utils/gmail'
import { requireGoogleUser } from '../../utils/googleOAuth'

interface Body {
  op?: unknown
  q?: unknown
  limit?: unknown
  pageToken?: unknown
  id?: unknown
  text?: unknown
  cc?: unknown
}

export default defineEventHandler(async (event) => {
  setHeader(event, 'cache-control', 'private, no-store')
  const userId = await requireGoogleUser(event)
  const b = ((await readBody<Body>(event)) ?? {}) as Body

  switch (b.op) {
    case 'list': {
      if (b.q != null && (typeof b.q !== 'string' || b.q.length > 500)) throw createError({ statusCode: 400, statusMessage: 'Invalid query' })
      const limit = b.limit == null ? undefined : Number(b.limit)
      if (limit != null && (!Number.isInteger(limit) || limit < 1 || limit > 50)) throw createError({ statusCode: 400, statusMessage: 'Invalid limit' })
      if (b.pageToken != null && (typeof b.pageToken !== 'string' || b.pageToken.length > 512)) throw createError({ statusCode: 400, statusMessage: 'Invalid page token' })
      return listMailThreads(event, userId, { q: b.q as string | undefined, limit, pageToken: b.pageToken as string | undefined })
    }
    case 'thread':
      return { messages: await getMailThread(event, userId, gmailId(b.id)) }
    case 'reply':
      return replyInMailThread(event, userId, gmailId(b.id), {
        text: b.text as string,
        cc: Array.isArray(b.cc) ? (b.cc as string[]) : undefined
      })
    default:
      throw createError({ statusCode: 400, statusMessage: 'Unknown op' })
  }
})

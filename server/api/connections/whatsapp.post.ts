// WhatsApp (QR link) proxy for the Fast Connector. No credential in the body: the caller's
// Nexow session identifies the owner. Link/send operations go to the socket worker
// (workers/whatsapp); chat and message READS come straight from the database.
//
// `send` writes a real WhatsApp message from the user's number, into an EXISTING chat only
// (the worker refuses unknown chats). Like mail/calendar writes it is not exposed to widgets:
// the caller is the signed-in owner's host UI / Copilot behind its confirmation gate.
//
// UNOFFICIAL protocol: Meta may limit or block linked numbers. `start` therefore demands an
// explicit { acceptRisk: true }, which the connect form only sends after the user ticks it.

import { requestUserId } from '../../utils/requestUser'
import {
  listWhatsappChats, listWhatsappMessages, viaWhatsappWorker, whatsappChatId, whatsappLink,
  type WhatsappLinkStatus
} from '../../utils/whatsappLink'

interface Body {
  op?: unknown
  acceptRisk?: unknown
  q?: unknown
  limit?: unknown
  waId?: unknown
  before?: unknown
  text?: unknown
}

interface WorkerState { status: WhatsappLinkStatus; qr: string | null }

function limitOf(value: unknown, max: number): number | undefined {
  if (value == null) return undefined
  const n = Number(value)
  if (!Number.isInteger(n) || n < 1 || n > max) throw createError({ statusCode: 400, statusMessage: 'Invalid limit' })
  return n
}

export default defineEventHandler(async (event) => {
  setHeader(event, 'cache-control', 'private, no-store')
  const userId = await requestUserId(event)
  if (!userId) throw createError({ statusCode: 401, statusMessage: 'Sign in to link WhatsApp' })
  const b = ((await readBody<Body>(event)) ?? {}) as Body

  switch (b.op) {
    case 'status': {
      const state = await viaWhatsappWorker<WorkerState>(event, 'status', { userId })
      return { ...state, ...(await whatsappLink(userId)) }
    }
    case 'start': {
      if (b.acceptRisk !== true) {
        throw createError({ statusCode: 400, statusMessage: 'Accept the risk of linking an unofficial WhatsApp Web session first' })
      }
      return viaWhatsappWorker<WorkerState>(event, 'start', { userId })
    }
    case 'logout': {
      await viaWhatsappWorker(event, 'logout', { userId })
      return { ok: true }
    }
    case 'chats': {
      if (b.q != null && (typeof b.q !== 'string' || b.q.length > 100)) throw createError({ statusCode: 400, statusMessage: 'Invalid query' })
      return { chats: await listWhatsappChats(userId, limitOf(b.limit, 100), b.q as string | undefined) }
    }
    case 'messages': {
      if (b.before != null && (typeof b.before !== 'string' || Number.isNaN(Date.parse(b.before)))) {
        throw createError({ statusCode: 400, statusMessage: 'Invalid before' })
      }
      return { messages: await listWhatsappMessages(userId, whatsappChatId(b.waId), limitOf(b.limit, 200), b.before as string | undefined) }
    }
    case 'send': {
      const text = typeof b.text === 'string' ? b.text.trim() : ''
      if (!text || text.length > 4000) throw createError({ statusCode: 400, statusMessage: 'Invalid message text' })
      return viaWhatsappWorker<{ wamid: string }>(event, 'send', { userId, waId: whatsappChatId(b.waId), text })
    }
    default:
      throw createError({ statusCode: 400, statusMessage: 'Unknown op' })
  }
})

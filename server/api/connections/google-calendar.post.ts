// Google Calendar proxy for the Fast Connector. Unlike the key-based connectors
// there is no credential in the body: the caller's Nexow session identifies the
// owner and the server holds their (encrypted) Google tokens — see
// server/utils/googleOAuth.ts. Primary calendar only.
//
// Writes (create/update/delete) are real calendar mutations: they are NOT exposed
// to published/spectator widgets (see the data-method gates) — this route simply
// serves the signed-in owner.

import {
  calendarBusy, calendarEventId, createCalendarEvent, deleteCalendarEvent,
  listCalendarEvents, parseCalendarEvent, updateCalendarEvent
} from '../../utils/googleCalendar'
import { requireGoogleUser } from '../../utils/googleOAuth'

const DAY = 86_400_000
const MAX_RANGE_DAYS = 186

interface Body {
  op?: unknown
  from?: unknown
  to?: unknown
  days?: unknown
  limit?: unknown
  id?: unknown
  event?: unknown
}

function window(b: Body): { from: Date; to: Date } {
  const days = b.days == null ? 7 : Number(b.days)
  if (!Number.isInteger(days) || days < 1 || days > MAX_RANGE_DAYS) throw createError({ statusCode: 400, statusMessage: 'Invalid days' })
  let from = new Date(typeof b.from === 'string' ? b.from : '')
  let to = new Date(typeof b.to === 'string' ? b.to : '')
  if (Number.isNaN(from.getTime()) || Number.isNaN(to.getTime())) {
    from = new Date()
    to = new Date(from.getTime() + days * DAY)
  }
  if (to <= from) throw createError({ statusCode: 400, statusMessage: 'Invalid range' })
  if (to.getTime() - from.getTime() > MAX_RANGE_DAYS * DAY) throw createError({ statusCode: 400, statusMessage: 'Range too wide' })
  return { from, to }
}

function limit(b: Body): number | undefined {
  if (b.limit == null) return undefined
  const n = Number(b.limit)
  if (!Number.isInteger(n) || n < 1 || n > 500) throw createError({ statusCode: 400, statusMessage: 'Invalid limit' })
  return n
}

export default defineEventHandler(async (event) => {
  setHeader(event, 'cache-control', 'private, no-store')
  const userId = await requireGoogleUser(event)
  const b = ((await readBody<Body>(event)) ?? {}) as Body

  switch (b.op) {
    case 'list': {
      const { from, to } = window(b)
      return { events: await listCalendarEvents(event, userId, from, to, limit(b)) }
    }
    case 'busy': {
      const { from, to } = window(b)
      return { busy: await calendarBusy(event, userId, from, to) }
    }
    case 'create':
      return { event: await createCalendarEvent(event, userId, parseCalendarEvent(b.event)) }
    case 'update':
      return { event: await updateCalendarEvent(event, userId, calendarEventId(b.id), parseCalendarEvent(b.event)) }
    case 'delete':
      await deleteCalendarEvent(event, userId, calendarEventId(b.id))
      return { ok: true }
    default:
      throw createError({ statusCode: 400, statusMessage: 'Unknown op' })
  }
})

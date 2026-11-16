// Google Calendar proxy for the Fast Connector. Unlike the key-based connectors
// there is no credential in the body: the caller's Nexow session identifies the
// owner and the server holds their (encrypted) Google tokens — see
// server/utils/googleOAuth.ts. Primary calendar only.
//
// Writes (create/update/delete) are real calendar mutations: they are NOT exposed
// to published/spectator widgets (see the data-method gates) — this route simply
// serves the signed-in owner.

import { z } from 'zod'
import {
  calendarBusy, calendarEventId, calendarEventSchema, createCalendarEvent, deleteCalendarEvent,
  listCalendarEvents, updateCalendarEvent
} from '../../utils/googleCalendar'
import { requireGoogleUser } from '../../utils/googleOAuth'

const DAY = 86_400_000
const MAX_RANGE_DAYS = 186

const range = z.object({ from: z.string().optional(), to: z.string().optional(), days: z.number().int().min(1).max(MAX_RANGE_DAYS).optional(), limit: z.number().int().min(1).max(500).optional() })

const bodySchema = z.discriminatedUnion('op', [
  range.extend({ op: z.literal('list') }),
  range.extend({ op: z.literal('busy') }),
  z.object({ op: z.literal('create'), event: calendarEventSchema }),
  z.object({ op: z.literal('update'), id: z.string(), event: calendarEventSchema }),
  z.object({ op: z.literal('delete'), id: z.string() })
])

function window(b: z.infer<typeof range>): { from: Date; to: Date } {
  let from = new Date(b.from ?? '')
  let to = new Date(b.to ?? '')
  if (Number.isNaN(from.getTime()) || Number.isNaN(to.getTime())) {
    from = new Date()
    to = new Date(from.getTime() + (b.days ?? 7) * DAY)
  }
  if (to <= from) throw createError({ statusCode: 400, statusMessage: 'Invalid range' })
  if (to.getTime() - from.getTime() > MAX_RANGE_DAYS * DAY) throw createError({ statusCode: 400, statusMessage: 'Range too wide' })
  return { from, to }
}

export default defineEventHandler(async (event) => {
  setHeader(event, 'cache-control', 'private, no-store')
  const userId = await requireGoogleUser(event)
  const parsed = bodySchema.safeParse(await readBody(event))
  if (!parsed.success) throw createError({ statusCode: 400, statusMessage: parsed.error.issues[0]?.message ?? 'Invalid request' })
  const b = parsed.data

  switch (b.op) {
    case 'list': {
      const { from, to } = window(b)
      return { events: await listCalendarEvents(event, userId, from, to, b.limit) }
    }
    case 'busy': {
      const { from, to } = window(b)
      return { busy: await calendarBusy(event, userId, from, to) }
    }
    case 'create':
      return { event: await createCalendarEvent(event, userId, b.event) }
    case 'update':
      return { event: await updateCalendarEvent(event, userId, calendarEventId(b.id), b.event) }
    case 'delete':
      await deleteCalendarEvent(event, userId, calendarEventId(b.id))
      return { ok: true }
  }
})

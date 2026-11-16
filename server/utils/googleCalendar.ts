// Google Calendar helpers for the Fast Connector: Google <-> Nexow event shape and
// the REST calls (primary calendar only). Pure conversions are unit-tested; the
// network goes through googleFetch (token refresh, 412 on a dead link).
//
// Ported from LexDictum's server/utils/calendar.ts (Google half only).

import * as z from 'zod'
import type { H3Event } from 'h3'
import { googleFetch } from './googleOAuth'

export const CALENDAR_API = 'https://www.googleapis.com/calendar/v3/calendars/primary/events'

export interface GoogleEvent {
  id: string
  summary?: string
  description?: string
  location?: string
  htmlLink?: string
  status?: string
  transparency?: string
  start: { date?: string; dateTime?: string }
  end: { date?: string; dateTime?: string }
}

export interface CalendarEvent {
  id: string
  title: string
  description?: string
  location?: string
  /** ISO datetime (timed) or YYYY-MM-DD (all day). */
  start: string
  /** Exclusive for all-day events (Google's convention). */
  end: string
  allDay: boolean
  url?: string
}

export function toCalendarEvent(e: GoogleEvent): CalendarEvent {
  return {
    id: e.id,
    title: e.summary || '(untitled)',
    description: e.description,
    location: e.location,
    start: e.start.dateTime ?? e.start.date ?? '',
    end: e.end.dateTime ?? e.end.date ?? '',
    allDay: !e.start.dateTime,
    url: e.htmlLink
  }
}

const isDate = (v: string) => z.iso.date().safeParse(v).success
const isDateTime = (v: string) => z.iso.datetime({ offset: true }).safeParse(v).success

/** All-day: start/end are YYYY-MM-DD, end exclusive. Timed: ISO datetimes WITH offset. */
export const calendarEventSchema = z.object({
  title: z.string().trim().min(1).max(500),
  description: z.string().max(8000).optional(),
  location: z.string().max(500).optional(),
  allDay: z.boolean(),
  start: z.string(),
  end: z.string()
}).refine((e) => (e.allDay ? isDate(e.start) && isDate(e.end) : isDateTime(e.start) && isDateTime(e.end)), { message: 'Invalid dates' })
  .refine((e) => Date.parse(e.end) > Date.parse(e.start), { message: 'End must be after start' })

export type CalendarEventInput = z.infer<typeof calendarEventSchema>

export function toGoogleBody({ title, description, location, allDay, start, end }: CalendarEventInput) {
  const key = allDay ? 'date' : 'dateTime'
  return {
    summary: title,
    description: description ?? '',
    location: location ?? '',
    start: { [key]: start },
    end: { [key]: end }
  }
}

/** Google event ids are base32hex-ish; refuse anything that could alter the URL path. */
export function calendarEventId(id: unknown): string {
  if (typeof id !== 'string' || !/^[a-zA-Z0-9_]{1,1024}$/.test(id)) {
    throw createError({ statusCode: 400, statusMessage: 'Invalid event id' })
  }
  return id
}

const eventUrl = (id: string) => `${CALENDAR_API}/${calendarEventId(id)}`

export async function listCalendarEvents(event: H3Event, userId: string, from: Date, to: Date, max = 250) {
  const { items = [] } = await googleFetch<{ items?: GoogleEvent[] }>(event, userId, 'calendar', CALENDAR_API, {
    query: { timeMin: from.toISOString(), timeMax: to.toISOString(), singleEvents: true, orderBy: 'startTime', maxResults: Math.min(max, 500) }
  })
  return items.filter((e) => e.status !== 'cancelled').map(toCalendarEvent)
}

export async function createCalendarEvent(event: H3Event, userId: string, input: CalendarEventInput) {
  return toCalendarEvent(await googleFetch<GoogleEvent>(event, userId, 'calendar', CALENDAR_API, { method: 'POST', body: toGoogleBody(input) }))
}

export async function updateCalendarEvent(event: H3Event, userId: string, id: string, input: CalendarEventInput) {
  return toCalendarEvent(await googleFetch<GoogleEvent>(event, userId, 'calendar', eventUrl(id), { method: 'PATCH', body: toGoogleBody(input) }))
}

export async function deleteCalendarEvent(event: H3Event, userId: string, id: string) {
  await googleFetch(event, userId, 'calendar', eventUrl(id), { method: 'DELETE' })
}

/** Busy intervals in [from, to): confirmed, opaque events only. */
export async function calendarBusy(event: H3Event, userId: string, from: Date, to: Date) {
  const { items = [] } = await googleFetch<{ items?: GoogleEvent[] }>(event, userId, 'calendar', CALENDAR_API, {
    query: { timeMin: from.toISOString(), timeMax: to.toISOString(), singleEvents: true, orderBy: 'startTime', maxResults: 500 }
  })
  return items
    .filter((e) => e.transparency !== 'transparent' && e.status !== 'cancelled')
    .map(toCalendarEvent)
    .map((e) => ({ start: e.start, end: e.end, allDay: e.allDay }))
}

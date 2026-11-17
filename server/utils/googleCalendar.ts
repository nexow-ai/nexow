// Google Calendar helpers for the Fast Connector: Google <-> Nexow event shape and
// the REST calls (primary calendar only). Pure conversions are unit-tested; the
// network goes through googleFetch (token refresh, 412 on a dead link).
//
// Ported from LexDictum's server/utils/calendar.ts (Google half only).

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

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/
// ISO datetime WITH a mandatory UTC offset (Z or +hh:mm) — a bare local time would
// be silently read in the server's zone.
const DATETIME_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/
const isDate = (v: string) => DATE_RE.test(v) && !Number.isNaN(Date.parse(`${v}T00:00:00Z`))
const isDateTime = (v: string) => DATETIME_RE.test(v) && !Number.isNaN(Date.parse(v))

export interface CalendarEventInput {
  title: string
  description?: string
  location?: string
  allDay: boolean
  start: string
  end: string
}

function bad(message: string): never {
  throw createError({ statusCode: 400, statusMessage: message })
}

function optText(v: unknown, field: string, max: number): string | undefined {
  if (v == null || v === '') return undefined
  if (typeof v !== 'string' || v.length > max) bad(`Invalid ${field}`)
  return v
}

/** Validate an event from an untrusted body. All-day: start/end are YYYY-MM-DD, end
 *  exclusive. Timed: ISO datetimes WITH offset. Throws a 400 on anything else. */
export function parseCalendarEvent(raw: unknown): CalendarEventInput {
  if (!raw || typeof raw !== 'object') bad('Missing event')
  const e = raw as Record<string, unknown>
  const title = typeof e.title === 'string' ? e.title.trim() : ''
  if (!title || title.length > 500) bad('Invalid title')
  if (typeof e.allDay !== 'boolean') bad('allDay must be true or false')
  if (typeof e.start !== 'string' || typeof e.end !== 'string') bad('Invalid dates')
  const ok = e.allDay ? isDate(e.start) && isDate(e.end) : isDateTime(e.start) && isDateTime(e.end)
  if (!ok) bad('Invalid dates')
  if (Date.parse(e.end) <= Date.parse(e.start)) bad('End must be after start')
  return {
    title,
    description: optText(e.description, 'description', 8000),
    location: optText(e.location, 'location', 500),
    allDay: e.allDay,
    start: e.start,
    end: e.end
  }
}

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

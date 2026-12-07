// @vitest-environment node
//
// Pure helpers behind the Google Fast Connectors: OAuth guards (return path, scope
// checks) and the Google Calendar <-> Nexow event mapping. No network.

import { describe, it, expect, beforeAll } from 'vitest'
import { createError } from 'h3'

beforeAll(() => {
  ;(globalThis as Record<string, unknown>).createError = createError
})

describe('googleOAuth guards', () => {
  it('safeReturnPath accepts same-origin paths only', async () => {
    const { safeReturnPath } = await import('~~/server/utils/googleOAuth')
    expect(safeReturnPath('/oauth/google?x=1#h')).toBe('/oauth/google?x=1#h')
    expect(safeReturnPath('//evil.com')).toBeNull()
    expect(safeReturnPath('https://evil.com')).toBeNull()
    expect(safeReturnPath('/\t/evil.com')).toBeNull()
    expect(safeReturnPath('/\\evil.com')).toBeNull()
    expect(safeReturnPath('/ok\nnew')).toBeNull()
    expect(safeReturnPath(undefined)).toBeNull()
  })

  it('hasScopes needs EVERY scope of the service (unticked boxes fail)', async () => {
    const { hasScopes, SERVICE_SCOPES } = await import('~~/server/utils/googleOAuth')
    expect(hasScopes(SERVICE_SCOPES.calendar, 'calendar')).toBe(true)
    expect(hasScopes(SERVICE_SCOPES.calendar, 'gmail')).toBe(false)
    expect(hasScopes([SERVICE_SCOPES.gmail[0]!], 'gmail')).toBe(false) // read without send
    expect(hasScopes([...SERVICE_SCOPES.gmail, ...SERVICE_SCOPES.calendar], 'gmail')).toBe(true)
  })

  it('parseService only knows the configured services', async () => {
    const { parseService } = await import('~~/server/utils/googleOAuth')
    expect(parseService('calendar')).toBe('calendar')
    expect(parseService(['gmail'])).toBe('gmail')
    expect(parseService('drive')).toBeNull()
    expect(parseService(undefined)).toBeNull()
  })
})

describe('google calendar mapping', () => {
  it('maps timed and all-day Google events', async () => {
    const { toCalendarEvent } = await import('~~/server/utils/googleCalendar')
    expect(toCalendarEvent({ id: 'a', summary: 'Standup', start: { dateTime: '2026-11-16T09:00:00+01:00' }, end: { dateTime: '2026-11-16T09:15:00+01:00' } }))
      .toMatchObject({ id: 'a', title: 'Standup', allDay: false, start: '2026-11-16T09:00:00+01:00' })
    expect(toCalendarEvent({ id: 'b', start: { date: '2026-11-17' }, end: { date: '2026-11-18' } }))
      .toMatchObject({ title: '(untitled)', allDay: true, start: '2026-11-17', end: '2026-11-18' })
  })

  it('toGoogleBody uses date for all-day and dateTime for timed', async () => {
    const { toGoogleBody } = await import('~~/server/utils/googleCalendar')
    expect(toGoogleBody({ title: 'T', allDay: true, start: '2026-11-17', end: '2026-11-18' }).start).toEqual({ date: '2026-11-17' })
    expect(toGoogleBody({ title: 'T', allDay: false, start: '2026-11-17T10:00:00Z', end: '2026-11-17T11:00:00Z' }).end)
      .toEqual({ dateTime: '2026-11-17T11:00:00Z' })
  })

  it('validates event input', async () => {
    const { parseCalendarEvent } = await import('~~/server/utils/googleCalendar')
    const ok = { title: 'T', allDay: false, start: '2026-11-17T10:00:00+01:00', end: '2026-11-17T11:00:00+01:00' }
    expect(parseCalendarEvent(ok)).toMatchObject({ title: 'T' })
    expect(() => parseCalendarEvent({ ...ok, end: ok.start })).toThrow() // end <= start
    expect(() => parseCalendarEvent({ ...ok, start: '2026-11-17T10:00:00' })).toThrow() // no offset
    expect(() => parseCalendarEvent({ ...ok, allDay: true })).toThrow() // datetimes on all-day
    expect(() => parseCalendarEvent({ ...ok, title: '  ' })).toThrow()
    expect(() => parseCalendarEvent(null)).toThrow()
    expect(parseCalendarEvent({ title: 'D', allDay: true, start: '2026-11-17', end: '2026-11-18' }).allDay).toBe(true)
  })

  it('refuses event ids that could alter the URL path', async () => {
    const { calendarEventId } = await import('~~/server/utils/googleCalendar')
    expect(calendarEventId('abc_123')).toBe('abc_123')
    expect(() => calendarEventId('../settings')).toThrow()
    expect(() => calendarEventId('a/b')).toThrow()
    expect(() => calendarEventId('')).toThrow()
  })
})

describe('google-calendar adapter', () => {
  it('listBody forwards only the window fields', async () => {
    const { listBody } = await import('~/connections/providers/google-calendar')
    expect(listBody('list', { provider: 'google_calendar', connectionId: 'x', days: 3.9, limit: 10 })).toEqual({ op: 'list', days: 3, limit: 10 })
    expect(listBody('busy', { from: 'a', to: 'b' })).toEqual({ op: 'busy', from: 'a', to: 'b' })
  })
})

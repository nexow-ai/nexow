// Google Calendar — a FAST connector: one click, signed in with Google (server-owned
// OAuth, see server/utils/googleOAuth.ts), no keys to paste. A CALENDAR connector
// (kind=service): it serves events, not candles, so it implements the optional
// calendar capability and a widget reads it with ctx.data.calendar().
//
// One transport: everything routes through the Nitro proxy at
// /api/connections/google-calendar, which identifies the owner by their Nexow
// session and holds their encrypted Google tokens. The connection record carries
// NO secret — `apiKey` is a fixed non-secret marker so the generic connection
// store has something to persist. The pure helpers below are unit-tested.

import type {
  Candle, CalendarBusy, CalendarEvent, CalendarListParams, CalendarWriteParams, DataParams
} from '~/connections/contract'
import type { MarketProvider, ProviderConnection } from './lib/types'
import { fetchGoogleStatus } from './lib/googleConnect'

/** Stored as the connection's credential: Google tokens never leave the server. */
export const GOOGLE_OAUTH_MARKER = 'google-oauth'

type Op = { op: 'list' | 'busy' } & CalendarListParams

async function call<T>(body: object): Promise<T> {
  return (await $fetch<unknown>('/api/connections/google-calendar', { method: 'POST', body })) as T
}

/** The window fields the proxy takes, with the widget-side extras dropped. */
export function listBody(op: 'list' | 'busy', p: CalendarListParams): Op {
  const body: Op = { op }
  if (p.from) body.from = p.from
  if (p.to) body.to = p.to
  if (p.days != null) body.days = Math.floor(Number(p.days))
  if (p.limit != null) body.limit = Math.floor(Number(p.limit))
  return body
}

function needEvent(p: CalendarWriteParams) {
  if (!p.event) throw new Error('Pass an event: { title, allDay, start, end }')
  return p.event
}

function needId(p: CalendarWriteParams): string {
  if (!p.id) throw new Error('Pass the event id')
  return p.id
}

function needConn(conn: ProviderConnection | null): void {
  if (!conn) throw new Error('Connect Google Calendar first')
}

export const googleCalendar: MarketProvider = {
  id: 'google_calendar',
  name: 'Google Calendar',
  description:
    'Your primary Google Calendar, signed in with Google (no keys). A CALENDAR connector, not a market feed: read events with ctx.data.calendar({ days }), find busy times with ctx.data.calendarBusy(), and create/update/delete events with ctx.data.calendarCreate/Update/Delete. All-day events use YYYY-MM-DD (end exclusive); timed events use ISO datetimes with a UTC offset.',
  // A Google sign-in IS the credential (stored as a non-secret marker): marking this
  // keyless would show it "connected" and "public" for everyone.
  requiresKey: true,
  fields: [],
  scopes: ['data'],
  multiAccount: false,
  fastAuth: { kind: 'google', service: 'calendar' },
  async validate() {
    const status = await fetchGoogleStatus()
    if (!status.calendar) throw new Error('Google Calendar is not connected — sign in with Google first')
    return { accounts: status.email ? [{ id: status.email, label: status.email }] : [] }
  },
  async calendarEvents(params: CalendarListParams, conn): Promise<CalendarEvent[]> {
    needConn(conn)
    return (await call<{ events: CalendarEvent[] }>(listBody('list', params))).events
  },
  async calendarBusy(params: CalendarListParams, conn): Promise<CalendarBusy[]> {
    needConn(conn)
    return (await call<{ busy: CalendarBusy[] }>(listBody('busy', params))).busy
  },
  async calendarCreate(params: CalendarWriteParams, conn): Promise<CalendarEvent> {
    needConn(conn)
    return (await call<{ event: CalendarEvent }>({ op: 'create', event: needEvent(params) })).event
  },
  async calendarUpdate(params: CalendarWriteParams, conn): Promise<CalendarEvent> {
    needConn(conn)
    return (await call<{ event: CalendarEvent }>({ op: 'update', id: needId(params), event: needEvent(params) })).event
  },
  async calendarDelete(params: CalendarWriteParams, conn): Promise<void> {
    needConn(conn)
    await call({ op: 'delete', id: needId(params) })
  },
  // Not a candle source; the two market methods exist only to satisfy the provider
  // interface and point the caller at ctx.data.calendar instead.
  fetchHistory: (_params: DataParams): Promise<Candle[]> => {
    throw new Error('Google Calendar is a calendar connector — read events with ctx.data.calendar(), not history()/subscribe().')
  },
  subscribe: (_params, _conn, _cb, onError) => {
    onError?.('Google Calendar is a calendar connector — read events with ctx.data.calendar(), not history()/subscribe().')
    return () => {}
  }
}

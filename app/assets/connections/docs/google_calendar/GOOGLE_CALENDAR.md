# Google Calendar

The user's **primary Google Calendar**, connected with one click (**Fast Connector**:
"Connect with Google" — no keys). A **CALENDAR** connector: it serves **events**
(`CalendarEvent[]`), not candles — a widget reads it with `ctx.data.calendar(...)`,
never `history()`/`subscribe()`.

## Connect

Sign in with Google in the connect form. Nexow's server stores the Google tokens
**encrypted**; the browser never sees them. Reconnect if Google revokes access.

## Read events

```js
// The next 7 days (default); `days` max 186:
const events = await ctx.data.calendar({ provider: 'google_calendar', days: 14 })

// An explicit window (ISO datetimes):
const events = await ctx.data.calendar({ provider: 'google_calendar', from: '2026-11-17T00:00:00Z', to: '2026-11-24T00:00:00Z' })

// Busy intervals only (free/busy, skips "free" and cancelled events):
const busy = await ctx.data.calendarBusy({ provider: 'google_calendar', days: 7 })
```

- `CalendarEvent` = `{ id, title, description?, location?, start, end, allDay, url? }`.
- Timed events: `start`/`end` are ISO datetimes **with a UTC offset**. All-day events:
  `YYYY-MM-DD`, and `end` is **exclusive** (a one-day event ends the next day).
- Recurring events arrive expanded into single occurrences, ordered by start.
- `limit` defaults to 250, max 500. Window max 186 days.

## Limits

- **Read-only from widgets.** Creating, changing or deleting events is only possible
  through the Copilot, which asks the user to confirm each change.
- Primary calendar only (no other calendars, no invitations/attendees).
- Private data: never put events in a shared/published widget's data.

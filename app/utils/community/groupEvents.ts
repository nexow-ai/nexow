// A group's shared calendar (0184 dm_group_events): the day maths and the
// thread line an added date posts. Shared with the mobile app's
// calendar/group_event.dart — the same mark, the same Monday-first grid.
//
// Days are calendar days, never instants: starts_on / ends_on are inclusive
// `YYYY-MM-DD` with no timezone. An event with hours also carries starts_at /
// ends_at, which ARE instants — shown in the reader's own timezone, and
// deciding which of the reader's days the event covers.

export interface GroupEvent {
  id: string
  groupId: string
  creatorId: string
  title: string
  note: string | null
  allDay: boolean
  /** `YYYY-MM-DD`, inclusive. */
  startsOn: string
  endsOn: string
  startsAt: string | null
  endsAt: string | null
  createdAt: string | null
  /** Members who said "I'm in". */
  attendees: string[]
}

export interface GroupEventRow {
  id: string
  group_id: string
  creator_id: string
  title: string
  note: string | null
  all_day: boolean
  starts_on: string
  ends_on: string
  starts_at: string | null
  ends_at: string | null
  created_at: string | null
  dm_group_event_attendees?: { profile_id: string }[] | null
}

export function eventFromRow(row: GroupEventRow): GroupEvent {
  return {
    id: row.id,
    groupId: row.group_id,
    creatorId: row.creator_id,
    title: row.title,
    note: row.note,
    allDay: row.all_day !== false,
    startsOn: row.starts_on,
    endsOn: row.ends_on || row.starts_on,
    startsAt: row.starts_at,
    endsAt: row.ends_at,
    createdAt: row.created_at,
    attendees: (row.dm_group_event_attendees ?? []).map((a) => a.profile_id)
  }
}

/** What the editor submits, for a new date or an edit. */
export interface GroupEventDraft {
  title: string
  note: string
  allDay: boolean
  startsOn: string
  endsOn: string
  /** Local `HH:MM`, used when not all day. */
  startTime: string
  endTime: string
}

export type GroupEventProblem = 'title' | 'order' | 'hours'

/** A local wall-clock moment as an ISO instant. */
export function localInstant(day: string, time: string): string | null {
  const d = parseDay(day)
  const m = /^(\d{1,2}):(\d{2})$/.exec(time)
  if (!d || !m) return null
  d.setHours(Number(m[1]), Number(m[2]), 0, 0)
  return d.toISOString()
}

export function draftProblem(draft: GroupEventDraft): GroupEventProblem | null {
  if (!draft.title.trim()) return 'title'
  if (draft.endsOn < draft.startsOn) return 'order'
  if (!draft.allDay) {
    const start = localInstant(draft.startsOn, draft.startTime)
    const end = localInstant(draft.endsOn, draft.endTime)
    if (!start || !end) return 'hours'
    if (end < start) return 'order'
  }
  return null
}

/** The columns, as the table and create_dm_group_event name them. */
export function draftColumns(draft: GroupEventDraft) {
  const note = draft.note.trim()
  return {
    title: draft.title.trim(),
    note: note || null,
    all_day: draft.allDay,
    starts_on: draft.startsOn,
    ends_on: draft.endsOn,
    starts_at: draft.allDay ? null : localInstant(draft.startsOn, draft.startTime),
    ends_at: draft.allDay ? null : localInstant(draft.endsOn, draft.endTime)
  }
}

// ─── Days ────────────────────────────────────────────────────────────────────

const pad = (n: number) => String(n).padStart(2, '0')

/** `YYYY-MM-DD` for a local date. */
export function formatDay(d: Date): string {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
}

/** A local midnight for `YYYY-MM-DD`, or null. */
export function parseDay(value: string | null | undefined): Date | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(value ?? '')
  if (!m) return null
  const month = Number(m[2])
  const day = Number(m[3])
  if (month < 1 || month > 12 || day < 1 || day > 31) return null
  return new Date(Number(m[1]), month - 1, day)
}

export function addDays(day: string, n: number): string {
  const d = parseDay(day)!
  d.setDate(d.getDate() + n)
  return formatDay(d)
}

/** The days a month view lays out: whole weeks, Monday first. */
export function monthGrid(year: number, month: number): string[] {
  const first = new Date(year, month, 1)
  const lead = (first.getDay() + 6) % 7
  const daysInMonth = new Date(year, month + 1, 0).getDate()
  const cells = Math.ceil((lead + daysInMonth) / 7) * 7
  return Array.from({ length: cells }, (_, i) => formatDay(new Date(year, month, 1 - lead + i)))
}

export function isTimed(e: GroupEvent): boolean {
  return !e.allDay && !!e.startsAt && !!e.endsAt
}

/** The first day the event covers, for this reader. */
export function firstDay(e: GroupEvent): string {
  return isTimed(e) ? formatDay(new Date(e.startsAt!)) : e.startsOn
}

/** The last day the event covers, for this reader (inclusive). */
export function lastDay(e: GroupEvent): string {
  if (!isTimed(e)) return e.endsOn
  const last = formatDay(new Date(e.endsAt!))
  const first = firstDay(e)
  return last < first ? first : last
}

export function covers(e: GroupEvent, day: string): boolean {
  return day >= firstDay(e) && day <= lastDay(e)
}

export function compareEvents(a: GroupEvent, b: GroupEvent): number {
  const day = firstDay(a).localeCompare(firstDay(b))
  if (day) return day
  const at = isTimed(a), bt = isTimed(b)
  if (at !== bt) return at ? 1 : -1
  if (at && bt) {
    const t = a.startsAt!.localeCompare(b.startsAt!)
    if (t) return t
  }
  return a.title.toLowerCase().localeCompare(b.title.toLowerCase())
}

export function eventsOn(events: GroupEvent[], day: string): GroupEvent[] {
  return events.filter((e) => covers(e, day)).sort(compareEvents)
}

export function upcomingEvents(events: GroupEvent[], today: string): GroupEvent[] {
  return events.filter((e) => lastDay(e) >= today).sort(compareEvents)
}

/** The member colours dots and bars are painted in — stable for everyone in
 *  the group, since members are ordered by id. Twelve: a group's cap. */
export const MEMBER_COLORS = [
  '#6366F1', '#F97316', '#10B981', '#EC4899', '#0EA5E9', '#EAB308',
  '#8B5CF6', '#EF4444', '#14B8A6', '#84CC16', '#F43F5E', '#64748B'
] as const

export function memberColors(ids: Iterable<string>): Map<string, string> {
  const sorted = [...new Set(ids)].sort()
  return new Map(sorted.map((id, i) => [id, MEMBER_COLORS[i % MEMBER_COLORS.length]!]))
}

// ─── The line an event posts in the thread ───────────────────────────────────

/** What create_dm_group_event posts:
 *
 *      📅 <title>
 *      #event:<event id>:<starts_on>:<ends_on>
 */
export interface GroupEventMark {
  eventId: string
  title: string
  startsOn: string
  endsOn: string
}

export const EVENT_GLYPH = '📅'
const MARK_RE = /(?:^|\n)#event:([0-9a-fA-F-]{36}):(\d{4}-\d{2}-\d{2}):(\d{4}-\d{2}-\d{2})\s*$/

export function groupEventMarkOf(body: string | null | undefined): GroupEventMark | null {
  const text = (body ?? '').trim()
  if (!text.includes('#event:')) return null
  const m = MARK_RE.exec(text)
  if (!m || !parseDay(m[2]) || !parseDay(m[3])) return null
  let title = text.slice(0, m.index).trim()
  if (title.startsWith(EVENT_GLYPH)) title = title.slice(EVENT_GLYPH.length).trim()
  return { eventId: m[1]!.toLowerCase(), title, startsOn: m[2]!, endsOn: m[3]! }
}

// @vitest-environment node
// The group calendar's day maths and the thread line an added date posts —
// pinned here and in nexow-mobile's group_calendar_test.dart, so both
// surfaces lay out the same month and read the same mark.

import { describe, it, expect } from 'vitest'
import {
  covers,
  draftColumns,
  draftProblem,
  eventFromRow,
  eventsOn,
  groupEventMarkOf,
  memberColors,
  monthGrid,
  parseDay,
  upcomingEvents,
  type GroupEvent,
  type GroupEventDraft
} from '~/utils/community/groupEvents'
import { parseBody } from '~/utils/community/chatRows'
import { messageActions } from '~/utils/community/messageActions'

const EVENT_ID = '11111111-2222-4333-8444-555555555555'
const BODY = `📅 Weekend Mallorca\n#event:${EVENT_ID}:2026-11-12:2026-11-14`

function ev(id: string, startsOn: string, endsOn = startsOn, extra: Partial<GroupEvent> = {}): GroupEvent {
  return {
    id, groupId: 'g', creatorId: 'me', title: id, note: null, allDay: true,
    startsOn, endsOn, startsAt: null, endsAt: null, createdAt: null, attendees: [], ...extra
  }
}

function draft(extra: Partial<GroupEventDraft> = {}): GroupEventDraft {
  return {
    title: 'Trip', note: '', allDay: true, startsOn: '2026-11-12', endsOn: '2026-11-12',
    startTime: '18:00', endTime: '20:00', ...extra
  }
}

describe('monthGrid', () => {
  it('starts on Monday and holds whole weeks', () => {
    // November 2026 starts on a Sunday.
    const grid = monthGrid(2026, 10)
    expect(grid[0]).toBe('2026-10-26')
    expect(grid.length % 7).toBe(0)
    expect(parseDay(grid.at(-1))!.getDay()).toBe(0)
    expect(grid.filter((d) => d.startsWith('2026-11')).length).toBe(30)
  })

  it('has no leading days when the 1st is a Monday', () => {
    const grid = monthGrid(2026, 5)
    expect(grid[0]).toBe('2026-06-01')
    expect(grid.length).toBe(35)
  })
})

describe('events', () => {
  it('cover their days inclusively', () => {
    const e = ev('a', '2026-11-12', '2026-11-14')
    expect(covers(e, '2026-11-11')).toBe(false)
    expect(covers(e, '2026-11-12')).toBe(true)
    expect(covers(e, '2026-11-14')).toBe(true)
    expect(covers(e, '2026-11-15')).toBe(false)
  })

  it('list all-day dates first, and upcoming drops the past', () => {
    const timed = ev('a timed', '2026-11-12', '2026-11-12', {
      allDay: false,
      startsAt: new Date(2026, 10, 12, 19).toISOString(),
      endsAt: new Date(2026, 10, 12, 21).toISOString()
    })
    const allDay = ev('z all day', '2026-11-12')
    const past = ev('past', '2026-01-01')
    expect(eventsOn([timed, allDay, past], '2026-11-12').map((e) => e.id)).toEqual(['z all day', 'a timed'])
    expect(upcomingEvents([past, timed, allDay], '2026-11-12').map((e) => e.id)).toEqual(['z all day', 'a timed'])
  })

  it('parse from rows, attendees included', () => {
    const e = eventFromRow({
      id: EVENT_ID, group_id: 'g', creator_id: 'alice', title: 'Mallorca', note: null, all_day: true,
      starts_on: '2026-11-12', ends_on: '2026-11-14', starts_at: null, ends_at: null, created_at: null,
      dm_group_event_attendees: [{ profile_id: 'me' }]
    })
    expect(e.attendees).toEqual(['me'])
    expect(e.endsOn).toBe('2026-11-14')
  })

  it('give every member the same colour for everyone', () => {
    const a = memberColors(['b', 'a', 'c'])
    const b = memberColors(['c', 'a', 'b'])
    expect([...a.entries()]).toEqual([...b.entries()])
  })
})

describe('drafts', () => {
  it('say what is wrong before they are sent', () => {
    expect(draftProblem(draft({ title: '  ' }))).toBe('title')
    expect(draftProblem(draft({ endsOn: '2026-11-11' }))).toBe('order')
    expect(draftProblem(draft({ allDay: false, startTime: '' }))).toBe('hours')
    expect(draftProblem(draft({ allDay: false, startTime: '20:00', endTime: '18:00' }))).toBe('order')
    expect(draftProblem(draft())).toBeNull()
  })

  it('map to the table columns', () => {
    expect(draftColumns(draft({ title: ' Trip ', note: ' ' }))).toEqual({
      title: 'Trip', note: null, all_day: true, starts_on: '2026-11-12', ends_on: '2026-11-12',
      starts_at: null, ends_at: null
    })
    const timed = draftColumns(draft({ allDay: false }))
    expect(new Date(timed.starts_at!).getHours()).toBe(18)
  })
})

describe('the thread line', () => {
  it('reads as a card', () => {
    expect(groupEventMarkOf(BODY)).toEqual({
      eventId: EVENT_ID, title: 'Weekend Mallorca', startsOn: '2026-11-12', endsOn: '2026-11-14'
    })
    expect(parseBody(BODY).groupEvent?.eventId).toBe(EVENT_ID)
    expect(parseBody(BODY).segments).toEqual([])
  })

  it('leaves ordinary text alone', () => {
    expect(groupEventMarkOf('see #event:tomorrow')).toBeNull()
    expect(parseBody('hello').groupEvent).toBeUndefined()
  })

  it('is not offered for edit or copy', () => {
    const can = messageActions({ senderId: 'me', createdAt: new Date().toISOString(), body: BODY }, 'me')
    expect(can.edit).toBe(false)
    expect(can.copy).toBe(false)
    expect(can.deleteForEveryone).toBe(true)
  })
})

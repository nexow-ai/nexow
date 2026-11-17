// A call line sits in the thread by time: after its day's separator, before the next message.
import { describe, expect, it } from 'vitest'
import { mergeCallRows, callSummary, type ThreadCall } from '~/utils/community/threadCalls'

const msg = (id: string, at: string) => ({ kind: 'msg', id, entry: { createdAt: at } })
const date = (at: string) => ({ kind: 'date', id: `d${at}`, at })
const call = (id: string, at: string): ThreadCall => ({
  id, kind: 'dm', initiator_id: 'u1', media: 'audio', status: 'ended', started_at: at, answered_at: at, ended_at: at, kwami_mode: 'off', call_summaries: null
})
const ids = (rows: { id: string }[]) => rows.map((r) => r.id)

describe('mergeCallRows', () => {
  it('places a call between the messages around it', () => {
    const rows = [date('2026-11-16T09:00:00Z'), msg('a', '2026-11-16T09:00:00Z'), msg('b', '2026-11-16T12:00:00Z')]
    expect(ids(mergeCallRows(rows, [call('c1', '2026-11-16T10:00:00Z')]))).toEqual(['d2026-11-16T09:00:00Z', 'a', 'call:c1', 'b'])
  })

  it('puts a call newer than every message at the end, and leaves out one older than the loaded page', () => {
    const rows = [msg('a', '2026-11-16T09:00:00Z')]
    expect(ids(mergeCallRows(rows, [call('new', '2026-11-16T10:00:00Z')]))).toEqual(['a', 'call:new'])
    expect(ids(mergeCallRows(rows, [call('old', '2026-11-01T10:00:00Z')]))).toEqual(['a'])
  })

  it('goes before the day separator when the next message is on a later day', () => {
    const rows = [msg('a', '2026-11-15T09:00:00Z'), date('2026-11-17T09:00:00Z'), msg('b', '2026-11-17T09:00:00Z')]
    expect(ids(mergeCallRows(rows, [call('c', '2026-11-16T10:00:00Z')]))).toEqual(['a', 'call:c', 'd2026-11-17T09:00:00Z', 'b'])
  })

  it('shows calls in an empty thread', () => {
    expect(ids(mergeCallRows([], [call('c', '2026-11-16T10:00:00Z')]))).toEqual(['call:c'])
  })
})

describe('callSummary', () => {
  it('reads the joined row either as an object or a one-item array', () => {
    const base = call('c', '2026-11-16T10:00:00Z')
    expect(callSummary(base)).toBeNull()
    expect(callSummary({ ...base, call_summaries: { summary: 's', action_items: ['x'] } })).toEqual({ summary: 's', items: ['x'] })
    expect(callSummary({ ...base, call_summaries: [{ summary: 's', action_items: null }] })).toEqual({ summary: 's', items: [] })
  })
})

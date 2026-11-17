// Call events inside a DM thread: a call that rang, was missed or was held shows up as a line in
// the conversation, in time order with the messages (the registry stays the source of truth —
// nothing is written into the message tables). Pure: the thread hands in its rows and the calls.

import { dayKey } from '~/utils/community/chatRows'

export interface ThreadCall {
  id: string
  kind: 'dm' | 'group'
  initiator_id: string
  media: 'audio' | 'video'
  status: 'ended' | 'missed' | 'declined' | 'cancelled'
  started_at: string
  answered_at: string | null
  ended_at: string | null
  kwami_mode: string
  call_summaries: { summary: string, action_items: unknown }[] | { summary: string, action_items: unknown } | null
}

export interface CallRow { kind: 'call', id: string, at: string, call: ThreadCall }

type Timed = { kind: string, id: string, at?: string, entry?: { createdAt: string } }

function timeOf(row: Timed): string | null {
  return row.kind === 'date' ? (row.at ?? null) : (row.entry?.createdAt ?? null)
}

/**
 * Slot each call among the rows by start time. A call sits after its day's separator, before the
 * first message that came later; a call older than every loaded message is left out (the thread
 * hasn't paged back that far yet), a newer one goes at the end.
 */
export function mergeCallRows<R extends Timed>(rows: R[], calls: ThreadCall[]): (R | CallRow)[] {
  if (!calls.length) return rows
  const firstAt = rows.map(timeOf).find((x): x is string => !!x)
  const sorted = [...calls].sort((a, b) => Date.parse(a.started_at) - Date.parse(b.started_at))
  const out: (R | CallRow)[] = [...rows]
  for (const c of sorted) {
    if (firstAt && Date.parse(c.started_at) < Date.parse(firstAt) && rows.length) continue
    const row: CallRow = { kind: 'call', id: `call:${c.id}`, at: c.started_at, call: c }
    let at = out.findIndex((r) => {
      if (r.kind === 'call') return false
      const t = timeOf(r as Timed)
      return !!t && Date.parse(t) > Date.parse(c.started_at)
    })
    if (at === -1) at = out.length
    else {
      const prev = out[at - 1] as Timed | undefined
      // Before the day separator when the call is from an earlier day than the next message.
      if (prev?.kind === 'date' && dayKey(prev.at ?? '') !== dayKey(c.started_at)) at -= 1
    }
    out.splice(at, 0, row)
  }
  return out
}

export function callSummary(c: ThreadCall): { summary: string, items: string[] } | null {
  const s = Array.isArray(c.call_summaries) ? c.call_summaries[0] : c.call_summaries
  if (!s) return null
  return { summary: s.summary, items: Array.isArray(s.action_items) ? (s.action_items as unknown[]).map(String) : [] }
}

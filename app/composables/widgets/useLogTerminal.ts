// Scrollback model for the Logs tab's Terminal mode.
//
// A terminal is ONE chronological stream, but it has two sources: the widget's
// own console lines (host-owned, in useWidgetLogs) and the lines this session
// produced (commands, results, notices). They are kept apart and merged on read
// rather than accumulated into one array, because the host array is not
// append-only — useWidgetLogs front-splices it at 500 entries and hydrateFor()
// replaces it wholesale on a version switch. A merge derived from both means
// neither of those can corrupt or drop the session's own lines.

import { ref, type Ref } from 'vue'
import type { WidgetLogEntry } from '~/widgets/db'

/** Where a scrollback row came from — drives its gutter glyph and colour. */
export type TerminalKind =
  | 'log' | 'warn' | 'error'   // the widget's console, from useWidgetLogs
  | 'input'                    // what the user typed, echoed back
  | 'result'                   // an evaluation's returned value
  | 'throw'                    // an evaluation that threw or rejected
  | 'system'                   // builtins, boot banner, sandbox status

export interface TerminalLine {
  /** Stable across re-renders: `l:<time>:<i>` for host lines, `c:<seq>` for local. */
  id: string
  kind: TerminalKind
  /** Epoch ms — the sort key, and what the minute dividers read. */
  time: number
  text: string
  /** Monotonic tiebreaker. Host lines carry -1 so a console line logged in the
   *  same millisecond as a command echo lands before it. */
  seq: number
  /** Presentation-only accent for system lines (help headings, the boot logo's
   *  gradient rows). Never carried by host/console lines, and never copied —
   *  copy reads `text`. */
  tone?: string
}

/** Cap on lines one session may hold. Host logs cap themselves at 500. */
const MAX_LOCAL = 300

/**
 * Merge two already-sorted streams. Linear and stable, rather than concat +
 * sort: a chatty widget appends on every frame, and re-sorting ~800 rows each
 * time is real work for a result that is already ordered.
 */
export function mergeScrollback(host: TerminalLine[], local: TerminalLine[]): TerminalLine[] {
  const out: TerminalLine[] = []
  let i = 0
  let j = 0
  while (i < host.length && j < local.length) {
    const h = host[i]!
    const l = local[j]!
    out.push(h.time <= l.time ? (i++, h) : (j++, l))
  }
  while (i < host.length) out.push(host[i++]!)
  while (j < local.length) out.push(local[j++]!)
  return out
}

/** Map the persisted widget log into scrollback rows. */
export function hostScrollback(entries: readonly WidgetLogEntry[]): TerminalLine[] {
  return entries.map((e, i) => ({
    id: `l:${e.time}:${i}`,
    kind: e.level,
    time: e.time,
    text: e.message,
    seq: -1
  }))
}

/**
 * Should the view stay pinned to the bottom? Extracted so it can be unit-tested:
 * jsdom reports every scroll metric as 0, so this decision cannot be asserted
 * through a mounted component.
 */
export const STICK_PX = 24
export function isAtBottom(scrollTop: number, scrollHeight: number, clientHeight: number): boolean {
  return scrollHeight - scrollTop - clientHeight < STICK_PX
}

interface Session {
  local: Ref<TerminalLine[]>
  seq: number
  /** Printed once per session, so a tab flip doesn't replay the banner. */
  greeted: boolean
}

// Module-level, keyed by widget: the prompt panel's body sits inside a
// <Transition mode="out-in">, so switching to the Code tab and back UNMOUNTS the
// terminal. Losing the transcript on every tab flip would make the feature
// useless for the debugging it exists for.
const sessions = new Map<string, Session>()

export function useLogTerminalSession(widgetId: string) {
  let s = sessions.get(widgetId)
  if (!s) {
    s = { local: ref<TerminalLine[]>([]), seq: 0, greeted: false }
    sessions.set(widgetId, s)
  }
  const session = s

  function print(kind: TerminalKind, text: string, tone?: string): void {
    session.seq += 1
    const line: TerminalLine = { id: `c:${session.seq}`, kind, time: Date.now(), text, seq: session.seq, tone }
    const next = session.local.value.concat(line)
    session.local.value = next.length > MAX_LOCAL ? next.slice(next.length - MAX_LOCAL) : next
  }

  function reset(): void {
    session.local.value = []
  }

  return {
    local: session.local,
    print,
    reset,
    /** True the first time it is called for this session. */
    claimGreeting(): boolean {
      if (session.greeted) return false
      session.greeted = true
      return true
    }
  }
}

/** Test seam: drop every session so cases don't leak into each other. */
export function __resetLogTerminalSessions(): void {
  sessions.clear()
}

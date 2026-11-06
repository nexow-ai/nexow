// Where a build turn's time went, as milliseconds from the turn's start. Nothing else
// records this: usage says what a turn cost, not how long anyone waited for its first
// word. DOM-free and SDK-free (shared by the loop, the routes and the speed tests).

export type TurnTimingMark =
  /** The first byte of the builder's own first model call (any kind, thinking included). */
  | 'firstByte'
  /** The first word of the builder's own prose. */
  | 'firstText'
  /** The first word the user saw at all: the front door's acknowledgement. */
  | 'ack'
  /** A planned team was accepted and announced. */
  | 'plan'
  /** Every agent of a planned team has reported. */
  | 'agentsDone'

export interface LaneTimings {
  startMs: number
  firstByteMs?: number
  endMs?: number
}

export interface TurnTimings {
  firstByte?: number
  firstText?: number
  ack?: number
  plan?: number
  agentsDone?: number
  /** The first agent's start, over every lane. */
  firstAgent?: number
  agents?: Record<string, LaneTimings>
  /** Set by snapshot(): how long the turn has been running. */
  total: number
}

export interface TurnTimer {
  /** First write wins: a mark says when something FIRST happened. */
  mark: (name: TurnTimingMark) => void
  agent: (lane: string, what: 'start' | 'firstByte' | 'end') => void
  snapshot: () => TurnTimings
}

export function createTurnTimer(startedAt: number = Date.now(), now: () => number = Date.now): TurnTimer {
  const marks: Partial<Record<TurnTimingMark, number>> = {}
  const lanes: Record<string, LaneTimings> = {}
  let firstAgent: number | undefined
  const since = () => Math.max(0, now() - startedAt)
  return {
    mark(name) {
      if (marks[name] === undefined) marks[name] = since()
    },
    agent(lane, what) {
      const at = since()
      if (what === 'start') {
        if (!lanes[lane]) lanes[lane] = { startMs: at }
        if (firstAgent === undefined) firstAgent = at
        return
      }
      const entry = lanes[lane]
      if (!entry) return
      if (what === 'firstByte' && entry.firstByteMs === undefined) entry.firstByteMs = at
      if (what === 'end' && entry.endMs === undefined) entry.endMs = at
    },
    snapshot() {
      return {
        ...marks,
        ...(firstAgent !== undefined ? { firstAgent } : {}),
        ...(Object.keys(lanes).length ? { agents: { ...lanes } } : {}),
        total: since()
      }
    }
  }
}

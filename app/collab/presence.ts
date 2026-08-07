// Who is on a live screen, and what "on it" currently means.
//
// Presence arrives as a raw payload per socket and has to become something a
// 16px avatar can say. Four states, and the boundaries between them are product
// decisions rather than technical ones, so they live here as named constants
// instead of as magic numbers inside a component:
//
//   editing  they did something that changes the canvas, just now
//   viewing  they're looking at this screen
//   idle     they're looking at this screen but have done nothing for a while
//   away     they're in the session but not looking at this screen
//
// The away/idle split is the one worth being careful about. A session is ONE
// screen, so "not looking at it" is a single condition however it happened — the
// tab is backgrounded, they switched workspaces, they walked off. Splitting that
// into "viewing another screen" vs "away" would be four words for one fact and
// two of them would be wrong most of the time.
//
// Pure + DOM-free: no Vue, no clock of its own. `now` is always passed in, which
// is what makes the state machine testable without fake timers.

import { hashColor } from '~/utils/liveCursor'

export type CollabRole = 'owner' | 'editor' | 'viewer'

export type CollabPresenceState = 'editing' | 'viewing' | 'idle' | 'away'

/** One person on a live screen, as the UI consumes them. */
export interface CollabPresence {
  id: string
  username: string | null
  /** Display name, already fallen back — never empty, so a chip is never blank. */
  name: string
  avatar: string | null
  color: string
  role: CollabRole
  /** Looking at THIS screen right now (tab focused, screen active). */
  here: boolean
  /** Last canvas-changing signal from them (drag, resize, prompt, typing), ms. */
  actedAt: number
  /** Last sign of life at all — a cursor move counts, ms. */
  seenAt: number
}

/** What the socket actually carries. Everything optional: a peer on an older
 *  build, or a hand-crafted payload, must degrade rather than throw. */
export interface CollabPresenceWire {
  id?: unknown
  username?: unknown
  name?: unknown
  avatar?: unknown
  role?: unknown
  here?: unknown
  actedAt?: unknown
  seenAt?: unknown
}

/** How long after a canvas-changing action someone still reads as "editing".
 *  Short, because a green dot that lingers is a lie about what's happening. */
export const COLLAB_EDITING_MS = 4_000

/** How long without any input before "viewing" becomes "idle". Long, because
 *  reading a chart is not idleness and being told it is feels like surveillance. */
export const COLLAB_IDLE_MS = 90_000

const ROLES: readonly CollabRole[] = ['owner', 'editor', 'viewer']

function str(value: unknown, fallback = ''): string {
  return typeof value === 'string' && value ? value : fallback
}

function num(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0
}

/**
 * Normalize one presence payload, or null if it can't identify a person.
 *
 * `id` is the only required field — everything else has a defensible default,
 * and a roster entry with no id is not a person, it's noise.
 */
export function toPresence(raw: CollabPresenceWire | null | undefined): CollabPresence | null {
  const id = str(raw?.id)
  if (!id) return null
  const username = str(raw?.username) || null
  const role = ROLES.includes(raw?.role as CollabRole) ? (raw?.role as CollabRole) : 'viewer'
  return {
    id,
    username,
    // Display name → username → a neutral word. Never the raw id: a hex string
    // in a cursor chip tells the reader nothing and looks like a bug.
    name: str(raw?.name) || username || 'Someone',
    avatar: str(raw?.avatar) || null,
    color: hashColor(id),
    role,
    here: raw?.here !== false,
    actedAt: num(raw?.actedAt),
    seenAt: num(raw?.seenAt)
  }
}

/** Which of the four states a person is in, as of `now`. */
export function presenceState(person: CollabPresence, now: number): CollabPresenceState {
  if (!person.here) return 'away'
  if (person.actedAt && now - person.actedAt < COLLAB_EDITING_MS) return 'editing'
  // seenAt of 0 means "joined, hasn't moved yet" — that's viewing, not idle.
  // Treating a fresh joiner as idle would greet everyone with an amber dot.
  if (person.seenAt && now - person.seenAt > COLLAB_IDLE_MS) return 'idle'
  return 'viewing'
}

/**
 * Roster order for the avatar stack: owner first, then everyone else by id.
 *
 * Deliberately NOT sorted by activity. A stack that reorders itself as people
 * move their mice is unreadable — you'd never learn "Bea is the second face" —
 * and with `max` truncation an activity sort would make faces pop in and out of
 * the `+N` bucket continuously. Stable beats informative at 16 pixels.
 */
export function sortPresence(people: readonly CollabPresence[]): CollabPresence[] {
  return [...people].sort((a, b) => {
    if (a.role === 'owner' !== (b.role === 'owner')) return a.role === 'owner' ? -1 : 1
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0
  })
}

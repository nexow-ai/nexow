// The bits every live-presence surface needs and none of them should own: a
// per-person colour and a fraction clamp.
//
// Two surfaces paint other people's cursors — a public profile page
// (useProfileLiveRoom) and a collaborative screen (useCollabSession) — and they
// were going to hash colours separately. That would have been a quiet bug of the
// worst kind: you'd be amber on someone's profile and green on their canvas, so
// "the green cursor" would stop being a way to refer to a person. One palette,
// one hash, one meaning.
//
// Pure and DOM-free: no Vue, no Nuxt, no window. Node-testable, and importable
// from a composable built outside a component.

/** The cursor palette. Seven hues, all legible on both themes, none of them the
 *  app's own accent (a remote cursor must never look like app chrome). */
export const CURSOR_COLORS = ['#f97316', '#22c55e', '#3b82f6', '#a855f7', '#ec4899', '#14b8a6', '#eab308']

/**
 * A stable colour for a person, derived from their id.
 *
 * Deterministic on purpose: the same person is the same colour on every device,
 * in every session, for every viewer, with nothing stored anywhere. Two people in
 * one room can collide — with seven hues that starts happening at four people —
 * which is why a cursor also carries a name chip rather than relying on colour
 * alone.
 */
export function hashColor(input: string): string {
  let h = 0
  for (let i = 0; i < input.length; i++) h = (Math.imul(31, h) + input.charCodeAt(i)) | 0
  return CURSOR_COLORS[Math.abs(h) % CURSOR_COLORS.length]!
}

/**
 * One remote pointer, as the shared overlay draws it.
 *
 * Coordinates are FRACTIONS of the layer, not pixels: the sender's viewport is
 * never the receiver's, and the canvas already stores widget geometry the same
 * way, so a cursor lands beside the same widget on a phone and a 4K monitor.
 *
 * This is the render contract only. Each live-room composable keeps its own
 * richer type (with the wire's field names and its staleness timestamp) and
 * adapts to this at the boundary — which is why the profile room's `userId`
 * never had to be renamed to be reused here.
 */
export interface LiveCursor {
  /** Stable per-person key. Whatever the source calls it on the wire. */
  id: string
  name: string
  avatar: string | null
  color: string
  x: number
  y: number
  /** An extra mark in the name chip: `eye` for someone who can only watch,
   *  `sparkles` for someone mid-build. Absent for an ordinary pointer. */
  glyph?: 'eye' | 'sparkles' | null
}

/** Clamp to the 0..1 fraction space both surfaces store positions in. Also
 *  launders NaN/undefined to a usable number — a malformed broadcast payload
 *  should park a cursor at the origin, never propagate NaN into a CSS
 *  percentage (which silently drops the whole rule). */
export function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0
  return Math.min(1, Math.max(0, value))
}

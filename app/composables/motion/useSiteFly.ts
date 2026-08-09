// The link → website-widget flight.
//
// Distinct from the app's two other flyers on purpose. GhostFly and TransferFly
// are the same motion — a small fixed-size chip lobbed point-to-point into a UI
// target — and folding a rect morph into them would give one component a
// `mode: 'point' | 'rect'` switch with two disjoint keyframe builders inside.
// What IS shared is in ~/utils/motion/flight.
//
// The structural difference is a LATE-BOUND destination. Both existing flyers
// demand both endpoints before anything can move, which is why useCopilotTransfer
// has to sleep 240ms of dead time waiting for its target to exist. Here the
// destination genuinely cannot be known at click time: the embeddability preflight
// has to answer, the widget has to be created, the canvas has to lay it out, and on
// a phone it may have to be scrolled into view. So `launch()` starts a pre-roll
// over the link IMMEDIATELY and the caller calls handle.resolve(rect) when the box
// is real — turning the whole wait into visible motion.

import { motionUid, type FlyRect, type FlyTextStyle } from '~/utils/motion/flight'

/** The flyer sits over the link, committing, while the destination is worked out. */
export const PREROLL_MS = 140
/** The rect-to-rect morph. */
export const MORPH_MS = 420
/** The cross-fade against the box's own reveal. */
export const HANDOFF_MS = 160
/** The shorter bounce onto a site that is already open. */
export const FOCUS_MS = 280
/** How long a pre-roll waits for its destination before giving up in place. */
export const RESOLVE_TIMEOUT_MS = 600

export interface SiteFlyRequest {
  id: string
  /** The link's own rect — where the flyer starts, so it reads as *that* link. */
  from: FlyRect
  /** The link's text, shown at t=0. Untrusted widget content: render as text. */
  label: string
  /** How that text was painted where it was clicked, when we could measure it —
   *  the flyer starts as its twin instead of as a chip in our own styles. */
  text?: FlyTextStyle | null
  /** Host line on the panel at t=1, matching the box's own header. */
  host: string
  /** Favicon URL, or null for the glyph fallback. Never blocks the animation. */
  iconUrl: string | null
  /** 'open' morphs into a new box; 'focus' bounces onto one that already exists. */
  mode: 'open' | 'focus'
}

export interface SiteFlyHandle {
  /** The destination is known — begin the morph. `radius` matches the box's own. */
  resolve: (to: FlyRect, radius?: number) => void
  /** Give up: the flyer fades where it is and onComplete still runs. */
  abort: () => void
}

/** What the component awaits: the destination, or null when the flight is off. */
interface Deferred {
  promise: Promise<{ to: FlyRect; radius: number } | null>
  settle: (v: { to: FlyRect; radius: number } | null) => void
  onComplete: () => void
  done: boolean
  timer: ReturnType<typeof setTimeout> | null
}

// Module-scoped rather than on the request object: useState values can be
// serialized, and a promise/callback has no business in that payload.
const pending = new Map<string, Deferred>()

function finishDeferred(id: string, value: { to: FlyRect; radius: number } | null): void {
  const d = pending.get(id)
  if (!d || d.done) return
  d.done = true
  if (d.timer) clearTimeout(d.timer)
  d.settle(value)
}

export function useSiteFly() {
  const request = useState<SiteFlyRequest | null>('nexow-site-fly', () => null)

  function clearRequest(): void {
    request.value = null
  }

  /**
   * Wait for the destination of `id`. Resolves null when the flight was aborted or
   * the caller never produced one — the component then fades the flyer in place.
   */
  function waitForDestination(id: string): Promise<{ to: FlyRect; radius: number } | null> {
    return pending.get(id)?.promise ?? Promise.resolve(null)
  }

  /**
   * Run `onComplete` for `id` exactly once and forget the flight. Called by the
   * component on EVERY exit path — landed, aborted, cancelled, no element, no
   * animation support. This is the guarantee that a hidden destination box is
   * always revealed; nothing else in the feature enforces it.
   */
  function complete(id: string): void {
    const d = pending.get(id)
    if (!d) return
    pending.delete(id)
    if (d.timer) clearTimeout(d.timer)
    try {
      d.onComplete()
    } catch {
      // A failing reveal must not strand the next flight.
    }
  }

  /**
   * Start a flight. The pre-roll is visible immediately at `from`; the destination
   * arrives later via the returned handle. A second launch replaces the first,
   * completing it so its box is never left hidden.
   */
  function launch(opts: Omit<SiteFlyRequest, 'id'> & { onComplete: () => void }): SiteFlyHandle {
    const prev = request.value?.id
    if (prev && pending.has(prev)) {
      finishDeferred(prev, null)
      complete(prev)
    }

    const id = motionUid()
    let settle: Deferred['settle'] = () => {}
    const promise = new Promise<{ to: FlyRect; radius: number } | null>((res) => { settle = res })
    const entry: Deferred = { promise, settle, onComplete: opts.onComplete, done: false, timer: null }
    // A destination that never comes must not leave the flyer parked over the link.
    entry.timer = import.meta.client
      ? setTimeout(() => finishDeferred(id, null), RESOLVE_TIMEOUT_MS)
      : null
    pending.set(id, entry)

    request.value = {
      id,
      from: opts.from,
      label: opts.label,
      text: opts.text ?? null,
      host: opts.host,
      iconUrl: opts.iconUrl,
      mode: opts.mode
    }

    return {
      resolve: (to, radius = 12) => finishDeferred(id, { to, radius }),
      abort: () => finishDeferred(id, null)
    }
  }

  return { request, launch, waitForDestination, complete, clearRequest }
}

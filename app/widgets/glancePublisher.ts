// The host half of ctx.glance: validate what the widget handed over, then send
// only the LAST of a burst to POST /api/widgets/glance.
//
// Widgets tend to call ctx.glance.set on every render or every tick of a feed.
// Validating up front means a bad payload rejects in the widget, where its
// author (or the model) sees why; coalescing means a ticker updating ten times
// a second costs one request every few seconds, not ten. The server still
// validates and still skips repeats — this is about not asking, not trust.

import { normalizeGlance, sameGlance, type Glance } from '~/native/glanceContract'

export interface GlancePublisher {
  /** Validate and queue [payload]. Rejects with the reason when no template can draw it. */
  set(payload: unknown): Promise<true>
  /** Queue a clear: the native widget falls back to the thumbnail. */
  clear(): Promise<true>
  /** Drop anything queued (the frame is going away). */
  cancel(): void
}

export function createGlancePublisher(opts: {
  /** Store the glance (null clears). Errors are reported, never thrown at the widget. */
  send: (glance: Glance | null) => Promise<void>
  onError?: (err: unknown) => void
  delayMs?: number
  now?: () => number
}): GlancePublisher {
  const delay = opts.delayMs ?? 2000
  const now = opts.now ?? Date.now
  let timer: ReturnType<typeof setTimeout> | null = null
  let queued: { glance: Glance | null } | null = null
  // What was last sent, so a widget re-setting the same value sends nothing.
  let sent: { glance: Glance | null } | null = null

  function schedule(glance: Glance | null) {
    queued = { glance }
    if (timer) return
    timer = setTimeout(flush, delay)
  }

  function flush() {
    timer = null
    const next = queued
    queued = null
    if (!next) return
    const unchanged = sent && (next.glance === null ? sent.glance === null : sameGlance(sent.glance, next.glance))
    if (unchanged) return
    sent = next
    opts.send(next.glance).catch((err) => {
      // Let the next identical set() try again rather than believing it landed.
      sent = null
      opts.onError?.(err)
    })
  }

  return {
    set(payload) {
      const result = normalizeGlance(payload, now())
      if (!result.ok) return Promise.reject(new Error(result.error))
      schedule(result.glance)
      return Promise.resolve(true)
    },
    clear() {
      schedule(null)
      return Promise.resolve(true)
    },
    cancel() {
      if (timer) clearTimeout(timer)
      timer = null
      queued = null
    }
  }
}

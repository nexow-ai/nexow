// The wake-word engine on the browser's own speech recognition (Chrome, Edge).
//
// Continuous recognition with interim results: the moment a line contains "Kwami"
// (matchWakeWord), the engine stops and reports the wake — with what was said after the
// name once that line is final, so "Hey Kwami, open settings" arrives whole.
//
// Honest limits, shown to the user before they turn it on:
//   - the browser sends the audio to its speech service while the engine is armed;
//   - Chrome ends a recognition session every so often — the engine restarts it, with a
//     backoff, and gives up after repeated failures;
//   - a denied microphone ends it for good (the setting says so).
//
// The constructor is injectable so the engine is tested without a browser.

import { matchWakeWord, type WakeMatch, type WakeWordEngine, type WakeWordHandlers } from './wakeWord'

interface RecognitionResultLike {
  readonly isFinal: boolean
  readonly 0: { readonly transcript: string }
}
interface RecognitionEventLike {
  readonly resultIndex: number
  readonly results: ArrayLike<RecognitionResultLike>
}
export interface RecognitionLike {
  lang: string
  continuous: boolean
  interimResults: boolean
  onresult: ((e: RecognitionEventLike) => void) | null
  onerror: ((e: { error: string }) => void) | null
  onend: (() => void) | null
  start(): void
  stop(): void
  abort(): void
}
export type RecognitionCtor = new () => RecognitionLike

/** The browser's recognition constructor, or null where there is none. */
export function browserRecognitionCtor(): RecognitionCtor | null {
  if (typeof window === 'undefined') return null
  const w = window as unknown as { SpeechRecognition?: RecognitionCtor, webkitSpeechRecognition?: RecognitionCtor }
  return w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null
}

/** Rapid restarts in a row before the engine gives up. A session that lasted a while
 *  (Chrome ends idle ones about once a minute) resets the count — only a recogniser
 *  that keeps failing at once is a broken one. */
export const WAKE_MAX_RESTARTS = 12
const HEALTHY_SESSION_MS = 10_000
/** How long to wait for the rest of the line after the name is heard. */
export const WAKE_TAIL_MS = 1_800

export function createBrowserWakeWordEngine(opts: {
  lang: string
  handlers: WakeWordHandlers
  Ctor?: RecognitionCtor | null
  setTimer?: (fn: () => void, ms: number) => unknown
  clearTimer?: (t: unknown) => void
  now?: () => number
}): WakeWordEngine {
  const now = opts.now ?? (() => Date.now())
  let openedAt = 0
  const Ctor = opts.Ctor === undefined ? browserRecognitionCtor() : opts.Ctor
  const setTimer = opts.setTimer ?? ((fn: () => void, ms: number) => setTimeout(fn, ms))
  const clearTimer = opts.clearTimer ?? ((t: unknown) => clearTimeout(t as ReturnType<typeof setTimeout>))
  let rec: RecognitionLike | null = null
  let armed = false
  let restarts = 0
  let pending: WakeMatch | null = null
  let tailTimer: unknown = null

  function fire(match: WakeMatch) {
    if (tailTimer) clearTimer(tailTimer)
    tailTimer = null
    pending = null
    armed = false
    try {
      rec?.abort()
    } catch { /* already stopped */ }
    rec = null
    restarts = 0
    opts.handlers.onWake(match)
  }

  function open() {
    if (!Ctor) {
      opts.handlers.onUnavailable('unsupported')
      return
    }
    const r = new Ctor()
    r.lang = opts.lang
    r.continuous = true
    r.interimResults = true
    r.onresult = (e) => {
      for (let i = e.resultIndex; i < e.results.length; i++) {
        const res = e.results[i]!
        const match = matchWakeWord(res[0].transcript)
        if (!match) continue
        if (res.isFinal) return fire(match)
        // Heard the name mid-line: wait briefly for the rest of the sentence, then wake
        // with whatever arrived (the name alone is enough).
        pending = match
        if (!tailTimer) tailTimer = setTimer(() => { if (pending) fire(pending) }, WAKE_TAIL_MS)
      }
    }
    r.onerror = (e) => {
      if (e.error === 'not-allowed' || e.error === 'service-not-allowed') {
        armed = false
        opts.handlers.onUnavailable('denied')
      }
    }
    r.onend = () => {
      if (rec !== r) return
      rec = null
      if (!armed) return
      if (pending) return fire(pending)
      // Chrome ends continuous sessions on its own; keep listening, but not forever on a
      // recogniser that keeps failing.
      if (now() - openedAt >= HEALTHY_SESSION_MS) restarts = 0
      if (++restarts > WAKE_MAX_RESTARTS) {
        armed = false
        opts.handlers.onUnavailable('failed')
        return
      }
      setTimer(() => { if (armed && !rec) open() }, Math.min(250 * restarts, 3_000))
    }
    rec = r
    openedAt = now()
    try {
      r.start()
    } catch {
      rec = null
      opts.handlers.onUnavailable('failed')
    }
  }

  return {
    kind: 'browser',
    start() {
      if (armed) return
      armed = true
      restarts = 0
      open()
    },
    stop() {
      armed = false
      pending = null
      if (tailTimer) clearTimer(tailTimer)
      tailTimer = null
      const r = rec
      rec = null
      try {
        r?.abort()
      } catch { /* already stopped */ }
    }
  }
}

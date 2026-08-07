// The robot's voice: prints a string one character at a time, with a beat on
// punctuation so the cadence reads as speech rather than as a printer. Shared by
// the terminal (act 1) and the tour bubbles (act 2).
//
// Framework-free on purpose — the caller owns where the growing string goes
// (a transcript line, a ref), and owns cancellation via the two predicates.

export interface TypeOptions {
  /** Milliseconds per character. Punctuation waits ~7x this. */
  speed?: number
  /** Return true to finish the line instantly (a click, reduced motion). */
  rushed?: () => boolean
  /** Return true to abandon the line entirely (component unmounted). */
  disposed?: () => boolean
}

const PAUSE_AFTER = '.!?,:;'

function sleep(ms: number) {
  return new Promise<void>(resolve => setTimeout(resolve, ms))
}

/** Feed `full` to `apply` progressively. Resolves once the whole string is out
 *  (or immediately on rush); resolves early and silently if disposed. */
export async function typeInto(
  full: string,
  apply: (partial: string) => void,
  { speed = 19, rushed, disposed }: TypeOptions = {}
): Promise<void> {
  if (speed <= 0) {
    apply(full)
    return
  }

  let out = ''
  // Iterate by code point, not by UTF-16 unit, so emoji and accents never split.
  for (const char of full) {
    if (disposed?.()) return
    if (rushed?.()) break
    out += char
    apply(out)
    await sleep(PAUSE_AFTER.includes(char) ? speed * 7 : speed)
  }

  if (disposed?.()) return
  apply(full)
}

/** True when the user asked the OS for less motion — callers type instantly. */
export function prefersReducedMotion(): boolean {
  if (!import.meta.client) return false
  return window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false
}

// May we spend the reader's bandwidth on what they have not asked for yet?
//
// The vertical feed loads the next slides' widgets WITH their data so a swipe lands on
// something already filled in. That costs network the reader may never use (they can
// skip those slides), which is fine on a normal connection and wrong when they asked
// the OS to save data or are on 2G. There we fall back to mounting one slide ahead
// with its data paused. No Network Information API (Safari, iOS WebViews) = no
// signal = allowed, like every other page that preloads.

export interface NetworkHints {
  saveData?: boolean
  effectiveType?: string
}

export function canPrefetchAhead(hints: NetworkHints | null | undefined): boolean {
  if (!hints) return true
  if (hints.saveData === true) return false
  return hints.effectiveType !== 'slow-2g' && hints.effectiveType !== '2g'
}

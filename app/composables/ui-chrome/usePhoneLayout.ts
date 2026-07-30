// Phone-class viewport detection that survives a rotation.
//
// `usePanelBehavior().isPhone` answers a CHROME question — "is this window too
// narrow to sit two panels side by side?" — with a plain max-width query. That is
// the wrong question for the dashboard canvas: turning a phone to landscape makes
// it ~900px wide, which passes any width test while leaving barely 350px of
// height. A canvas keyed on width alone therefore snaps back to the desktop free
// layout the moment the device rotates, cramming a whole screen's worth of
// widgets into a letterbox — the most visible "it doesn't adapt" bug on a phone.
//
// So a phone here is: a narrow window, OR a touch device that is short. Both are
// live media queries, so the answer flips as the device turns rather than waiting
// on a resize tick — and `orientation` gives components a single signal to hang a
// re-measure off, since mobile browsers routinely report stale element sizes for a
// frame or two either side of a rotation.
//
// Wired once per app (module guard, like usePanelBehavior): these listeners track
// the device, never a component, and must outlive every canvas that reads them.

import type { Ref } from 'vue'

/** Narrow window, or a short touch device (a phone lying on its side). */
const PHONE_QUERY = '(max-width: 767px), (pointer: coarse) and (max-height: 559px)'
const PORTRAIT_QUERY = '(orientation: portrait)'

let wired = false

/**
 * One-shot, non-reactive read of the same question, for code that runs outside a
 * component (store actions, plugins) and only needs the answer right now.
 */
export function isPhoneViewport(): boolean {
  if (!import.meta.client || typeof window.matchMedia !== 'function') return false
  return window.matchMedia(PHONE_QUERY).matches
}

export function usePhoneLayout(): {
  isPhone: Ref<boolean>
  orientation: Ref<'portrait' | 'landscape'>
  /** Bumped after every orientation/phone-ness change has settled — watch it to
   *  re-measure anything that caches pixel sizes. */
  viewportRevision: Ref<number>
} {
  const isPhone = useState('nexow-phone-layout', () => false)
  const orientation = useState<'portrait' | 'landscape'>('nexow-phone-orientation', () => 'landscape')
  const viewportRevision = useState('nexow-phone-viewport-rev', () => 0)

  if (import.meta.client && !wired) {
    wired = true
    const phoneMq = window.matchMedia(PHONE_QUERY)
    const portraitMq = window.matchMedia(PORTRAIT_QUERY)

    const sync = () => {
      isPhone.value = phoneMq.matches
      orientation.value = portraitMq.matches ? 'portrait' : 'landscape'
      viewportRevision.value++
    }

    sync()
    phoneMq.addEventListener('change', sync)
    portraitMq.addEventListener('change', sync)
    // iOS/Android fire `orientationchange` BEFORE the new viewport is laid out, so
    // a sync on that event alone reads the old size. Re-sync a frame later (and
    // once more on the trailing resize) so late-settling browsers converge too.
    window.addEventListener('orientationchange', () => {
      requestAnimationFrame(() => requestAnimationFrame(sync))
    })
  }

  return { isPhone, orientation, viewportRevision }
}

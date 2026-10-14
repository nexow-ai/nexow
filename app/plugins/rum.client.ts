// Anonymous performance samples: see app/perf/rum.ts for what is measured and when it is sent,
// server/utils/rumSample.ts for the allow-list on the other side, and
// docs/performance-telemetry.md for the user-facing description.
//
// Measuring is local and harmless; SENDING is gated on every call (consent, privacy mode, the
// Settings → General switch, Do Not Track, Global Privacy Control — `mayCollect`), so flipping any
// of them mid-session takes effect at the next send, not at the next page load.

import { onBootReport } from '~/sync/bootTrace'
import { storageMode } from '~/sync/mode'
import { hasCookieConsent } from '~/utils/cookieConsent'
import { RUM_ENDPOINT, createRumSession, mayCollect, startCollector } from '~/perf/rum'

type NavigatorExtras = Navigator & {
  deviceMemory?: number
  globalPrivacyControl?: boolean
  connection?: { effectiveType?: string }
}

export default defineNuxtPlugin(() => {
  const nav = navigator as NavigatorExtras
  if (typeof nav.sendBeacon !== 'function') return

  // The build string is an allow-listed identifier on the server; anything else is dropped here
  // rather than rejected there.
  const build = String(useRuntimeConfig().public.appVersion ?? '').replace(/[^0-9A-Za-z.+_-]/g, '').slice(0, 40)
  if (!build) return

  const { sharePerformance } = useSharePerformance()

  const session = createRumSession({
    allowed: () => mayCollect({
      consent: hasCookieConsent(),
      privacyMode: storageMode() === 'local',
      enabled: sharePerformance.value,
      doNotTrack: nav.doNotTrack === '1' || (window as unknown as { doNotTrack?: string }).doNotTrack === '1',
      globalPrivacyControl: nav.globalPrivacyControl === true
    }),
    collector: startCollector(),
    env: () => ({
      cores: nav.hardwareConcurrency,
      memoryGb: nav.deviceMemory,
      effectiveType: nav.connection?.effectiveType,
      coarsePointer: typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches,
      viewportWidth: window.innerWidth
    }),
    build,
    post: (payload) => {
      nav.sendBeacon(RUM_ENDPOINT, new Blob([JSON.stringify(payload)], { type: 'application/json' }))
    }
  })

  onBootReport(session.onBoot)
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') session.flush()
  })
  window.addEventListener('pagehide', session.flush)
})

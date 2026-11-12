// Anonymous error reports: see app/perf/errors.ts for what a report holds and when it is sent,
// app/perf/errorScrub.ts for the scrubbing, server/utils/errorSample.ts for the allow-list on the
// other side, and docs/performance-telemetry.md ("Error reports") for the user-facing description.
//
// Listening is local and harmless; SENDING is gated on every call — the performance sample's gate
// (consent, privacy mode, Settings → General → Performance data, Do Not Track, Global Privacy
// Control) plus the AI mode not being private (BYOK) — so flipping any of them mid-session takes
// effect at the next send.

//
// Only the listening lives in the first-visit bundle. The reporter and scrubber (app/perf/errors.ts,
// errorScrub.ts) load on the FIRST error, and the errors raised before they arrive are buffered and
// replayed — most sessions never throw, so most visitors never download them (perf-budget.json).

import type { App } from 'vue'
import type { ClientErrorKind, ErrorReporter, WindowErrorLike } from '~/perf/errors'
import { storageMode } from '~/sync/mode'
import { hasCookieConsent } from '~/utils/cookieConsent'
import { deviceClass, mayCollect } from '~/perf/rum'

type NavigatorExtras = Navigator & { globalPrivacyControl?: boolean }
type VueErrorHandler = NonNullable<App['config']['errorHandler']>
type Buffered = { kind: ClientErrorKind; raw: unknown } | { kind: 'event'; ev: WindowErrorLike }

/** Errors held while the reporter chunk loads. More than this before it arrives is a storm, and the
 *  reporter caps a session at a handful of reports anyway. */
const MAX_BUFFERED = 20

export default defineNuxtPlugin((nuxtApp) => {
  const nav = navigator as NavigatorExtras
  if (typeof nav.sendBeacon !== 'function') return

  // Same allow-listed identifier as the performance sample.
  const build = String(useRuntimeConfig().public.appVersion ?? '').replace(/[^0-9A-Za-z.+_-]/g, '').slice(0, 40)
  if (!build) return

  const { sharePerformance } = useSharePerformance()

  let loaded: ErrorReporter | null = null
  let loading: Promise<void> | null = null
  const buffered: Buffered[] = []

  function load() {
    loading ??= import('~/perf/errors')
      .then(({ ERRORS_ENDPOINT, createErrorReporter, mayReportErrors }) => {
        loaded = createErrorReporter({
          allowed: () => {
            const gate = {
              consent: hasCookieConsent(),
              privacyMode: storageMode() === 'local',
              enabled: sharePerformance.value,
              doNotTrack: nav.doNotTrack === '1' || (window as unknown as { doNotTrack?: string }).doNotTrack === '1',
              globalPrivacyControl: nav.globalPrivacyControl === true
            }
            // The AI mode is read last, and only once everything else already says yes.
            return mayCollect(gate) && mayReportErrors({ ...gate, aiPrivate: useApiKey().mode.value === 'private' })
          },
          origin: window.location.origin,
          build,
          device: () => deviceClass(typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches, window.innerWidth),
          post: (payload) => {
            nav.sendBeacon(ERRORS_ENDPOINT, new Blob([JSON.stringify(payload)], { type: 'application/json' }))
          }
        })
        for (const b of buffered.splice(0)) {
          if (b.kind === 'event') loaded.captureEvent(b.ev)
          else loaded.capture(b.kind, b.raw)
        }
      })
      // Telemetry never throws: a reporter that can't load (offline, a stale deploy) just means
      // this session sends no error reports.
      .catch(() => { buffered.length = 0 })
    return loading
  }

  const reporter = {
    capture(kind: ClientErrorKind, raw: unknown) {
      if (loaded) return loaded.capture(kind, raw)
      if (buffered.length < MAX_BUFFERED) buffered.push({ kind, raw })
      void load()
    },
    captureEvent(ev: WindowErrorLike) {
      if (loaded) return loaded.captureEvent(ev)
      if (buffered.length < MAX_BUFFERED) buffered.push({ kind: 'event', ev })
      void load()
    },
    flush() {
      loaded?.flush()
    }
  }

  // Component errors (render, setup, watchers, handlers) all pass NuxtRoot's onErrorCaptured,
  // which calls `vue:error`; boot and plugin failures surface as `app:error`.
  nuxtApp.hook('vue:error', (err) => reporter.capture('vue', err))
  nuxtApp.hook('app:error', (err) => reporter.capture('vue', err))

  // The app-level errorHandler, chained. Not installed before the first suspense resolve: Nuxt
  // drops its own boot-time handler there, but only if it is still the one installed — wrapping it
  // any earlier would keep it, and with it the full-page error screen, for the life of the tab.
  let chained = false
  nuxtApp.hook('app:suspense:resolve', () => {
    if (chained) return
    chained = true
    const config = nuxtApp.vueApp.config
    const previous = config.errorHandler
    const handler: VueErrorHandler = (err, instance, info) => {
      reporter.capture('vue', err)
      if (previous) return previous(err, instance, info)
      // Nothing was installed before: hand the error back, and Vue logs it exactly as it would have
      // (an error thrown by the app handler goes to its default logger).
      throw err
    }
    config.errorHandler = handler
  })

  // Errors from a widget never get here: a widget runs in a sandboxed iframe, whose errors fire on
  // its own window. `captureEvent` still drops an event that names a script outside the app's origin.
  window.addEventListener('error', (ev) => reporter.captureEvent(ev))
  window.addEventListener('unhandledrejection', (ev) => reporter.capture('rejection', ev.reason))

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') reporter.flush()
  })
  window.addEventListener('pagehide', reporter.flush)
})

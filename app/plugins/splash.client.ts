// Drives the boot splash defined in app/spa-loading-template.html.
//
// Why a plugin instead of letting Nuxt remove the template itself: the SPA loading
// template is injected INSIDE #__nuxt, and Vue's (non-hydrating) mount clears that
// root's contents — so the default behaviour rips the splash out abruptly, with no
// fade, at mount time (which is also *before* the canvas has painted). Nuxt plugins
// run before `app.mount()`, so we relocate the splash to <body> first (making it a
// sibling of #__nuxt that survives the mount), then hand off to the template script's
// finish sequence once the app has actually rendered underneath.
//
// Account switches skip the splash entirely (see spa-loading-template.html) and show
// a toast instead (01.accounts-switch-toast.client.ts).
import { nextTick, watch } from 'vue'
import { COOKIE_CONSENT_EVENT, hasCookieConsent } from '~/utils/cookieConsent'
import { ACCOUNT_SWITCH_NOTICE_KEY } from '~/composables/account/useAccounts'
import { isSettledBoot, useAppBoot } from '~/composables/account/useAppBoot'
import { appLockBootResumedAt, isAppLockHoldingBoot } from '~/utils/security/appLockGate'
import { rearmBootGate, releaseBootGate } from '~/widgets/bootGate'
import { bootActivityAt, hangDelayMs, resetBootProgress, touchBootActivity, BOOT_HANG_MS } from '~/sync/bootProgress'

export default defineNuxtPlugin((nuxtApp) => {
  // Account switch reload — no boot splash; workspace restores under a toast.
  if (import.meta.client && sessionStorage.getItem(ACCOUNT_SWITCH_NOTICE_KEY)) {
    document.getElementById('nexow-splash')?.remove()
    return
  }

  const splash = document.getElementById('nexow-splash')
  if (!splash) return

  const win = window as Window & {
    nexowSplashFinish?: (opts?: { retain?: boolean }) => void
    nexowSplashRestore?: () => void
  }

  // Move it out of #__nuxt now (pre-mount) so the mount doesn't destroy it.
  document.body.appendChild(splash)
  // The template's <style> is injected inside #__nuxt too — without this move
  // the mount destroys it, leaving the relocated splash (and the first-run
  // cookie-consent dialog, which blocks the finish sequence) invisible and
  // unstyled at the bottom of <body>.
  const splashStyles = document.getElementById('nexow-splash-styles')
  if (splashStyles) document.head.appendChild(splashStyles)

  // shellReady: Vue has mounted (suspense resolved) and painted at least once.
  // surfaceReady: the settled boot surface (workspace / auth wall / error) has
  // mounted and painted. Suspense alone is NOT enough — it resolves while the
  // page still shows the empty pending/hydrating placeholder, long before
  // AppWorkspace mounts. Fading then leaves a black stage with only the dock.
  let shellReady = false
  let surfaceReady = false
  let consented = hasCookieConsent()
  let done = false
  let wallDismissed = false
  let paintToken = 0

  // Cloud-default boot: the splash must also outlast auth resolution + cloud
  // hydration — Vue's suspense resolves long before the account's data is in
  // memory, and fading into an empty stage reads as a broken app. 'ready' and
  // 'error' are the only hard finishes; 'wall' soft-dismisses the splash (kept in
  // the DOM so a post-wall sign-in can restore it for the hydrating phase).
  const { bootState } = useAppBoot()

  const finish = () => {
    if (!shellReady || !surfaceReady || !consented) return
    const state = bootState.value

    if (state === 'wall') {
      if (!wallDismissed) {
        wallDismissed = true
        // Nothing is mounting behind the sign-in form; let go of the widget gate so a
        // stray registration can't hold a later boot's clock.
        releaseBootGate()
        win.nexowSplashFinish?.({ retain: true })
      }
      return
    }

    if (state === 'hydrating' || state === 'pending') return

    if (!['ready', 'error'].includes(state) || done) return
    // 'ready' = the data is in memory and the workspace has painted. Widgets keep
    // building their sandboxes AFTER the overlay leaves (boot posters cover the
    // boxes meanwhile) — holding the splash for them made every boot feel as slow
    // as the slowest widget.
    done = true
    win.nexowSplashFinish?.()
  }

  /** After a settled boot state, wait for that surface to mount + paint. */
  const scheduleSurfacePaint = () => {
    if (!isSettledBoot(bootState.value)) {
      surfaceReady = false
      return
    }
    const token = ++paintToken
    surfaceReady = false
    const settle = () => {
      if (token !== paintToken) return
      if (!isSettledBoot(bootState.value)) return
      surfaceReady = true
      finish()
    }
    // rAF never fires in a hidden tab, so a boot completing in the background
    // kept the splash at its cap until the tab was next focused. No paint can
    // happen while hidden (and none is needed) — settle on a timer instead, so
    // a background-loaded tab is already dressed when it's brought forward.
    if (document.visibilityState === 'hidden') {
      setTimeout(settle, 250)
      return
    }
    void nextTick(() => {
      requestAnimationFrame(() => {
        requestAnimationFrame(settle)
      })
    })
  }

  watch(bootState, (state) => {
    // A boot is starting. Anything the previous one (typically the auth wall, which
    // releases the gate to dismiss itself) left behind belongs to that boot, not this
    // one: re-arm the widget gate and the progress bar so a post-wall sign-in gets the
    // same held hand-over a signed-in reload gets.
    if (state === 'hydrating') {
      rearmBootGate()
      resetBootProgress()
    }
    // Only restore when the splash was actually soft-dismissed for the wall.
    // A brief pending→wall→hydrating race (session present, claims lagging) used
    // to call restore whenever prev==='wall', which RESET the progress bar to 0%
    // and read as a second full load even though the overlay never left.
    if (state === 'hydrating' && wallDismissed) {
      paintToken++
      surfaceReady = false
      wallDismissed = false
      win.nexowSplashRestore?.()
      return
    }
    if (isSettledBoot(state)) {
      scheduleSurfacePaint()
    } else {
      paintToken++
      surfaceReady = false
    }
  })

  const markShellReady = () => {
    shellReady = true
    // Boot may already be settled (e.g. signed-out → wall during plugin setup).
    if (isSettledBoot(bootState.value)) scheduleSurfacePaint()
    finish()
  }

  const onConsent = () => {
    consented = true
    finish()
  }

  if (!consented) {
    window.addEventListener(COOKIE_CONSENT_EVENT, onConsent, { once: true })
  }

  // Shell gate: Vue has mounted. The settled-surface paint is scheduled separately
  // when bootState lands on ready/wall/error — suspense often fires against the
  // empty pending placeholder, which is not a surface we can fade into.
  // Hidden tabs get a timer instead of rAF (frozen while backgrounded — the
  // 10s safety net was the only thing ending a background boot's splash).
  nuxtApp.hook('app:suspense:resolve', () => {
    if (document.visibilityState === 'hidden') {
      setTimeout(markShellReady, 250)
      return
    }
    requestAnimationFrame(() => requestAnimationFrame(markShellReady))
  })

  // Safety net: never let the splash get stuck if the resolve hook never fires.
  // Still blocked on first-run cookie consent.
  setTimeout(markShellReady, 10000)

  // Hard fallback for a boot that has gone SILENT, not one that is merely slow.
  //
  // The old clock was a single 30s setTimeout from plugin start. On a phone that
  // is the common case, not the failure: the radio takes a few seconds to wake,
  // a page of widget source takes longer than on wifi, and iOS freezes the
  // process the moment the user glances at another app — then, on thaw, the
  // timer fires immediately because wall-clock time passed while the boot was
  // suspended. The splash dropped into "Could not load your workspace" over a
  // boot that was about to finish. Try again then joined that same in-flight
  // attempt, so the button did nothing until the hung request finally died.
  //
  // The clock now measures visible silence since the last sign of life (a phase,
  // a page, coming back to the tab, the PIN glass coming down). A hidden tab and
  // a locked device never trip it. Normal errors still settle through the auth
  // plugin long before this; 'wall' is a settled surface, not a hang.
  const bootOpenedAt = Date.now()
  touchBootActivity(bootOpenedAt)
  let hangTimer: ReturnType<typeof setTimeout> | null = null
  const scheduleHangCheck = (delay: number) => {
    if (hangTimer) clearTimeout(hangTimer)
    hangTimer = setTimeout(() => {
      hangTimer = null
      if (done || isSettledBoot(bootState.value)) return
      const wait = hangDelayMs({
        now: Date.now(),
        // Activity stays 0 only if nothing has reported in since this plugin
        // started — measure silence from the open, not from "right now", or a
        // boot that never touches the clock would re-arm forever.
        since: bootActivityAt() || bootOpenedAt,
        hidden: document.visibilityState === 'hidden',
        appLockHolding: isAppLockHoldingBoot(),
        lockResumedAt: appLockBootResumedAt()
      })
      if (wait > 0) {
        scheduleHangCheck(wait)
        return
      }
      bootState.value = 'error'
      scheduleSurfacePaint()
    }, delay)
  }
  scheduleHangCheck(BOOT_HANG_MS)

  // Coming back to a frozen phone is a new start, not "the 30s already elapsed".
  // Touching activity and re-arming here also cancels a timer that expired while
  // the process was suspended and is queued to fire in this same turn.
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'visible') return
    touchBootActivity()
    if (!done && !isSettledBoot(bootState.value)) scheduleHangCheck(BOOT_HANG_MS)
  })
})

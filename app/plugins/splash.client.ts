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
import { watch } from 'vue'
import { COOKIE_CONSENT_EVENT, hasCookieConsent } from '~/utils/cookieConsent'
import { ACCOUNT_SWITCH_NOTICE_KEY } from '~/composables/account/useAccounts'
import { useAppBoot } from '~/composables/account/useAppBoot'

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

  let ready = false
  let consented = hasCookieConsent()
  let done = false
  let wallDismissed = false

  // Cloud-default boot: the splash must also outlast auth resolution + cloud
  // hydration — Vue's suspense resolves long before the account's data is in
  // memory, and fading into an empty stage reads as a broken app. 'ready' and
  // 'error' are the only hard finishes; 'wall' soft-dismisses the splash (kept in
  // the DOM so a post-wall sign-in can restore it for the hydrating phase).
  const { bootState } = useAppBoot()

  const finish = () => {
    if (!ready || !consented) return
    const state = bootState.value

    if (state === 'wall') {
      if (!wallDismissed) {
        wallDismissed = true
        win.nexowSplashFinish?.({ retain: true })
      }
      return
    }

    if (state === 'hydrating') return

    if (!['ready', 'error'].includes(state) || done) return
    done = true
    win.nexowSplashFinish?.()
  }

  watch(bootState, (state, prev) => {
    if (state === 'hydrating' && (wallDismissed || prev === 'wall')) {
      wallDismissed = false
      win.nexowSplashRestore?.()
    }
    finish()
  })

  const markReady = () => {
    ready = true
    finish()
  }

  const onConsent = () => {
    consented = true
    finish()
  }

  if (!consented) {
    window.addEventListener(COOKIE_CONSENT_EVENT, onConsent, { once: true })
  }

  // Finish once the initial render has resolved and the browser has had two frames
  // to paint the real UI underneath, so the crossfade is seamless rather than a
  // fade-to-blank-then-content.
  nuxtApp.hook('app:suspense:resolve', () => {
    requestAnimationFrame(() => requestAnimationFrame(markReady))
  })

  // Safety net: never let the splash get stuck if the resolve hook never fires.
  // Still blocked on first-run cookie consent.
  setTimeout(markReady, 10000)

  // Hard fallback for a hung boot (hydration request that never settles): surface
  // the error stage rather than an eternal splash. Normal errors settle to 'error'
  // through the auth plugin long before this. 'wall' is a settled surface, not a
  // hang — a signed-out user reading the sign-in form must not be flipped onto the
  // offline-error screen just for taking longer than the timer.
  setTimeout(() => {
    const state = bootState.value
    if (!done && !['wall', 'ready', 'error'].includes(state)) {
      bootState.value = 'error'
      finish()
    }
  }, 30000)
})

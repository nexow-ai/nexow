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
// Account switches set `nexow-accounts-switching` in sessionStorage; the template
// script replaces the splash with #nexow-account-switch-boot instead. Nothing to
// drive here — SwitchOverlay removes the boot node once Vue is up.
import { COOKIE_CONSENT_EVENT, hasCookieConsent } from '~/utils/cookieConsent'

export default defineNuxtPlugin((nuxtApp) => {
  const accountSwitchBoot = document.getElementById('nexow-account-switch-boot')
  if (accountSwitchBoot) {
    // Pre-mount relocate — same reason as the boot splash (Vue wipes #__nuxt).
    document.body.appendChild(accountSwitchBoot)
    return
  }

  const splash = document.getElementById('nexow-splash')
  if (!splash) return

  const win = window as Window & { nexowSplashFinish?: () => void }

  // Move it out of #__nuxt now (pre-mount) so the mount doesn't destroy it.
  document.body.appendChild(splash)

  let ready = false
  let consented = hasCookieConsent()
  let done = false

  const finish = () => {
    if (done || !ready || !consented) return
    done = true
    win.nexowSplashFinish?.()
  }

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
})

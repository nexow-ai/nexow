// Drives the boot splash defined in app/spa-loading-template.html.
//
// Why a plugin instead of letting Nuxt remove the template itself: the SPA loading
// template is injected INSIDE #__nuxt, and Vue's (non-hydrating) mount clears that
// root's contents — so the default behaviour rips the splash out abruptly, with no
// fade, at mount time (which is also *before* the canvas has painted). Nuxt plugins
// run before `app.mount()`, so we relocate the splash to <body> first (making it a
// sibling of #__nuxt that survives the mount), then fade + remove it once the app
// has actually rendered. The result: instant paint on first load, then a smooth
// hand-off to the real UI.
import { COOKIE_CONSENT_EVENT, hasCookieConsent } from '~/utils/cookieConsent'

export default defineNuxtPlugin((nuxtApp) => {
  const splash = document.getElementById('nexow-splash')
  if (!splash) return

  const win = window as Window & { nexowSplashSetProgress?: (value: number) => void }

  // Move it out of #__nuxt now (pre-mount) so the mount doesn't destroy it.
  document.body.appendChild(splash)

  let ready = false
  let consented = hasCookieConsent()
  let done = false

  const remove = () => {
    if (done || !ready || !consented) return
    done = true
    win.nexowSplashSetProgress?.(100)

    setTimeout(() => {
      splash.classList.add('nexow-splash--hide')
      const drop = () => splash.remove()
      splash.addEventListener('transitionend', drop, { once: true })
      // Fallback: transitionend can be skipped (reduced-motion, interrupted, display
      // changes) — make sure the node is always cleaned up shortly after the fade.
      setTimeout(drop, 700)
    }, 280)
  }

  const markReady = () => {
    ready = true
    remove()
  }

  const onConsent = () => {
    consented = true
    remove()
  }

  if (!consented) {
    window.addEventListener(COOKIE_CONSENT_EVENT, onConsent, { once: true })
  }

  // Fade once the initial render has resolved and the browser has had two frames
  // to paint the real UI underneath, so the crossfade is seamless rather than a
  // fade-to-blank-then-content.
  nuxtApp.hook('app:suspense:resolve', () => {
    requestAnimationFrame(() => requestAnimationFrame(markReady))
  })

  // Safety net: never let the splash get stuck if the resolve hook never fires.
  // Still blocked on first-run cookie consent.
  setTimeout(markReady, 10000)
})

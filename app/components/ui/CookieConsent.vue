<script setup lang="ts">
// First-run cookie consent, rendered by the app itself.
//
// The consent card used to live only inside the boot splash
// (app/spa-loading-template.html). Since the splash left the build (nuxt.config.ts,
// spaLoadingTemplate: false unless NUXT_SPLASH=1) nothing asked for consent any
// more — and the auth wall holds its sign-in modal until consent exists
// (AuthWall.vue), so a browser that had never accepted on this origin was left on an
// empty wall with no way to sign in.
//
// This is the same gate with the same contract: accepting stores the flag
// (acceptCookieConsent) and dispatches COOKIE_CONSENT_EVENT, which the auth wall and
// the splash plugin already listen for. A comparison build that still injects the
// splash shows the splash's own card, so this one stands down when that exists.
import { COOKIE_CONSENT_EVENT, acceptCookieConsent, hasCookieConsent } from '~/utils/cookieConsent'

const { t } = useI18n({ useScope: 'global' })

const visible = ref(false)

const hide = () => {
  visible.value = false
}

onMounted(() => {
  if (hasCookieConsent() || document.getElementById('nexow-cookie-consent')) return
  visible.value = true
  window.addEventListener(COOKIE_CONSENT_EVENT, hide, { once: true })
})

onBeforeUnmount(() => {
  window.removeEventListener(COOKIE_CONSENT_EVENT, hide)
})

function accept() {
  acceptCookieConsent()
  hide()
  window.dispatchEvent(new Event(COOKIE_CONSENT_EVENT))
}
</script>

<template>
  <div
    v-if="visible"
    class="pointer-events-none fixed inset-0 z-[100] flex items-center justify-center p-4"
  >
    <div
      role="dialog"
      aria-modal="false"
      aria-labelledby="cookie-consent-message"
      class="pointer-events-auto w-full max-w-sm rounded-xl border border-default bg-default/95 p-4 text-center shadow-xl backdrop-blur"
    >
      <p id="cookie-consent-message" class="text-sm text-toned">
        {{ t('common.cookieConsent.message') }}
      </p>
      <div class="mt-3 flex flex-wrap items-center justify-center gap-x-4 gap-y-2">
        <a
          href="/docs/privacy"
          target="_blank"
          rel="noopener noreferrer"
          class="text-sm font-medium text-muted underline underline-offset-2 hover:text-highlighted"
        >{{ t('common.cookieConsent.privacy') }}</a>
        <UButton
          :label="t('common.cookieConsent.accept')"
          size="sm"
          class="rounded-full px-4"
          autofocus
          @click="accept"
        />
      </div>
    </div>
  </div>
</template>

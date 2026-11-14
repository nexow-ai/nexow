// Downloads a non-bundled locale's messages right before @nuxtjs/i18n switches to it
// (see modules/remote-locales/index.ts). `i18n:beforeLocaleSwitch` is awaited by the
// module ahead of the switch — including the initial one from the cookie — so the
// first frame in that language already has its strings.
//
// Client only. On the server (SSR'd public pages) a remote locale renders through
// fallbackLocale (en) until the client takes over.

import type { Composer } from 'vue-i18n'
import { defineNuxtPlugin } from '#imports'
import { remoteLocaleUrls } from '#build/remote-locales.mjs'

export default defineNuxtPlugin({
  name: 'nexow:remote-locales',
  setup(nuxtApp) {
    if (!import.meta.client) return
    const loads = new Map<string, Promise<void>>()

    function load(code: string): Promise<void> {
      const url = remoteLocaleUrls[code]
      if (!url) return Promise.resolve()
      let pending = loads.get(code)
      if (!pending) {
        pending = $fetch<Record<string, unknown>>(url, { responseType: 'json' })
          .then((messages) => {
            ;(nuxtApp.$i18n as Composer).mergeLocaleMessage(code, messages)
          })
          .catch((err) => {
            // Forget the failure so the next switch retries; the UI meanwhile falls
            // back to English through fallbackLocale.
            loads.delete(code)
            console.warn(`[nexow] could not download the "${code}" messages`, err)
          })
        loads.set(code, pending)
      }
      return pending
    }

    nuxtApp.hook('i18n:beforeLocaleSwitch', async ({ newLocale }) => {
      await load(newLocale)
    })
  }
})

// Make the UI language travel with the account.
//
// @nuxtjs/i18n persists the chosen locale in a COOKIE (see nuxt.config i18n
// .detectBrowserLanguage.useCookie / cookieKey `nexow-locale`). The cloud-sync and
// backup bundle capture localStorage + IndexedDB — NOT cookies — so without this the
// language a user picks in Settings never reaches their other devices.
//
// Fix: mirror the active locale into a `nexow-`-prefixed localStorage key so it rides
// along in every snapshot (exportBundle → dumpLocal), and re-apply a pulled/restored
// locale on boot. localStorage wins over the cookie here: a snapshot pulled from
// another device writes `nexow-locale` (importBundle) then reloads, and this adopts
// it so the synced language actually takes effect. setLocale() also rewrites the
// cookie, so the two stay consistent afterwards.

import type { Composer } from 'vue-i18n'
import { APP_LOCALES } from '~~/i18n/locale-manifest'

const KEY = 'nexow-locale'

export default defineNuxtPlugin(async (nuxtApp) => {
  if (!import.meta.client) return
  const i18n = nuxtApp.$i18n as Composer & { setLocale: (l: string) => Promise<void> }

  // Adopt a synced/restored preference when it differs from what the cookie booted.
  // Awaited so the locale (and its lazily-loaded messages) settle before we mirror
  // the value forward — otherwise the immediate watch below could persist the stale
  // pre-switch locale and clobber the synced choice.
  try {
    const saved = localStorage.getItem(KEY)
    // Not `availableLocales`: that lists only locales whose messages are loaded, and
    // the non-English ones are downloaded by the switch itself.
    const codes: readonly string[] = APP_LOCALES.map(l => l.code)
    if (saved && saved !== i18n.locale.value && codes.includes(saved)) {
      await i18n.setLocale(saved)
    }
  } catch { /* private mode / storage unavailable — fall back to the cookie */ }

  // Persist forward so any later language change is captured by the next snapshot.
  watch(
    () => i18n.locale.value,
    (v) => { try { if (v) localStorage.setItem(KEY, v) } catch { /* ignore */ } },
    { immediate: true }
  )
})

// Show a persistent toast after an account-switch RELOAD while theme + profile load.
// Only the reload-based flows (privacy-mode targets, in-place-swap fallbacks) pass
// through here — cloud-mode switches swap in place and show the toast themselves.
// The notice key is written before reload (see useAccounts); dismissed by the auth
// plugin once the switched-in account is ready.
import type { Composer } from 'vue-i18n'
import {
  ACCOUNT_SWITCH_NOTICE_KEY,
  ACCOUNT_SWITCH_TOAST_ID
} from '~/composables/account/useAccounts'

export default defineNuxtPlugin((nuxtApp) => {
  let label: string | null = null
  try {
    label = sessionStorage.getItem(ACCOUNT_SWITCH_NOTICE_KEY)
  } catch { /* private mode */ }
  if (!label) return

  const toast = useToast()
  // `useI18n()` may only be called inside a component setup — in a plugin it throws
  // "Must be called at the top of a `setup` function". Reach the global composer via
  // the Nuxt app instead (same pattern as locale-persist.client.ts).
  const { t } = nuxtApp.$i18n as Composer

  toast.add({
    id: ACCOUNT_SWITCH_TOAST_ID,
    title: t('account.switcher.switchingTo', { account: label }),
    color: 'info',
    icon: 'i-lucide-circle-user',
    duration: 0,
    close: false
  })
})

// Show a persistent toast after an account-switch reload while theme + profile load.
// The notice key is written before reload (see useAccounts); dismissed by the auth
// plugin once the switched-in account is ready.
import {
  ACCOUNT_SWITCH_NOTICE_KEY,
  ACCOUNT_SWITCH_TOAST_ID
} from '~/composables/account/useAccounts'

export default defineNuxtPlugin(() => {
  let label: string | null = null
  try {
    label = sessionStorage.getItem(ACCOUNT_SWITCH_NOTICE_KEY)
  } catch { /* private mode */ }
  if (!label) return

  const toast = useToast()
  const { t } = useI18n()

  toast.add({
    id: ACCOUNT_SWITCH_TOAST_ID,
    title: t('account.switcher.switchingTo', { account: label }),
    color: 'info',
    icon: 'i-lucide-circle-user',
    duration: 0,
    close: false
  })
})

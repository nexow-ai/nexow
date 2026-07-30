// Product-tips preference + deactivate confirmation. Tips stay on by default;
// the toast's "turn off" action opens a confirm modal, and Settings → General
// can turn them back on.

import { usePersistedBooleanState } from '~/composables/ui-chrome/usePersistedState'

export const TIPS_ENABLED_KEY = 'nexow-tips-enabled'

export function useTips() {
  const tipsEnabled = usePersistedBooleanState(TIPS_ENABLED_KEY, true)
  const deactivateConfirmOpen = useState('nexow-tips-deactivate-open', () => false)

  function requestDeactivate() {
    deactivateConfirmOpen.value = true
  }

  function disableTips() {
    tipsEnabled.value = false
    deactivateConfirmOpen.value = false
  }

  function enableTips() {
    tipsEnabled.value = true
  }

  return {
    tipsEnabled,
    deactivateConfirmOpen,
    requestDeactivate,
    disableTips,
    enableTips
  }
}

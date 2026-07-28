// The install/uninstall interaction around a community theme card, shared by the
// two surfaces that render one (Themes panel → Discover, Marketplace → Themes tab)
// so their behaviour can never drift: signed-out taps open the auth modal, the
// MAX_THEMES cap warns instead of silently failing, and a successful install
// confirms with the installed theme's name.

import { MAX_THEMES } from '~/themes/contract'
import { notify } from '~/utils/notify'

export function useSharedThemeInstall() {
  const { t } = useI18n({ useScope: 'global' })
  const store = useThemes()
  const auth = useAuth()
  const { openAuth } = useAuthModal()

  const installing = ref<string | null>(null)

  async function install(id: string) {
    if (!auth.userId.value) {
      // Claims can lag the live session by a beat — only prompt when truly signed out.
      if (!auth.isAuthenticated.value) openAuth('email')
      return
    }
    if (store.atCap.value) {
      notify({
        level: 'warn',
        title: t('themes.capReached'),
        description: t('themes.capReachedHint', { max: MAX_THEMES })
      })
      return
    }
    installing.value = id
    try {
      const installed = await store.installSharedTheme(id)
      if (installed) {
        notify({
          level: 'success',
          title: t('themes.installed'),
          description: t('themes.installedDescription', { name: installed.name })
        })
      }
    } finally {
      installing.value = null
    }
  }

  async function uninstall(id: string) {
    if (!auth.userId.value) {
      if (!auth.isAuthenticated.value) openAuth('email')
      return
    }
    await store.uninstallSharedTheme(id)
  }

  return { installing, install, uninstall }
}

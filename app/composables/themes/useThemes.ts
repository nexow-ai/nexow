// Client store for Themes. Named themes live in useAppearance (one synced
// localStorage key per theme via ~/themes/themeStore); this composable adds the
// cloud-marketplace half: publishing a theme to `shared_themes` and installing
// community themes into the local library (cap-checked + sanitized).

import { MAX_THEMES, isValidThemeName, type UserTheme, type SharedTheme } from '~/themes/contract'
import { useAppearance, canonicalLook, type AppearancePrefs } from '~/composables/settings/useAppearance'
import type { Json } from '~/types/database.types'

type SharedThemeFeedRow = {
  id: string
  profile_id: string
  name: string
  description: string | null
  prefs: Json
  install_count: number
  created_at: string
  author_username: string | null
  author_display_name: string | null
  author_avatar_url: string | null
  is_installed: boolean
}

function mapFeedRow(row: SharedThemeFeedRow): SharedTheme {
  return {
    id: row.id,
    profileId: row.profile_id,
    name: row.name,
    description: row.description,
    prefs: canonicalLook(row.prefs),
    installCount: row.install_count,
    createdAt: row.created_at,
    authorUsername: row.author_username ?? '',
    authorDisplayName: row.author_display_name ?? '',
    authorAvatarUrl: row.author_avatar_url,
    isInstalled: row.is_installed
  }
}

export function useThemes() {
  const client = useSupabaseClient()
  const auth = useAuth()
  const appearance = useAppearance()
  const sharedThemes = useState<SharedTheme[]>('shared-themes', () => [])
  const sharedLoaded = useState<boolean>('shared-themes-loaded', () => false)

  // The local library IS useAppearance's userThemes — one source of truth.
  const themes = appearance.userThemes
  const atCap = computed(() => themes.value.length >= MAX_THEMES)

  async function loadSharedThemes() {
    try {
      const { data, error } = await client.rpc('shared_themes_feed', {
        p_before: null,
        p_limit: 50
      })

      if (error) throw error
      sharedThemes.value = (data ?? []).map((row) => mapFeedRow(row))
    } catch (err) {
      console.error('Failed to load shared themes:', err)
    } finally {
      sharedLoaded.value = true
    }
  }

  /** Snapshot the current appearance as a new named theme. Null when the name is
   *  invalid or the cap is reached. */
  function create(name: string): UserTheme | null {
    if (!isValidThemeName(name)) return null
    return appearance.addUserTheme(name.trim(), appearance.prefs.value)
  }

  function rename(id: string, name: string): void {
    if (!isValidThemeName(name)) return
    appearance.renameUserTheme(id, name.trim())
  }

  function setDescription(id: string, description: string | null): void {
    appearance.patchUserTheme(id, { description: description?.trim() || null })
  }

  function duplicate(id: string, newName: string): UserTheme | null {
    if (!isValidThemeName(newName)) return null
    return appearance.duplicateUserTheme(id, newName.trim())
  }

  function remove(id: string): void {
    appearance.deleteUserTheme(id)
  }

  // Publishing a theme to the community marketplace (creates a new shared_theme row).
  // After publishing, the theme is visible to other users and can be installed.
  async function publishTheme(id: string, description?: string): Promise<SharedTheme | null> {
    const cur = themes.value.find((t) => t.id === id)
    const profileId = auth.userId.value
    if (!cur || !profileId) return null

    try {
      const { data, error } = await client
        .from('shared_themes')
        .insert({
          profile_id: profileId,
          name: cur.name,
          description: description || cur.description || null,
          prefs: canonicalLook(cur.prefs) as unknown as Json
        })
        .select()
        .single()

      if (error) throw error

      const published = mapFeedRow({
        ...data,
        author_username: null,
        author_display_name: null,
        author_avatar_url: null,
        is_installed: false,
        prefs: data.prefs
      })
      // Mark local theme as shared
      appearance.patchUserTheme(id, { isShared: true, description: description?.trim() || cur.description })
      return published
    } catch (err) {
      console.error('Failed to publish theme:', err)
      return null
    }
  }

  // Installing a shared theme (copies it into the user's local themes library,
  // sanitized and cap-checked like any other create).
  async function installSharedTheme(sharedThemeId: string): Promise<UserTheme | null> {
    if (atCap.value) return null
    try {
      const { data, error } = await client
        .rpc('install_shared_theme', { p_theme_id: sharedThemeId })

      if (error) throw error

      const shared = sharedThemes.value.find((t) => t.id === sharedThemeId)
      const payload = data as { prefs?: unknown, name?: unknown } | null
      const name = shared?.name
        || (typeof payload?.name === 'string' && payload.name.trim() ? payload.name : 'Installed theme')
      const prefs = canonicalLook(payload?.prefs ?? appearance.prefs.value) as AppearancePrefs
      const installed = appearance.addUserTheme(name, prefs)
      if (installed && shared?.description) {
        appearance.patchUserTheme(installed.id, { description: shared.description })
      }

      // Update shared themes list to mark as installed
      sharedThemes.value = sharedThemes.value.map((t) =>
        t.id === sharedThemeId ? { ...t, isInstalled: true } : t
      )

      return installed
    } catch (err) {
      console.error('Failed to install shared theme:', err)
      return null
    }
  }

  async function uninstallSharedTheme(sharedThemeId: string): Promise<void> {
    try {
      const { error } = await client
        .rpc('uninstall_shared_theme', { p_theme_id: sharedThemeId })

      if (error) throw error

      sharedThemes.value = sharedThemes.value.map((t) =>
        t.id === sharedThemeId ? { ...t, isInstalled: false } : t
      )
    } catch (err) {
      console.error('Failed to uninstall shared theme:', err)
    }
  }

  return {
    themes,
    atCap,
    sharedThemes,
    sharedLoaded,
    loadSharedThemes,
    create,
    rename,
    setDescription,
    duplicate,
    remove,
    publishTheme,
    installSharedTheme,
    uninstallSharedTheme
  }
}

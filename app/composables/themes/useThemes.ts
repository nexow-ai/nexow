// Client store for Themes — local-first (IndexedDB via themeDb), with cloud marketplace
// integration for sharing and discovering themes. Local themes are created/edited locally
// and can optionally be published to the community marketplace.

import { makeTheme, isValidThemeName, type Theme, type SharedTheme } from '~/themes/contract'
import { listThemes, putTheme, deleteTheme } from '~/themes/themeDb'
import { useAppearance, type AppearancePrefs } from '~/composables/settings/useAppearance'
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
    prefs: row.prefs as unknown as AppearancePrefs,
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
  const themes = useState<Theme[]>('themes', () => [])
  const sharedThemes = useState<SharedTheme[]>('shared-themes', () => [])
  const loaded = useState<boolean>('themes-loaded', () => false)
  const sharedLoaded = useState<boolean>('shared-themes-loaded', () => false)

  const { prefs: currentAppearance } = useAppearance()

  async function load() {
    themes.value = await listThemes()
    loaded.value = true
  }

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

  async function create(name: string): Promise<Theme | null> {
    if (!isValidThemeName(name)) return null

    const theme = makeTheme(
      crypto.randomUUID(),
      name,
      JSON.parse(JSON.stringify(currentAppearance.value)), // snapshot current appearance
      Date.now()
    )

    await putTheme(theme)
    themes.value = [theme, ...themes.value]
    return theme
  }

  async function update(
    id: string,
    patch: Partial<Pick<Theme, 'name' | 'description' | 'prefs' | 'isShared'>>
  ): Promise<void> {
    const cur = themes.value.find((t) => t.id === id)
    if (!cur) return

    const next: Theme = {
      ...cur,
      ...patch,
      updatedAt: Date.now()
    }

    await putTheme(next)
    themes.value = themes.value.map((t) => (t.id === id ? next : t))
  }

  async function rename(id: string, name: string): Promise<void> {
    if (!isValidThemeName(name)) return
    const cur = themes.value.find((t) => t.id === id)
    if (cur && name !== cur.name) {
      await update(id, { name })
    }
  }

  async function setDescription(id: string, description: string | null): Promise<void> {
    await update(id, { description: description?.trim() || null })
  }

  async function duplicate(id: string, newName: string): Promise<Theme | null> {
    const cur = themes.value.find((t) => t.id === id)
    if (!cur || !isValidThemeName(newName)) return null

    const dup = makeTheme(
      crypto.randomUUID(),
      newName,
      JSON.parse(JSON.stringify(cur.prefs)),
      Date.now()
    )

    await putTheme(dup)
    themes.value = [dup, ...themes.value]
    return dup
  }

  async function remove(id: string): Promise<void> {
    await deleteTheme(id)
    themes.value = themes.value.filter((t) => t.id !== id)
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
          prefs: cur.prefs as unknown as Json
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
      await update(id, { isShared: true })
      return published
    } catch (err) {
      console.error('Failed to publish theme:', err)
      return null
    }
  }

  // Installing a shared theme (copies it into the user's local themes library).
  async function installSharedTheme(sharedThemeId: string): Promise<Theme | null> {
    try {
      const { data, error } = await client
        .rpc('install_shared_theme', { p_theme_id: sharedThemeId })

      if (error) throw error

      // Create a local copy of the installed theme
      const payload = data as { prefs?: AppearancePrefs } | null
      const installed = makeTheme(
        crypto.randomUUID(),
        `Installed - ${sharedThemeId}`, // will be renamed by user
        payload?.prefs ?? currentAppearance.value,
        Date.now()
      )

      await putTheme(installed)
      themes.value = [installed, ...themes.value]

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
    sharedThemes,
    loaded,
    sharedLoaded,
    load,
    loadSharedThemes,
    create,
    update,
    rename,
    setDescription,
    duplicate,
    remove,
    publishTheme,
    installSharedTheme,
    uninstallSharedTheme
  }
}

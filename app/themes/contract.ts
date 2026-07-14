// Theme domain model: shareable appearance themes with full experience (colors, fonts, radius, density, etc.)
// A theme is one JSON config — a full AppearancePrefs snapshot holding BOTH the light and dark
// ThemeDef plus the structural settings — so applying it defines the whole UI while the
// light/dark color-mode toggle stays independent.

import type { AppearancePrefs } from '~/composables/settings/useAppearance'

/** Hard cap on user themes. Enforced on create/duplicate/import/install. */
export const MAX_THEMES = 7

/** A user-created theme (local or installed from the marketplace). */
export interface UserTheme {
  id: string
  name: string
  description: string | null
  isShared: boolean // true if published to community marketplace
  createdAt: number
  updatedAt: number
  /** The "look": canonicalized via canonicalLook (mode 'system', activePreset null). */
  prefs: AppearancePrefs
}

/** A shared theme from the community marketplace with author info and install status. */
export interface SharedTheme {
  id: string
  profileId: string
  name: string
  description: string | null
  prefs: AppearancePrefs
  installCount: number
  createdAt: string
  authorUsername: string
  authorDisplayName: string
  authorAvatarUrl: string | null
  isInstalled: boolean
}

/** Check if a theme name is valid (non-empty after trim). */
export function isValidThemeName(name: string): boolean {
  return name.trim().length > 0
}

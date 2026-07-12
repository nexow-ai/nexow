// Theme domain model: shareable appearance themes with full experience (colors, fonts, radius, density, etc.)
// Mirrors Agent pattern — local-first with cloud marketplace integration.

import type { AppearancePrefs } from '~/composables/settings/useAppearance'

/** A user-created theme (local or shared). Full AppearancePrefs makes it a complete experience. */
export interface Theme {
  id: string
  name: string
  description: string | null
  prefs: AppearancePrefs
  isShared: boolean // true if published to community marketplace
  createdAt: number
  updatedAt: number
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

/** Create a new local theme. */
export function makeTheme(
  id: string,
  name: string,
  prefs: AppearancePrefs,
  createdAt: number = Date.now()
): Theme {
  return {
    id,
    name,
    description: null,
    prefs: JSON.parse(JSON.stringify(prefs)), // deep clone
    isShared: false,
    createdAt,
    updatedAt: createdAt
  }
}

/** Check if a theme name is valid (non-empty after trim). */
export function isValidThemeName(name: string): boolean {
  return name.trim().length > 0
}

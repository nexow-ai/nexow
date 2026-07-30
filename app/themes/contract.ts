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

// A community theme used to be its own thing (`shared_themes`, its own cards, its
// own install path). Themes are now ordinary marketplace assets — same catalogue,
// same lineage, same option to carry a price — so the shape that described one
// lives in app/marketplace/themeAssets.ts (ThemeAssetArtifact) instead. The
// shared_themes TABLE is retained for its data, which the paid-marketplace
// migration backfilled into marketplace_assets.


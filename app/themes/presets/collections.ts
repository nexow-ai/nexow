// The shelves of the template gallery. Order here is the chip order in the UI.
// `premium` is the one shelf allowed to reach above the free tier — its cards
// always paint the full look and open the plans upgrade until the account can
// render it.

export const PRESET_COLLECTIONS = ['minimal', 'moody', 'soft', 'vivid', 'premium'] as const
export type PresetCollection = (typeof PRESET_COLLECTIONS)[number]

/** Lucide icon per shelf, for the gallery chips. */
export const PRESET_COLLECTION_ICONS: Record<PresetCollection, string> = {
  minimal: 'i-lucide-square',
  moody: 'i-lucide-moon-star',
  soft: 'i-lucide-feather',
  vivid: 'i-lucide-zap',
  premium: 'i-lucide-sparkles'
}

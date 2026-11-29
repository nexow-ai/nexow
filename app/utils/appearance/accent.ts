// Accent colour tables and resolvers, split out of useAppearance so DOM-free leaves
// (~/widgets/theme) can resolve a theme's accent without pulling in Nuxt. Re-exported
// by ~/composables/settings/useAppearance, so existing imports keep working.
import type { Accent, GradientAccent, GradientAccentDef, Palette } from '~/composables/settings/useAppearance'

// Representative 500-shade hex per palette, used ONLY for the picker swatches —
// Tailwind's --color-* vars aren't exposed as standalone CSS variables here, so
// the actual theming goes through Nuxt UI's appConfig, not these values.
export const PALETTE_HEX: Record<Palette, string> = {
  red: '#ef4444', orange: '#f97316', amber: '#f59e0b', yellow: '#eab308', lime: '#84cc16',
  green: '#22c55e', emerald: '#10b981', teal: '#14b8a6', cyan: '#06b6d4', sky: '#0ea5e9',
  blue: '#3b82f6', indigo: '#6366f1', violet: '#8b5cf6', purple: '#a855f7', fuchsia: '#d946ef',
  pink: '#ec4899', rose: '#f43f5e'
}

export const GRADIENT_ACCENT_DEFS: Record<GradientAccent, GradientAccentDef> = {
  aurora: { from: '#22d3ee', mid: '#5b8cff', to: '#b072ff' },
  ocean: { from: '#06b6d4', to: '#1d4ed8' },
  sunset: { from: '#f97316', to: '#ec4899' },
  forest: { from: '#65a30d', to: '#047857' },
  fire: { from: '#ef4444', to: '#f59e0b' },
  lavender: { from: '#8b5cf6', to: '#ec4899' },
  mint: { from: '#10b981', to: '#0284c7' },
  candy: { from: '#d946ef', to: '#f43f5e' },
  nexow: { from: '#0f766e', to: '#15803d' },
  peach: { from: '#fb923c', to: '#f472b6' },
  glacier: { from: '#22d3ee', to: '#4f46e5' },
  ember: { from: '#dc2626', to: '#ea580c' },
  neon: { from: '#a3e635', to: '#22d3ee' },
  dusk: { from: '#6366f1', to: '#f43f5e' },
  sage: { from: '#22c55e', to: '#0e7490' },
  berry: { from: '#be185d', to: '#7c3aed' },
  honey: { from: '#fbbf24', to: '#f97316' },
  coral: { from: '#f43f5e', to: '#fb923c' },
  electric: { from: '#0ea5e9', to: '#d946ef' },
  moss: { from: '#16a34a', to: '#4d7c0f' },
  rosegold: { from: '#f43f5e', to: '#eab308' },
  midnight: { from: '#312e81', to: '#06b6d4' },
  tropical: { from: '#2dd4bf', to: '#facc15' },
  wine: { from: '#881337', to: '#6d28d9' },
  skyflare: { from: '#38bdf8', to: '#f472b6' },
  copper: { from: '#b45309', to: '#ef4444' },
  prism: { from: '#22d3ee', mid: '#8b5cf6', to: '#ec4899' },
  horizon: { from: '#f97316', mid: '#ec4899', to: '#8b5cf6' },
  citrus: { from: '#facc15', mid: '#84cc16', to: '#22c55e' }
}

/** The gradient definition behind any gradient-flavoured accent. */
export function accentGradientDef(accent: Accent): GradientAccentDef | null {
  if (accent.type === 'gradient') return GRADIENT_ACCENT_DEFS[accent.name]
  if (accent.type === 'customGradient') {
    return { from: accent.from, to: accent.to, mid: accent.mid ?? undefined, angle: accent.angle }
  }
  return null
}

/** Representative hex for swatches / boot splash (first gradient stop). */
export function resolveAccentHex(accent: Accent): string {
  if (accent.type === 'palette') return PALETTE_HEX[accent.name]
  if (accent.type === 'custom') return accent.hex
  return accentGradientDef(accent)!.from
}

// Resolve and apply appearance presets on a user's public profile page without
// touching the viewer's personal theme in localStorage.

import {
  DENSITIES,
  DEFAULT_NEUTRAL,
  MONO_FONTS,
  RADII,
  SANS_FONTS,
  defaultAppearance,
  type AppearancePrefs,
  type ThemeDef
} from '~/composables/settings/useAppearance'
import { applyPreset, PRESETS } from '~/utils/appearance/appearancePresets'
import { SHADES, neutralRampFromHex, paletteRamp, rampFromHex } from '~/utils/appearance/colorRamp'

export const PROFILE_PAGE_SCOPE = '#public-profile-page'
export const PROFILE_PAGE_STYLE_ID = 'nexow-profile-page-appearance'
export const DEFAULT_PROFILE_THEME_PRESET = 'nexow'

export type ProfileThemePresetId = (typeof PRESETS)[number]['id']

export function isProfileThemePresetId(value: string | null | undefined): value is ProfileThemePresetId {
  return !!value && PRESETS.some((preset) => preset.id === value)
}

export function resolveProfileThemePreset(value: string | null | undefined): ProfileThemePresetId {
  return isProfileThemePresetId(value) ? value : DEFAULT_PROFILE_THEME_PRESET
}

export function resolveProfileThemePrefs(value: string | null | undefined): AppearancePrefs {
  return applyPreset(defaultAppearance(), resolveProfileThemePreset(value))
}

function emitThemedVars(t: ThemeDef): string[] {
  const out: string[] = []
  if (t.accent.type === 'palette') {
    const ramp = paletteRamp(t.accent.name)
    for (const shade of SHADES) out.push(`--ui-color-primary-${shade}:${ramp[shade]};`)
  }
  else {
    const ramp = rampFromHex(t.accent.hex)
    for (const shade of SHADES) out.push(`--ui-color-primary-${shade}:${ramp[shade]};`)
  }
  if (t.neutralCustom) {
    const ramp = neutralRampFromHex(t.neutralCustom)
    for (const shade of SHADES) out.push(`--ui-color-neutral-${shade}:${ramp[shade]};`)
  }
  else {
    const ramp = paletteRamp(t.neutral)
    for (const shade of SHADES) out.push(`--ui-color-neutral-${shade}:${ramp[shade]};`)
  }
  const surfaces = t.surfaces
  if (surfaces.bg) out.push(`--ui-bg:${surfaces.bg};`)
  if (surfaces.elevated) out.push(`--ui-bg-elevated:${surfaces.elevated};`)
  if (surfaces.border) out.push(`--ui-border:${surfaces.border};`)
  const text = t.text
  if (text.heading) out.push(`--ui-text-highlighted:${text.heading};`)
  if (text.body) out.push(`--ui-text:${text.body};--ui-text-toned:${text.body};`)
  if (text.muted) out.push(`--ui-text-muted:${text.muted};--ui-text-dimmed:${text.muted};`)
  return out
}

function emitGlobalVars(p: AppearancePrefs): string[] {
  const out: string[] = []
  if (p.radius !== 'md') out.push(`--ui-radius:${RADII[p.radius]};`)
  if (p.density !== 'comfortable') out.push(`font-size:${DENSITIES[p.density]};`)
  if (p.fonts.sans !== 'default') out.push(`--font-sans:${SANS_FONTS[p.fonts.sans]?.stack ?? SANS_FONTS.default!.stack};`)
  if (p.fonts.mono !== 'default') out.push(`--font-mono:${MONO_FONTS[p.fonts.mono]?.stack ?? MONO_FONTS.default!.stack};`)
  return out
}

/** Scoped appearance CSS for a public profile page wrapper element. */
export function buildScopedAppearanceCss(
  prefs: AppearancePrefs,
  activeKey: 'light' | 'dark',
  scope = PROFILE_PAGE_SCOPE
): string {
  const globals = emitGlobalVars(prefs)
  const theme = prefs.themes[activeKey]
  const themed = emitThemedVars(theme)
  if (activeKey === 'light' && (theme.neutralCustom || theme.neutral !== DEFAULT_NEUTRAL) && !theme.surfaces.bg) {
    themed.push('--ui-bg:var(--ui-color-neutral-50);')
  }
  const blocks: string[] = []
  const rootDecls = activeKey === 'light' ? [...globals, ...themed] : globals
  if (rootDecls.length) blocks.push(`${scope}{${rootDecls.join('')}}`)
  if (activeKey === 'dark' && themed.length) blocks.push(`html.dark ${scope}{${themed.join('')}}`)
  return blocks.join('\n')
}

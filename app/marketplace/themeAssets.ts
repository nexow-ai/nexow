// Capturing a theme as a publishable payload, and turning a published one back into
// a theme the installer owns.
//
// A theme is the easiest asset to share and the hardest to preview behind a paywall:
// there is no code in it and nothing account-specific (the sanitizer only bounds its
// size), but the look IS the product, so a card cannot simply show it.
//
// Hence the SWATCH: four colours — light background, light accent, dark background,
// dark accent — computed here at capture time and stored beside the look. Browsing
// paints those, which is enough to recognise a theme and nowhere near enough to
// reproduce one (fonts, radii, density, per-surface overrides and the whole
// light/dark colour system stay behind the purchase).
//
// Pure and DOM-free, like the rest of app/marketplace.

import {
  accentSwatchBackground,
  canonicalLook,
  type AppearancePrefs,
  type ThemeDef
} from '~/composables/settings/useAppearance'
import type { UserTheme } from '~/themes/contract'

/** A published theme: the look, plus the swatch a catalogue card paints. */
export interface ThemeAssetArtifact {
  kind: 'theme'
  title: string
  /** Four CSS colour values: [lightBg, lightAccent, darkBg, darkAccent]. */
  swatch: string[]
  /** The full canonicalized look. Absent from a LOCKED preview. */
  prefs?: AppearancePrefs
}

/** The page background a theme previews as: an explicit surface override wins, then
 *  a custom neutral tint, else the default for that mode. Mirrors ThemeSwatch. */
function backgroundOf(theme: ThemeDef | undefined, fallback: string): string {
  return theme?.surfaces?.bg ?? theme?.neutralCustom ?? fallback
}

/** [lightBg, lightAccent, darkBg, darkAccent] for one look. */
export function themeSwatch(prefs: AppearancePrefs): string[] {
  const light = prefs?.themes?.light
  const dark = prefs?.themes?.dark
  return [
    backgroundOf(light, '#ffffff'),
    light ? accentSwatchBackground(light.accent) : '#3b82f6',
    backgroundOf(dark, '#0a0a0a'),
    dark ? accentSwatchBackground(dark.accent) : '#3b82f6'
  ]
}

/** Snapshot a saved theme as a publishable payload, or null when it has no look. */
export function themeAssetPayload(theme: Pick<UserTheme, 'name' | 'prefs'>): ThemeAssetArtifact | null {
  if (!theme?.prefs || typeof theme.prefs !== 'object') return null
  // canonicalLook drops the author's active colour MODE and preset: a shared theme
  // defines a look, never whether the installer's app is in light or dark. Nor whose
  // brand it wears: the author's own logo stays theirs.
  const prefs = canonicalLook(theme.prefs)
  prefs.brandLogo = null
  return {
    kind: 'theme',
    title: theme.name,
    swatch: themeSwatch(prefs),
    prefs
  }
}

/** Narrow a published theme payload. Returns null for a locked preview, which
 *  carries a swatch but deliberately no look. */
export function parseThemeArtifact(value: unknown): ThemeAssetArtifact | null {
  if (!value || typeof value !== 'object') return null
  const raw = value as Record<string, unknown>
  if (raw.kind !== 'theme') return null
  const swatch = Array.isArray(raw.swatch)
    ? raw.swatch.filter((s): s is string => typeof s === 'string').slice(0, 4)
    : []
  const hasPrefs = !!raw.prefs && typeof raw.prefs === 'object'
  return {
    kind: 'theme',
    title: typeof raw.title === 'string' ? raw.title : '',
    // A backfilled or swatch-less payload still previews: derive it from the look.
    swatch: swatch.length ? swatch : hasPrefs ? themeSwatch(canonicalLook(raw.prefs)) : [],
    ...(hasPrefs ? { prefs: canonicalLook(raw.prefs) } : {})
  }
}

/** What an installed theme is created from. Null when the payload carried no look
 *  (a locked preview, or a malformed publish). */
export function themeInstallPlan(
  artifact: ThemeAssetArtifact,
  fallbackName = ''
): { name: string; prefs: AppearancePrefs } | null {
  if (!artifact.prefs) return null
  // Canonicalized again on the way in: the payload is untrusted input, and this is the
  // same validation every locally-created theme goes through. A brand logo never
  // installs — another account's logo must not take over this app's branding.
  const prefs = canonicalLook(artifact.prefs)
  prefs.brandLogo = null
  return { name: (artifact.title || fallbackName).trim() || 'Installed theme', prefs }
}

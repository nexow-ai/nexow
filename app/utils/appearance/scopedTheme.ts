// Scoped (per-element) theming: render one container in a DIFFERENT theme than
// the app — used to paint community-feed post cards in their author's profile
// theme. Nuxt UI's token utilities (bg-default, text-primary, border-default, …)
// resolve from inherited `--ui-*` custom properties, so setting those vars on a
// wrapper restyles every descendant without touching the global apply layer.
//
// Deliberately colors-only: fonts, radius, density, logo and splash are app-level
// (structural tokens inside a feed card would cause layout jank), and a gradient
// accent degrades to its first stop (the per-card gradient plumbing isn't worth
// the CSS). The mode half (light/dark) is the VIEWER's — callers pass their
// active color mode so an author's card reads correctly in either.

import {
  sanitizePrefs, resolveAccentHex, DEFAULT_NEUTRAL,
  type AppearancePrefs, type ThemeDef
} from '~/composables/settings/useAppearance'
import { neutralRampFromHex, type Shade } from '~/utils/appearance/colorRamp'

// Mirrors Nuxt UI's own token → neutral-ramp mapping (dist/runtime/index.css),
// so an un-overridden scoped card looks exactly like that theme applied globally.
const LIGHT_TOKENS = {
  '--ui-text-dimmed': 400, '--ui-text-muted': 500, '--ui-text-toned': 600,
  '--ui-text': 700, '--ui-text-highlighted': 900,
  '--ui-bg-muted': 50, '--ui-bg-elevated': 100, '--ui-bg-accented': 200,
  '--ui-border': 200, '--ui-border-muted': 200, '--ui-border-accented': 300
} as const satisfies Record<string, Shade>
const DARK_TOKENS = {
  '--ui-text-dimmed': 500, '--ui-text-muted': 400, '--ui-text-toned': 300,
  '--ui-text': 200,
  '--ui-bg-muted': 800, '--ui-bg-elevated': 800, '--ui-bg-accented': 700,
  // muted matches border (800) so scoped cards don't get a lighter/whiter stroke
  // than the app chrome — see main.css `.dark` border token overrides.
  '--ui-border': 800, '--ui-border-muted': 800, '--ui-border-accented': 700
} as const satisfies Record<string, Shade>

export interface ScopedThemeOpts {
  /** 'profile' folds the theme's Profile domain overrides (page bg, card bg /
   *  border, accent) on top of the base look — for profile pages + post cards. */
  surface?: 'profile'
}

/** CSS custom properties that render `t` inside one container. */
export function scopedThemeVars(t: ThemeDef, mode: 'light' | 'dark', opts?: ScopedThemeOpts): Record<string, string> {
  // Named neutrals point at Tailwind's own palette vars (always defined —
  // Nuxt UI's global theming rides the same vars); custom neutrals synthesise
  // the tinted-gray ramp exactly like the apply layer does.
  const ramp = t.neutralCustom ? neutralRampFromHex(t.neutralCustom) : null
  const neutral = (shade: Shade): string => ramp ? ramp[shade]! : `var(--color-${t.neutral}-${shade})`

  const vars: Record<string, string> = {}
  const tokens = mode === 'light' ? LIGHT_TOKENS : DARK_TOKENS
  for (const [token, shade] of Object.entries(tokens)) vars[token] = neutral(shade as Shade)
  if (mode === 'light') {
    // Nuxt UI pins the light bg to white; the app derives it from a non-default
    // neutral's lightest shade (see buildAppearanceCss) — mirror that here.
    vars['--ui-bg'] = (t.neutralCustom || t.neutral !== DEFAULT_NEUTRAL) ? neutral(50) : '#ffffff'
    vars['--ui-text-highlighted'] = neutral(900)
  } else {
    vars['--ui-bg'] = neutral(900)
    vars['--ui-text-highlighted'] = '#ffffff'
  }

  // Accent: one representative color (gradients degrade to their first stop).
  vars['--ui-primary'] = resolveAccentHex(t.accent)

  // Explicit overrides win — same var mapping as the apply layer's emitThemed.
  const sf = t.surfaces
  if (sf.bg) vars['--ui-bg'] = sf.bg
  if (sf.elevated) vars['--ui-bg-elevated'] = sf.elevated
  if (sf.border) vars['--ui-border'] = sf.border
  const tx = t.text
  if (tx.heading) vars['--ui-text-highlighted'] = tx.heading
  if (tx.body) { vars['--ui-text'] = tx.body; vars['--ui-text-toned'] = tx.body }
  if (tx.muted) { vars['--ui-text-muted'] = tx.muted; vars['--ui-text-dimmed'] = tx.muted }

  // Profile surface: the theme's Profile domain wins last — it exists precisely
  // to restyle this container family (profile page region + post cards).
  if (opts?.surface === 'profile') {
    const pf = t.profile
    if (pf.bg) vars['--ui-bg'] = pf.bg
    if (pf.cardBg) { vars['--ui-bg-elevated'] = pf.cardBg; vars['--ui-bg-muted'] = pf.cardBg }
    if (pf.cardBorder) vars['--ui-border'] = pf.cardBorder
    if (pf.heading) vars['--ui-text-highlighted'] = pf.heading
    if (pf.accent) vars['--ui-primary'] = pf.accent
  }

  return vars
}

/** Scoped vars from an untrusted profile-theme snapshot (jsonb from Supabase).
 *  Returns undefined when there's no usable snapshot — the caller renders the
 *  element untouched. Anything object-shaped is clamped by sanitizePrefs first,
 *  so hostile or stale data can never inject garbage into CSS. */
export function scopedThemeVarsFromSnapshot(
  snapshot: unknown,
  mode: 'light' | 'dark',
  opts?: ScopedThemeOpts
): Record<string, string> | undefined {
  if (!snapshot || typeof snapshot !== 'object' || Array.isArray(snapshot)) return undefined
  const prefs: AppearancePrefs = sanitizePrefs(snapshot)
  return scopedThemeVars(prefs.themes[mode], mode, opts)
}

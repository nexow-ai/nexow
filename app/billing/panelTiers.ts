// How many CUSTOM PANELS (widgets promoted to top-level side panels) each plan
// may keep at once.
//
// A custom panel is a full widget fork — head, every version, the whole chat —
// that then rides the panel chrome (strip button, stack slot, width, expand)
// for as long as it exists. The gate is graded on the axis that actually
// spends: how many of these long-lived forks an account can hold open, not
// whether the action exists at all. Every plan gets at least one, so the
// feature is discoverable on Free and the upsell is "more", never "any".
//
// Pure + DOM-free, exactly like ~/billing/collabTiers, so server/utils could
// import it and enforce the same rule the menu item promises.

import type { AppearanceTier } from './entitlements'

/**
 * Custom panels an account may keep at once.
 *
 * Free is a real number rather than absent: a lapsed account must resolve to
 * something the count check can compare — `undefined` would read as NaN and
 * let every creation through.
 */
export const CUSTOM_PANELS: Record<AppearanceTier, number> = {
  free: 1,
  supporter: 4,
  sponsor: 12
}

/** Custom-panel cap for a tier. */
export function customPanelLimit(tier: AppearanceTier): number {
  return CUSTOM_PANELS[tier] ?? 0
}

/** True when an account on `tier` may create one more custom panel on top of
 *  the `used` it already keeps. */
export function canCreateCustomPanel(tier: AppearanceTier, used: number): boolean {
  return used < customPanelLimit(tier)
}

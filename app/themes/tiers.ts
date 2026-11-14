// Which PLAN unlocks which appearance control — the one table the whole theme
// system reads.
//
// Two things live here and nowhere else:
//   1. the FEATURE → TIER map (what Supporter buys, what Sponsor buys), and
//   2. the TIER → LOOK map (each tier's accent hue + mark), so a Supporter
//      control is the same violet in the editor, on its badge, and on the plans
//      card — one hue, one meaning, everywhere.
//
// The gate itself is applied in ONE place (gatePremiumPrefs, at the point where
// prefs become pixels) so saved themes, imported bundles and installed
// marketplace themes are all covered by the same rule. Everything here is
// cosmetic: it's an honest product boundary, not a security control.
//
// Types are imported type-only from useAppearance, exactly like ~/themes/domains
// does, so the value flow stays one-way (useAppearance imports these tables; this
// module imports no runtime value from it).

import type { AppearanceTier } from '~/billing/entitlements'
import type {
  CanvasPatternKey, SplashLoaderKey, LogoMode, ElevationKey,
  WidgetSurfaceKey, WidgetHoverKey, PanelGlassKey, AuroraMotionKey
} from '~/composables/settings/useAppearance'

/** Plans as the appearance UI shows them. Partner is a plan, not a tier — it
 *  RESOLVES to `sponsor` entitlement (see appearanceTier) but keeps its own mark
 *  on the plans page. */
export type PlanTierKey = 'free' | 'supporter' | 'sponsor' | 'partner'

export interface TierLook {
  /** The tier's hue. Drives the gate wrapper, the badge, and the plan card. */
  accent: string
  /** Lucide icon for compact spots that can't carry the animated SVG mark. */
  icon: string
}

/** One hue per tier — cyan Free, violet Supporter, green Sponsor, gold Partner. */
export const TIER_LOOKS: Record<PlanTierKey, TierLook> = {
  free: { accent: '#22d3ee', icon: 'i-lucide-rocket' },
  supporter: { accent: '#b072ff', icon: 'i-lucide-heart' },
  sponsor: { accent: '#22c55e', icon: 'i-lucide-gem' },
  partner: { accent: '#f6c25a', icon: 'i-lucide-handshake' }
}

/** Every appearance capability that costs money, and what it costs. Free
 *  controls are deliberately absent — "not in this table" IS the free tier. */
export type GatedFeature =
  // Supporter
  | 'gradientAccent'
  | 'logo'
  | 'elevation'
  | 'canvasAurora'
  | 'widgetSurface'
  | 'panelGlass'
  | 'splashAvatar'
  // Sponsor
  | 'customGradient'
  | 'rgbMode'
  | 'auroraMotion'
  | 'widgetHover'
  | 'panelGlow'
  | 'panelEdgeBeam'
  | 'profileGlow'

export const FEATURE_TIER: Record<GatedFeature, AppearanceTier> = {
  // ── Supporter ──────────────────────────────────────────────────────────────
  // The second accent colour, as advertised on the Supporter card.
  gradientAccent: 'supporter',
  // Your avatar in the brand slot (doubles as the account switcher).
  logo: 'supporter',
  // Shadow depth across widgets, panels, modals and the dock.
  elevation: 'supporter',
  // The drifting accent glow behind the canvas.
  canvasAurora: 'supporter',
  // Glass / outline widget shells.
  widgetSurface: 'supporter',
  // Frosted side panels.
  panelGlass: 'supporter',
  // Your profile picture in place of the Nexow mark on the boot splash — the
  // same personal touch as the avatar brand logo, so the same tier.
  splashAvatar: 'supporter',

  // ── Sponsor ────────────────────────────────────────────────────────────────
  // Build your own gradient accent (from → mid → to, at your own angle).
  customGradient: 'sponsor',
  // Sweep the accent through the whole spectrum, like a live RGB LED strip.
  rgbMode: 'sponsor',
  // Tune the aurora's strength and speed.
  auroraMotion: 'sponsor',
  // Widget hover behaviour (lift / accent glow).
  widgetHover: 'sponsor',
  // Accent bloom along the open panel's edge.
  panelGlow: 'sponsor',
  // That edge lit, with a beam travelling down it.
  panelEdgeBeam: 'sponsor',
  // Animated accent aura behind your public profile.
  profileGlow: 'sponsor'
}

export function featureTier(feature: GatedFeature): AppearanceTier {
  return FEATURE_TIER[feature]
}

// ---- per-enum-member tiers --------------------------------------------------
// Enum-valued controls (patterns, loaders, logo modes) gate per OPTION rather
// than per control: the picker stays whole and only some tiles carry a lock.
// Every member is listed explicitly so adding one to the enum without deciding
// its price is a type error rather than a silent giveaway.

export const CANVAS_PATTERN_TIER: Record<CanvasPatternKey, AppearanceTier> = {
  dots: 'free',
  none: 'free',
  grid: 'supporter',
  lines: 'supporter',
  crosshatch: 'supporter',
  noise: 'supporter',
  iso: 'supporter',
  rings: 'supporter',
  diamonds: 'supporter',
  topo: 'sponsor',
  circuit: 'sponsor'
}

export const SPLASH_LOADER_TIER: Record<SplashLoaderKey, AppearanceTier> = {
  rounded: 'free',
  horizontal: 'free',
  bars: 'free',
  pulse: 'supporter',
  orbit: 'supporter',
  shimmer: 'supporter',
  ripple: 'sponsor',
  comet: 'sponsor'
}

export const LOGO_TIER: Record<LogoMode, AppearanceTier> = {
  full: 'free',
  short: 'free',
  none: 'free',
  account: 'supporter'
}

export const ELEVATION_TIER: Record<ElevationKey, AppearanceTier> = {
  // The default depth is what the app has always shipped — free.
  raised: 'free',
  flat: 'supporter',
  soft: 'supporter',
  dramatic: 'supporter'
}

export const WIDGET_SURFACE_TIER: Record<WidgetSurfaceKey, AppearanceTier> = {
  default: 'free',
  solid: 'supporter',
  glass: 'supporter',
  outline: 'supporter'
}

export const WIDGET_HOVER_TIER: Record<WidgetHoverKey, AppearanceTier> = {
  default: 'free',
  none: 'sponsor',
  lift: 'sponsor',
  glow: 'sponsor'
}

export const PANEL_GLASS_TIER: Record<PanelGlassKey, AppearanceTier> = {
  off: 'free',
  soft: 'supporter',
  medium: 'supporter',
  heavy: 'supporter'
}

export const AURORA_MOTION_TIER: Record<AuroraMotionKey, AppearanceTier> = {
  // `balanced` is the aurora as it has always looked; tuning it is Sponsor.
  balanced: 'free',
  calm: 'sponsor',
  vivid: 'sponsor',
  storm: 'sponsor'
}

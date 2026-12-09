<script setup lang="ts">
// The theme editor body — every appearance control that defines a theme's look,
// organised into domain tabs: General (base look) · Canvas · Widgets · Panels ·
// Loader · Modal (incl. toasts) · Profile. Each domain carries its own nullable
// overrides ("Auto" falls back to the base look). Edits mutate the *live* prefs
// through useAppearance so changes preview instantly; the color-mode toggle
// switches which ThemeDef half (light/dark) is being edited. Save/Revert for the
// theme under edit live in ThemesPanel's footer, not here.
import {
  useAppearance, defaultAppearance, defaultAccentPalette, PALETTES, GRADIENT_ACCENTS, GRADIENT_ACCENT_DEFS,
  gradientAccentCss, NEUTRALS, RADII, WIDGET_RADII, MIN_WIDGET_WIDTHS, DENSITIES, LOGOS, SPLASH_LOADERS, SKELETON_MOTIONS,
  CANVAS_PATTERNS, CANVAS_PATTERN_SCALES, CANVAS_VIGNETTES, AURORA_MOTIONS, LETTER_SPACINGS,
  ELEVATIONS, GLASS_LEVELS, PANEL_GLASS, WIDGET_SURFACES, WIDGET_HOVERS,
  PALETTE_HEX, NEUTRAL_HEX, SANS_FONTS, MONO_FONTS, GRADIENT_ANGLES, DEFAULT_GRADIENT_ANGLE,
  SPLASH_LOADER_COLOR_DEFAULTS, resolveSplashLoaderColors, accentGradientDef,
  HEADER_POSITIONS, HEADER_DIRECTIONS, RAIL_SIDES, HEADER_TABS,
  type HeaderPositionKey, type HeaderDirectionKey, type RailSideKey, type HeaderTabsKey,
  type CanvasPatternKey, type SplashLoaderKey, type SkeletonMotionKey, type LogoMode, type AuroraMotionKey,
  type LetterSpacingKey, type ElevationKey, type GlassLevelKey, type PanelGlassKey,
  type WidgetSurfaceKey, type WidgetHoverKey, type CanvasVignetteKey,
  type SplashLoaderThemeColors, type ResettableSection, type ThemeDef, type AppearancePrefs
} from '~/composables/settings/useAppearance'
import { THEME_COLOR_DOMAINS, domainFieldKeys, type ColorDomainKey } from '~/themes/domains'
import {
  CANVAS_PATTERN_TIER, SPLASH_LOADER_TIER, FEATURE_TIER
} from '~/themes/tiers'
import { notify } from '~/utils/notify'
import { rollAppearance } from '~/themes/generator'
import { widgetTheme, type WidgetTheme } from '~/widgets/theme'
import type { AppearanceTier } from '~/billing/entitlements'

const { prefs, activeKey, activeTheme, toggleMode, resetSection, touched } = useAppearance()
const { t } = useI18n({ useScope: 'global' })

// ---- domain sections ---------------------------------------------------------
// The seven domains are SECTIONS of the page, each under its own named heading, one
// open at a time — not a row of tabs. Settings already has its tab row, and Themes
// is one of its tabs: a second row here was a third level of navigation, drawn as
// seven bare icons at panel width.
type EditorTab = 'general' | 'canvas' | 'widgets' | 'panels' | 'loader' | 'modal' | 'profile'
/** The open section, or null with every one folded. */
const tab = ref<EditorTab | null>('general')
function toggleSection(next: EditorTab) {
  tab.value = tab.value === next ? null : next
}
const tabItems = computed<{ value: EditorTab, label: string, icon: string }[]>(() => [
  { value: 'general', label: t('themes.editor.tabs.general'), icon: 'i-lucide-sliders-horizontal' },
  { value: 'canvas', label: t('themes.editor.tabs.canvas'), icon: 'i-lucide-layout-dashboard' },
  { value: 'widgets', label: t('themes.editor.tabs.widgets'), icon: 'i-lucide-box' },
  { value: 'panels', label: t('themes.editor.tabs.panels'), icon: 'i-lucide-panel-right' },
  { value: 'loader', label: t('themes.editor.tabs.loader'), icon: 'i-lucide-loader-circle' },
  { value: 'modal', label: t('themes.editor.tabs.modal'), icon: 'i-lucide-app-window' },
  { value: 'profile', label: t('themes.editor.tabs.profile'), icon: 'i-lucide-user-round' }
])

const radiusItems = (Object.keys(RADII) as (keyof typeof RADII)[]).map(value => ({ value, label: value }))
const widgetRadiusItems = (Object.keys(WIDGET_RADII) as (keyof typeof WIDGET_RADII)[]).map(value => ({ value, label: value }))
const densityItems = computed(() => (Object.keys(DENSITIES) as (keyof typeof DENSITIES)[]).map(value => ({
  value, label: t(`themes.editor.density.${value}`)
})))
const skeletonMotionItems = computed(() => (Object.keys(SKELETON_MOTIONS) as SkeletonMotionKey[]).map(value => ({
  value, label: t(`themes.editor.skeletonMotion.${value}`)
})))
// Off is translated; the widths show their raw pixel value (like the radius rows).
const minWidgetWidthItems = computed(() => (Object.entries(MIN_WIDGET_WIDTHS) as [keyof typeof MIN_WIDGET_WIDTHS, number][])
  .map(([value, px]) => ({ value, label: px === 0 ? t('themes.editor.minWidth.off') : String(px) })))
const logoItems = computed(() => (Object.keys(LOGOS) as LogoMode[]).map(value => ({ value, label: t(`themes.editor.logo.${value}`) })))
// Layout: where the header sits and which way it reads, per device class, and the
// rail's side (desktop only — phones have no rail). One row per choice.
const LAYOUT_ICONS: Record<string, string> = {
  top: 'i-lucide-panel-top', bottom: 'i-lucide-panel-bottom',
  ltr: 'i-lucide-arrow-right', rtl: 'i-lucide-arrow-left',
  left: 'i-lucide-panel-left', right: 'i-lucide-panel-right',
  screens: 'i-lucide-app-window', workspaces: 'i-lucide-layers'
}
const layoutOptions = (keys: string[]) => keys.map(value => ({
  value, label: t(`themes.editor.layout.${value}`), icon: LAYOUT_ICONS[value]
}))
const layoutRows = computed(() => {
  const p = prefs.value
  const positions = layoutOptions(Object.keys(HEADER_POSITIONS))
  const directions = layoutOptions(Object.keys(HEADER_DIRECTIONS))
  return [
    { key: 'headerDesktop', value: p.headerPosition.desktop, items: positions, set: (v: string) => { p.headerPosition.desktop = v as HeaderPositionKey } },
    { key: 'headerMobile', value: p.headerPosition.mobile, items: positions, set: (v: string) => { p.headerPosition.mobile = v as HeaderPositionKey } },
    { key: 'directionDesktop', value: p.headerDirection.desktop, items: directions, set: (v: string) => { p.headerDirection.desktop = v as HeaderDirectionKey } },
    { key: 'directionMobile', value: p.headerDirection.mobile, items: directions, set: (v: string) => { p.headerDirection.mobile = v as HeaderDirectionKey } },
    { key: 'rail', value: p.railSide, items: layoutOptions(Object.keys(RAIL_SIDES)), set: (v: string) => { p.railSide = v as RailSideKey } },
    { key: 'headerTabs', value: p.headerTabs, items: layoutOptions(Object.keys(HEADER_TABS)), set: (v: string) => { p.headerTabs = v as HeaderTabsKey } }
  ]
})
const canvasScaleItems = computed(() => (Object.keys(CANVAS_PATTERN_SCALES) as (keyof typeof CANVAS_PATTERN_SCALES)[])
  .map(value => ({ value, label: String(CANVAS_PATTERN_SCALES[value]) })))

// ---- premium (Supporter / Sponsor) appearance --------------------------------
// Locked controls stay VISIBLE and show what they'd do — the tiles animate, the
// pattern swatches paint — but selecting one routes to the plans instead of
// applying. Hiding them would make the feature undiscoverable; letting them apply
// silently would be a lie, since the apply layer gates them anyway.
//
// Which plan each control needs is declared once in ~/themes/tiers; nothing here
// decides a price, it only asks whether this account reaches one.
const { tier: myTier, has, promptUpgrade } = usePremiumUi()

/** Tile list for a per-option-priced picker: label + its tier + whether that
 *  tier is out of reach right now. */
function tieredItems<K extends string>(
  keys: readonly K[], tiers: Record<K, AppearanceTier>, label: (k: K) => string
) {
  return keys.map(value => ({
    value,
    label: label(value),
    tier: tiers[value],
    locked: !has(tiers[value])
  }))
}

const canvasPatternItems = computed(() => tieredItems(
  Object.keys(CANVAS_PATTERNS) as CanvasPatternKey[],
  CANVAS_PATTERN_TIER,
  k => t(`themes.editor.canvas.patterns.${k}`)
))
const splashLoaderItems = computed(() => tieredItems(
  Object.keys(SPLASH_LOADERS) as SplashLoaderKey[],
  SPLASH_LOADER_TIER,
  k => t(`themes.editor.splashLoader.${k}`)
))
const auroraLocked = computed(() => !has(FEATURE_TIER.canvasAurora))
const splashAvatarLocked = computed(() => !has(FEATURE_TIER.splashAvatar))

// The boot splash's profile-picture swap previews the avatar it will show; with
// none (signed out, or no picture yet) the switch still saves, and the splash
// keeps the Nexow mark until there is one.
const auth = useAuth()
const splashAvatarUrl = computed(() => auth.profile.value?.avatar_url ?? null)
const gradientLocked = computed(() => !has(FEATURE_TIER.gradientAccent))

// Enum rows rendered as segmented controls. Each is gated as a WHOLE by its
// TierGate wrapper, so the items themselves carry no per-option lock.
const letterSpacingItems = computed(() => (Object.keys(LETTER_SPACINGS) as LetterSpacingKey[])
  .map(value => ({ value, label: t(`themes.editor.letterSpacing.${value}`) })))
const elevationItems = computed(() => (Object.keys(ELEVATIONS) as ElevationKey[])
  .map(value => ({ value, label: t(`themes.editor.elevation.${value}`) })))
const glassItems = computed(() => (Object.keys(GLASS_LEVELS) as GlassLevelKey[])
  .map(value => ({ value, label: t(`themes.editor.glass.${value}`) })))
const vignetteItems = computed(() => (Object.keys(CANVAS_VIGNETTES) as CanvasVignetteKey[])
  .map(value => ({ value, label: t(`themes.editor.vignette.${value}`) })))
const auroraMotionItems = computed(() => (Object.keys(AURORA_MOTIONS) as AuroraMotionKey[])
  .map(value => ({ value, label: t(`themes.editor.canvas.auroraMotions.${value}`) })))
const widgetSurfaceItems = computed(() => (Object.keys(WIDGET_SURFACES) as WidgetSurfaceKey[])
  .map(value => ({ value, label: t(`themes.editor.widgetSurface.${value}`) })))
const widgetHoverItems = computed(() => (Object.keys(WIDGET_HOVERS) as WidgetHoverKey[])
  .map(value => ({ value, label: t(`themes.editor.widgetHover.${value}`) })))
const panelGlassItems = computed(() => (Object.keys(PANEL_GLASS) as PanelGlassKey[])
  .map(value => ({ value, label: t(`themes.editor.panelGlass.${value}`) })))

/** Write a structural pref, but only if the account reaches `feature` — the
 *  TierGate's shield already intercepts the click, so this is the second of two
 *  independent guards (and the one that survives a stale render). */
function setGated<K extends keyof AppearancePrefs>(
  key: K, value: AppearancePrefs[K], feature: keyof typeof FEATURE_TIER
) {
  if (!has(FEATURE_TIER[feature])) return promptUpgrade()
  prefs.value[key] = value
  touched()
}

// ---- Surprise me -------------------------------------------------------------
// Rolls a whole coherent look from one hue (see ~/themes/generator). Tier-aware:
// the roll only proposes what this account can render, so the button doubles as
// an honest demo of what the next plan up would add.
function surpriseMe() {
  const next = rollAppearance(prefs.value, { tier: myTier.value })
  next.mode = prefs.value.mode
  prefs.value = next
  touched()
}

/** The splash fill the loader previews should paint with — the theme's override
 *  if set, otherwise the built-in per-mode default. */
const splashPreviewFill = computed(() =>
  resolveSplashLoaderColors(prefs.value.splashLoaderColors, activeKey.value).fill
)

function pickCanvasPattern(value: CanvasPatternKey, locked: boolean) {
  if (locked) return promptUpgrade()
  prefs.value.canvasPattern = value
  touched()
}
function pickSplashLoader(value: SplashLoaderKey, locked: boolean) {
  if (locked) return promptUpgrade()
  prefs.value.splashLoader = value
  touched()
}
function pickLogo(value: LogoMode) {
  prefs.value.logo = value
  touched()
}

// ---- Your logo (Elite): an image or SVG stored in the user's public avatars folder;
// its URL rides the theme. Gated twice like every control: TierGate's shield and here.
const BRAND_LOGO_MAX_BYTES = 1024 * 1024
const brandLogoInput = ref<HTMLInputElement | null>(null)
const brandLogoUploading = ref(false)
async function onBrandLogoPicked(e: Event) {
  const input = e.target as HTMLInputElement
  const file = input.files?.[0]
  input.value = ''
  if (!file) return
  if (!has(FEATURE_TIER.brandLogo)) return promptUpgrade()
  if (!/^image\/(png|jpeg|webp|gif|svg\+xml)$/.test(file.type)) {
    return notify({ level: 'warn', title: t('themes.editor.brandLogo.unsupported'), force: true })
  }
  if (file.size > BRAND_LOGO_MAX_BYTES) {
    return notify({ level: 'warn', title: t('themes.editor.brandLogo.tooLarge'), force: true })
  }
  brandLogoUploading.value = true
  try {
    const { url, error } = await auth.storeImage(file, 'avatars', 'brand-logo')
    if (url) setGated('brandLogo', url, 'brandLogo')
    else notify({ level: 'error', title: t('themes.editor.brandLogo.failed'), description: error, force: true })
  } finally {
    brandLogoUploading.value = false
  }
}
function removeBrandLogo() {
  prefs.value.brandLogo = null
  touched()
}
function toggleAurora(value: boolean) {
  if (auroraLocked.value) return promptUpgrade()
  prefs.value.canvasAurora = value
  touched()
}
// `font` carries the family stack so each option can render in its own typeface.
const sansItems = Object.entries(SANS_FONTS).map(([value, v]) => ({ value, label: v.label, font: v.stack }))
const monoItems = Object.entries(MONO_FONTS).map(([value, v]) => ({ value, label: v.label, font: v.stack }))

// ---- nullable color rows -----------------------------------------------------
// One row per registry field: labels resolve from the domain's i18n leaves and
// "Auto" seeds the picker from the registry's per-mode fallback — the value that
// domain renders unthemed — so starting an override doesn't jump to an unrelated
// color. Widgets carry no static fallback (their defaults live in widgetTheme).
interface ColorField<G> { key: keyof G & string, label: string, light: string, dark: string }
function domainFields<D extends ColorDomainKey>(domain: D): ColorField<ThemeDef[D]>[] {
  return domainFieldKeys(domain).map((key) => {
    const f = THEME_COLOR_DOMAINS[domain][key]
    return {
      key,
      label: t(`themes.editor.${domain}.${f.label}`),
      light: f.fallback?.light ?? '',
      dark: f.fallback?.dark ?? ''
    }
  })
}

const surfaceFields = computed(() => domainFields('surfaces'))
const textFields = computed(() => domainFields('text'))
const canvasFields = computed(() => domainFields('canvas'))
const panelFields = computed(() => domainFields('panels'))
const modalFields = computed(() => domainFields('modal'))
const toastFields = computed(() => domainFields('toast'))
const profileFields = computed(() => domainFields('profile'))
const widgetFields = computed(() => domainFields('widgets'))
const widgetDefaults = { light: widgetTheme(false).colors, dark: widgetTheme(true).colors }
const splashLoaderColorFields = computed(() => ([
  { key: 'fill' as const, label: t('themes.editor.splashLoader.fill'), light: SPLASH_LOADER_COLOR_DEFAULTS.light.fill, dark: SPLASH_LOADER_COLOR_DEFAULTS.dark.fill },
  { key: 'bg' as const, label: t('themes.editor.splashLoader.background'), light: SPLASH_LOADER_COLOR_DEFAULTS.light.bg, dark: SPLASH_LOADER_COLOR_DEFAULTS.dark.bg }
]))
function modeFallback(f: { light: string, dark: string }): string {
  return activeKey.value === 'dark' ? f.dark : f.light
}
// The domain names a widget's surface `bg`/`text` (the language of the editor's
// other colour rows); the runtime palette calls the first one `background`.
const WIDGET_COLOR_SOURCE: Record<keyof ThemeDef['widgets'], keyof WidgetTheme['colors']> = {
  bg: 'background', text: 'text', up: 'up', down: 'down', grid: 'grid', accent: 'accent'
}
function widgetFallback(key: keyof ThemeDef['widgets']): string {
  return widgetDefaults[activeKey.value][WIDGET_COLOR_SOURCE[key]]
}

// --- accent / neutral ---
function pickPalette(name: typeof PALETTES[number]) {
  activeTheme.value.accent = { type: 'palette', name }
  touched()
}
function isPalette(name: string) {
  return activeTheme.value.accent.type === 'palette' && activeTheme.value.accent.name === name
}
const customHex = computed({
  get: () => (activeTheme.value.accent.type === 'custom' ? activeTheme.value.accent.hex : PALETTE_HEX[defaultAccentPalette(activeKey.value)]),
  set: (hex: string) => { activeTheme.value.accent = { type: 'custom', hex }; touched() }
})
const isCustomAccent = computed(() => activeTheme.value.accent.type === 'custom')

function pickGradient(name: typeof GRADIENT_ACCENTS[number]) {
  if (gradientLocked.value) return promptUpgrade()
  activeTheme.value.accent = { type: 'gradient', name }
  touched()
}
function isGradient(name: string) {
  return activeTheme.value.accent.type === 'gradient' && activeTheme.value.accent.name === name
}

// --- custom gradient builder (Sponsor) ---
// The three stops and the angle are edited in place on the accent itself, so the
// preview IS the accent — there's no separate draft to commit. Switching into
// the builder seeds from whatever gradient is already showing, so it opens on the
// look being edited rather than resetting it.
const isCustomGradient = computed(() => activeTheme.value.accent.type === 'customGradient')
const customGradient = computed(() => (
  activeTheme.value.accent.type === 'customGradient' ? activeTheme.value.accent : null
))
const customGradientCss = computed(() => {
  const def = accentGradientDef(activeTheme.value.accent)
  return def ? gradientAccentCss(def) : undefined
})

function startCustomGradient() {
  if (!has(FEATURE_TIER.customGradient)) return promptUpgrade()
  if (isCustomGradient.value) return
  const seed = accentGradientDef(activeTheme.value.accent)
  activeTheme.value.accent = {
    type: 'customGradient',
    from: seed?.from ?? PALETTE_HEX[defaultAccentPalette(activeKey.value)],
    to: seed?.to ?? PALETTE_HEX.violet,
    mid: seed?.mid ?? null,
    angle: seed?.angle ?? DEFAULT_GRADIENT_ANGLE
  }
  touched()
}
function setGradientStop(stop: 'from' | 'to' | 'mid', hex: string | null) {
  const a = customGradient.value
  if (!a) return
  if (stop === 'mid') a.mid = hex
  else if (hex) a[stop] = hex
  touched()
}
function setGradientAngle(angle: number) {
  const a = customGradient.value
  if (!a) return
  a.angle = angle
  touched()
}
// Widened to `number`: the accent stores a plain angle, and a literal-union
// model would refuse to bind to it.
const gradientAngleItems = GRADIENT_ANGLES.map(v => ({ value: v as number, label: `${v}°` }))

function pickNeutral(name: typeof NEUTRALS[number]) {
  activeTheme.value.neutral = name
  activeTheme.value.neutralCustom = null // selecting a palette clears any custom gray
  touched()
}
const isCustomNeutral = computed(() => activeTheme.value.neutralCustom != null)
const neutralCustomHex = computed({
  get: () => activeTheme.value.neutralCustom ?? '#71717a', // seed from zinc-500
  set: (hex: string) => { activeTheme.value.neutralCustom = hex; touched() }
})

// --- nullable color rows (any per-mode color group on the active ThemeDef) ---
function setColor<T extends object>(obj: T, key: keyof T, val: string | null) {
  (obj as Record<string, string | null>)[key as string] = val
  touched()
}
/** A colour row of one domain (ThemesColorRows reports its field by name). */
function setDomainColor(domain: ColorDomainKey, key: string, val: string | null) {
  setColor(activeTheme.value[domain] as unknown as Record<string, string | null>, key, val)
}
function setSplashLoaderColor(key: keyof SplashLoaderThemeColors, val: string | null) {
  prefs.value.splashLoaderColors[activeKey.value][key] = val
  touched()
}

// --- per-section "customized" flags drive the reset icons ---
function customized(section: ResettableSection): boolean {
  const d = defaultAppearance()
  const p = prefs.value
  const k = activeKey.value
  switch (section) {
    case 'radius': return p.radius !== d.radius
    case 'minWidgetWidth': return p.minWidgetWidth !== d.minWidgetWidth
    case 'density': return p.density !== d.density
    case 'logo': return p.logo !== d.logo || p.brandLogo !== d.brandLogo
    case 'letterSpacing': return p.letterSpacing !== d.letterSpacing
    case 'elevation': return p.elevation !== d.elevation
    case 'glass': return p.glass !== d.glass
    case 'profileGlow': return p.profileGlow !== d.profileGlow
    case 'panelSurface':
      return p.panelGlass !== d.panelGlass
        || p.panelGlow !== d.panelGlow
        || p.panelAccentBorder !== d.panelAccentBorder
        || p.panelEdgeBeam !== d.panelEdgeBeam
    case 'canvasPattern':
      return p.canvasPattern !== d.canvasPattern
        || p.canvasPatternScale !== d.canvasPatternScale
        || p.canvasAurora !== d.canvasAurora
        || p.auroraMotion !== d.auroraMotion
        || p.canvasVignette !== d.canvasVignette
    case 'skeletonMotion': return p.skeletonMotion !== d.skeletonMotion
    case 'splashLoader':
      return p.splashLoader !== d.splashLoader
        || JSON.stringify(p.splashLoaderColors) !== JSON.stringify(d.splashLoaderColors)
        || p.splashAvatar !== d.splashAvatar
    case 'fonts': return JSON.stringify(p.fonts) !== JSON.stringify(d.fonts)
    case 'layout':
      return JSON.stringify(p.headerPosition) !== JSON.stringify(d.headerPosition)
        || JSON.stringify(p.headerDirection) !== JSON.stringify(d.headerDirection)
        || p.railSide !== d.railSide
        || p.headerTabs !== d.headerTabs
    case 'accent':
      return JSON.stringify(p.themes[k].accent) !== JSON.stringify(d.themes[k].accent)
    case 'neutral': return p.themes[k].neutral !== d.themes[k].neutral || p.themes[k].neutralCustom !== d.themes[k].neutralCustom
    default: {
      // Color domains default to all-null — any set field means customized.
      // Widgets also owns the shell prefs (its reset restores all of them).
      // The groups are interfaces (no index signature), hence the unknown hop.
      const domain = p.themes[k][section as ColorDomainKey] as unknown as Record<string, string | null>
      return Object.values(domain).some(v => v !== null)
        || (section === 'widgets' && (
          p.widgetRadius !== d.widgetRadius
          || p.widgetSurface !== d.widgetSurface
          || p.widgetHover !== d.widgetHover
        ))
    }
  }
}
</script>

<template>
  <div class="min-w-0 pb-3">
    <!-- Which half is under edit: a theme carries BOTH light + dark; the color
         mode decides which one the controls below touch. -->
    <div class="flex items-center justify-between gap-2 px-3 pt-2">
      <p class="text-xs text-dimmed">
        <i18n-t keypath="themes.editor.editingTheme" tag="span">
          <template #theme>
            <span class="font-medium text-muted">{{ activeKey }}</span>
          </template>
        </i18n-t>
      </p>
      <div class="flex shrink-0 items-center gap-1">
        <!-- Surprise me: one hue, rolled out across the whole look. -->
        <UTooltip :text="t('themes.editor.surprise.tooltip')">
          <UButton
            icon="i-lucide-dices"
            size="xs"
            color="neutral"
            variant="ghost"
            square
            class="surprise-btn"
            :aria-label="t('themes.editor.surprise.label')"
            @click="surpriseMe()"
          />
        </UTooltip>
        <UTooltip :text="t('themes.editor.switchMode')">
          <UButton
            :icon="activeKey === 'dark' ? 'i-lucide-sun' : 'i-lucide-moon'"
            size="xs"
            color="neutral"
            variant="ghost"
            square
            :aria-label="t('themes.editor.switchMode')"
            @click="toggleMode()"
          />
        </UTooltip>
      </div>
    </div>

    <!-- A miniature of the app, painted by the real stylesheet (see the
         component header) — every edit below lands here first. -->
    <ThemesPreviewStage />

    <!-- ======================= General (base look) ======================= -->
    <ThemesEditorSectionHeader
      :item="tabItems[0]!"
      :open="tab === tabItems[0]!.value"
      @toggle="toggleSection(tabItems[0]!.value)"
    />
    <div v-if="tab === 'general'" class="p-2">
      <!-- Accent -->
      <ThemesEditorSection :title="t('themes.editor.accent')" icon="i-lucide-droplet" :customized="customized('accent')" @reset="resetSection('accent')">
        <div class="flex flex-wrap gap-1.5 px-1">
          <UTooltip v-for="name in PALETTES" :key="name" :text="name">
            <button
              type="button"
              class="size-5 rounded-full ring-offset-2 ring-offset-default transition focus:outline-none focus-visible:ring-1 focus-visible:ring-primary"
              :class="isPalette(name) ? 'ring-1 ring-primary' : 'hover:scale-110'"
              :style="{ backgroundColor: PALETTE_HEX[name] }"
              :aria-label="name"
              :aria-pressed="isPalette(name)"
              @click="pickPalette(name)"
            />
          </UTooltip>
          <UPopover>
            <UTooltip :text="t('themes.editor.customColor')">
              <button
                type="button"
                class="relative grid size-5 place-items-center overflow-hidden rounded-full ring-offset-2 ring-offset-default transition focus:outline-none focus-visible:ring-1 focus-visible:ring-primary"
                :class="isCustomAccent ? 'ring-1 ring-primary' : 'border border-dashed border-default text-dimmed hover:scale-110 hover:text-default'"
                :aria-label="t('themes.editor.customAccentColor')"
                :aria-pressed="isCustomAccent"
                :style="isCustomAccent ? { backgroundColor: customHex } : undefined"
              >
                <UIcon v-if="!isCustomAccent" name="i-lucide-plus" class="size-3" />
              </button>
            </UTooltip>
            <template #content>
              <div class="flex flex-col gap-2 p-2">
                <UColorPicker v-model="customHex" size="md" />
                <UInput v-model="customHex" size="xs" class="w-full font-mono" />
              </div>
            </template>
          </UPopover>
        </div>
        <!-- Second accent colour — the Supporter line on the plans card. -->
        <ThemesTierGate feature="gradientAccent" :title="t('themes.editor.gradientAccents')" class="mt-3">
          <div class="flex flex-wrap gap-1.5">
            <UTooltip v-for="name in GRADIENT_ACCENTS" :key="name" :text="name">
              <button
                type="button"
                class="h-5 w-8 rounded-full ring-offset-2 ring-offset-default transition focus:outline-none focus-visible:ring-1 focus-visible:ring-primary"
                :class="isGradient(name) ? 'ring-1 ring-primary' : 'hover:scale-110'"
                :style="{ background: gradientAccentCss(GRADIENT_ACCENT_DEFS[name]) }"
                :aria-label="name"
                :aria-pressed="isGradient(name)"
                @click="pickGradient(name)"
              />
            </UTooltip>
          </div>
        </ThemesTierGate>

        <!-- Build your own — Sponsor. The stops edit the live accent, so the app
             behind the panel repaints as each one moves. -->
        <ThemesTierGate feature="customGradient" :title="t('themes.editor.customGradient.title')" class="mt-3">
          <div class="flex flex-col gap-2">
            <button
              type="button"
              class="h-7 w-full rounded-lg border transition focus:outline-none focus-visible:ring-1 focus-visible:ring-primary"
              :class="prefs.rgbMode
                ? 'rgb-mode-fill border-transparent'
                : isCustomGradient ? 'border-primary ring-1 ring-primary' : 'border-dashed border-default hover:border-accented'"
              :style="!prefs.rgbMode && isCustomGradient ? { background: customGradientCss } : undefined"
              :aria-pressed="isCustomGradient"
              :aria-label="t('themes.editor.customGradient.build')"
              @click="startCustomGradient()"
            >
              <span v-if="!isCustomGradient && !prefs.rgbMode" class="text-[10px] text-dimmed">
                {{ t('themes.editor.customGradient.build') }}
              </span>
            </button>

            <template v-if="customGradient">
              <div class="flex items-center justify-between gap-2 text-xs text-muted">
                <span>{{ t('themes.editor.customGradient.from') }}</span>
                <ThemesColorPopover
                  :model-value="customGradient.from"
                  :fallback="customGradient.from"
                  @update:model-value="setGradientStop('from', $event)"
                />
              </div>
              <div class="flex items-center justify-between gap-2 text-xs text-muted">
                <span>{{ t('themes.editor.customGradient.mid') }}</span>
                <ThemesColorPopover
                  :model-value="customGradient.mid"
                  :fallback="customGradient.from"
                  clearable
                  @update:model-value="setGradientStop('mid', $event)"
                />
              </div>
              <div class="flex items-center justify-between gap-2 text-xs text-muted">
                <span>{{ t('themes.editor.customGradient.to') }}</span>
                <ThemesColorPopover
                  :model-value="customGradient.to"
                  :fallback="customGradient.to"
                  @update:model-value="setGradientStop('to', $event)"
                />
              </div>
              <div class="flex items-center justify-between gap-2 text-xs text-muted">
                <span>{{ t('themes.editor.customGradient.angle') }}</span>
                <USelect
                  :model-value="customGradient.angle"
                  :items="gradientAngleItems"
                  size="xs"
                  class="w-24"
                  @update:model-value="setGradientAngle(Number($event))"
                />
              </div>
            </template>

            <div class="flex items-start justify-between gap-3 border-t border-default/60 pt-2">
              <div class="min-w-0">
                <div class="flex items-center gap-2">
                  <span
                    class="rgb-led-strip"
                    :class="{ 'rgb-led-strip--live': prefs.rgbMode }"
                    aria-hidden="true"
                  />
                  <span class="text-xs text-muted">{{ t('themes.editor.rgbMode.title') }}</span>
                </div>
                <p class="pt-0.5 text-xs text-dimmed">{{ t('themes.editor.rgbMode.hint') }}</p>
              </div>
              <USwitch
                :model-value="prefs.rgbMode"
                size="sm"
                class="mt-0.5 shrink-0"
                :aria-label="t('themes.editor.rgbMode.title')"
                @update:model-value="setGated('rgbMode', $event, 'rgbMode')"
              />
            </div>
          </div>
        </ThemesTierGate>
      </ThemesEditorSection>

      <!-- Neutral (page background, surfaces, borders and text tone) -->
      <ThemesEditorSection :title="t('themes.editor.neutral')" icon="i-lucide-blend" :customized="customized('neutral')" @reset="resetSection('neutral')">
        <div class="flex gap-1.5 px-1">
          <UTooltip v-for="name in NEUTRALS" :key="name" :text="name">
            <button
              type="button"
              class="size-5 rounded-full border border-default ring-offset-2 ring-offset-default transition focus:outline-none focus-visible:ring-1 focus-visible:ring-primary"
              :class="(!isCustomNeutral && activeTheme.neutral === name) ? 'ring-1 ring-primary' : 'hover:scale-110'"
              :style="{ backgroundColor: NEUTRAL_HEX[name][activeKey] }"
              :aria-label="name"
              :aria-pressed="!isCustomNeutral && activeTheme.neutral === name"
              @click="pickNeutral(name)"
            />
          </UTooltip>
          <UPopover>
            <UTooltip :text="t('themes.editor.customNeutral')">
              <button
                type="button"
                class="relative grid size-5 place-items-center overflow-hidden rounded-full ring-offset-2 ring-offset-default transition focus:outline-none focus-visible:ring-1 focus-visible:ring-primary"
                :class="isCustomNeutral ? 'ring-1 ring-primary' : 'border border-dashed border-default text-dimmed hover:scale-110 hover:text-default'"
                :aria-label="t('themes.editor.customNeutral')"
                :aria-pressed="isCustomNeutral"
                :style="isCustomNeutral ? { backgroundColor: neutralCustomHex } : undefined"
              >
                <UIcon v-if="!isCustomNeutral" name="i-lucide-plus" class="size-3" />
              </button>
            </UTooltip>
            <template #content>
              <div class="flex flex-col gap-2 p-2">
                <UColorPicker v-model="neutralCustomHex" size="md" />
                <UInput v-model="neutralCustomHex" size="xs" class="w-full font-mono" />
              </div>
            </template>
          </UPopover>
        </div>
        <p class="px-1 pt-1.5 text-xs text-dimmed">
          <i18n-t keypath="themes.editor.neutralHint" tag="span">
            <template #target>
              <span class="text-muted">{{ t('themes.editor.neutralHintTarget') }}</span>
            </template>
          </i18n-t>
        </p>
      </ThemesEditorSection>

      <!-- Surfaces -->
      <ThemesEditorSection :title="t('themes.editor.surfaces.title')" icon="i-lucide-layers" :customized="customized('surfaces')" @reset="resetSection('surfaces')">
        <ThemesColorRows :fields="surfaceFields" :values="activeTheme.surfaces" :fallback="modeFallback" @set="(key, value) => setDomainColor('surfaces', key, value)" />
      </ThemesEditorSection>

      <!-- Text (Heading / Body / Muted → Nuxt UI's text scale) -->
      <ThemesEditorSection :title="t('themes.editor.text.title')" icon="i-lucide-type" :customized="customized('text')" @reset="resetSection('text')">
        <ThemesColorRows :fields="textFields" :values="activeTheme.text" :fallback="modeFallback" @set="(key, value) => setDomainColor('text', key, value)" />
      </ThemesEditorSection>

      <!-- Radius (app chrome; widget radius lives in the Widgets tab) -->
      <ThemesEditorSection :title="t('themes.editor.radius')" icon="i-lucide-square-round-corner" :customized="customized('radius')" @reset="resetSection('radius')">
        <div class="flex items-center justify-between gap-2 px-1">
          <span class="text-xs text-muted">{{ t('themes.editor.app') }}</span>
          <div class="flex items-center gap-2">
            <UiSegmentedControl
              :model-value="prefs.radius"
              :items="radiusItems"
              @update:model-value="prefs.radius = $event as keyof typeof RADII; touched()"
            />
            <div class="size-6 shrink-0 border border-accented bg-elevated" :style="{ borderRadius: RADII[prefs.radius] }" />
          </div>
        </div>
      </ThemesEditorSection>

      <!-- Density -->
      <ThemesEditorSection :title="t('themes.editor.densityTitle')" icon="i-lucide-rows-3" :customized="customized('density')" @reset="resetSection('density')">
        <UiSegmentedControl
          :model-value="prefs.density"
          :items="densityItems"
          @update:model-value="prefs.density = $event as keyof typeof DENSITIES; touched()"
        />
      </ThemesEditorSection>

      <!-- Layout: the header's edge + direction (desktop / mobile) and the rail's side. -->
      <ThemesEditorSection :title="t('themes.editor.layoutTitle')" icon="i-lucide-layout-panel-top" :customized="customized('layout')" @reset="resetSection('layout')">
        <div class="flex flex-col gap-1.5">
          <div v-for="row in layoutRows" :key="row.key" class="flex items-center justify-between gap-2 px-1">
            <span class="text-xs text-muted">{{ t(`themes.editor.layout.${row.key}`) }}</span>
            <UiSegmentedControl
              :model-value="row.value"
              :items="row.items"
              @update:model-value="row.set(String($event)); touched()"
            />
          </div>
        </div>
        <p class="px-1 pt-1.5 text-xs text-dimmed">{{ t('themes.editor.layoutHint') }}</p>
      </ThemesEditorSection>

      <!-- Depth: one multiplier every floating surface folds into its own shadow. -->
      <ThemesEditorSection :title="t('themes.editor.elevationTitle')" icon="i-lucide-layers-2" :customized="customized('elevation')" @reset="resetSection('elevation')">
        <ThemesTierGate feature="elevation" dense>
          <UiSegmentedControl
            :model-value="prefs.elevation"
            :items="elevationItems"
            @update:model-value="setGated('elevation', $event as ElevationKey, 'elevation')"
          />
        </ThemesTierGate>
        <p class="px-1 pt-1.5 text-xs text-dimmed">{{ t('themes.editor.elevationHint') }}</p>
      </ThemesEditorSection>

      <!-- Logo: the header brand (full wordmark / square icon / hidden), and on Elite
           your own logo in place of Nexow's across the whole app. -->
      <ThemesEditorSection :title="t('themes.editor.logoTitle')" icon="i-lucide-badge" :customized="customized('logo')" @reset="resetSection('logo')">
        <UiSegmentedControl
          :model-value="prefs.logo"
          :items="logoItems"
          @update:model-value="pickLogo($event as LogoMode)"
        />
        <ThemesTierGate feature="brandLogo" class="mx-1 mt-3">
          <div class="flex items-center justify-between gap-3">
            <div class="flex min-w-0 items-center gap-2.5">
              <span class="grid size-8 shrink-0 place-items-center overflow-hidden rounded-md bg-elevated">
                <img v-if="prefs.brandLogo" :src="prefs.brandLogo" alt="" class="size-6 object-contain">
                <UiNexowMarkIcon v-else size="sm" />
              </span>
              <div class="min-w-0">
                <p class="text-xs leading-snug text-muted">{{ t('themes.editor.brandLogo.title') }}</p>
                <p class="pt-0.5 text-xs leading-snug text-dimmed">{{ t('themes.editor.brandLogo.hint') }}</p>
              </div>
            </div>
            <div class="flex shrink-0 items-center gap-1">
              <UButton
                v-if="prefs.brandLogo"
                icon="i-lucide-x"
                color="neutral"
                variant="ghost"
                size="xs"
                :aria-label="t('themes.editor.brandLogo.remove')"
                @click="removeBrandLogo"
              />
              <UButton
                icon="i-lucide-upload"
                color="neutral"
                variant="soft"
                size="xs"
                :label="prefs.brandLogo ? t('themes.editor.brandLogo.replace') : t('themes.editor.brandLogo.upload')"
                :loading="brandLogoUploading"
                @click="brandLogoInput?.click()"
              />
            </div>
          </div>
          <input
            ref="brandLogoInput"
            type="file"
            accept="image/png,image/jpeg,image/webp,image/gif,image/svg+xml"
            class="hidden"
            @change="onBrandLogoPicked"
          >
        </ThemesTierGate>
      </ThemesEditorSection>

      <!-- Fonts (Sans = UI text everywhere, Mono = code / numbers / kbd). -->
      <ThemesEditorSection :title="t('themes.editor.fonts.title')" icon="i-lucide-a-large-small" :customized="customized('fonts')" @reset="resetSection('fonts')">
        <div class="flex flex-col gap-2.5 px-1">
          <div class="flex items-center justify-between gap-2">
            <span class="text-xs text-muted">{{ t('themes.editor.fonts.sans') }}</span>
            <USelect v-model="prefs.fonts.sans" :items="sansItems" size="xs" class="w-40" @update:model-value="touched()">
              <template #item-label="{ item }">
                <span :style="{ fontFamily: item.font }">{{ item.label }}</span>
              </template>
            </USelect>
          </div>
          <div class="flex items-center justify-between gap-2">
            <span class="text-xs text-muted">{{ t('themes.editor.fonts.mono') }}</span>
            <USelect v-model="prefs.fonts.mono" :items="monoItems" size="xs" class="w-40" @update:model-value="touched()">
              <template #item-label="{ item }">
                <span :style="{ fontFamily: item.font }">{{ item.label }}</span>
              </template>
            </USelect>
          </div>
        </div>
      </ThemesEditorSection>

      <!-- Tracking: free, and the one typographic knob that changes the app's
           whole texture without touching the layout geometry. -->
      <ThemesEditorSection
        :title="t('themes.editor.letterSpacingTitle')"
        icon="i-lucide-between-horizontal-end"
        :customized="customized('letterSpacing')"
        @reset="resetSection('letterSpacing')"
      >
        <UiSegmentedControl
          :model-value="prefs.letterSpacing"
          :items="letterSpacingItems"
          @update:model-value="prefs.letterSpacing = $event as LetterSpacingKey; touched()"
        />
        <p
          class="px-1 pt-1.5 text-xs text-dimmed"
          :style="{ letterSpacing: LETTER_SPACINGS[prefs.letterSpacing] }"
        >{{ t('themes.editor.letterSpacingHint') }}</p>
      </ThemesEditorSection>
    </div>

    <!-- ======================= Canvas ======================= -->
    <ThemesEditorSectionHeader
      :item="tabItems[1]!"
      :open="tab === tabItems[1]!.value"
      @toggle="toggleSection(tabItems[1]!.value)"
    />
    <div v-if="tab === 'canvas'" class="p-2">
      <!-- Backdrop pattern. Each tile previews with the real `.canvas-pattern--*`
           CSS at a small cell, so the picker can't drift from the canvas. -->
      <ThemesEditorSection
        :title="t('themes.editor.canvas.patternTitle')"
        icon="i-lucide-grid-2x2"
        :customized="customized('canvasPattern')"
        @reset="resetSection('canvasPattern')"
      >
        <!-- Every tile paints, whatever it costs; each carries its own tier's
             lock, so a Sponsor pattern never looks like a Supporter one. -->
        <div class="grid grid-cols-3 gap-2 px-1">
          <ThemesPatternSwatch
            v-for="p in canvasPatternItems"
            :key="p.value"
            :pattern="p.value"
            :label="p.label"
            :tier="p.tier"
            :selected="prefs.canvasPattern === p.value"
            :locked="p.locked"
            @select="pickCanvasPattern(p.value, p.locked)"
          />
        </div>

        <div class="mt-3 flex items-center justify-between gap-2 px-1">
          <span class="text-xs text-muted">{{ t('themes.editor.canvas.patternScale') }}</span>
          <UiSegmentedControl
            :model-value="prefs.canvasPatternScale"
            :items="canvasScaleItems"
            @update:model-value="prefs.canvasPatternScale = $event as keyof typeof CANVAS_PATTERN_SCALES; touched()"
          />
        </div>

        <!-- Vignette: free, and the cheapest way to make a busy canvas readable. -->
        <div class="mt-3 flex items-center justify-between gap-2 px-1">
          <span class="text-xs text-muted">{{ t('themes.editor.vignetteTitle') }}</span>
          <UiSegmentedControl
            :model-value="prefs.canvasVignette"
            :items="vignetteItems"
            @update:model-value="prefs.canvasVignette = $event as CanvasVignetteKey; touched()"
          />
        </div>

        <!-- Aurora: a slow accent glow drifting behind the pattern. -->
        <ThemesTierGate feature="canvasAurora" class="mx-1 mt-3">
          <div class="flex items-start justify-between gap-3">
            <div class="min-w-0">
              <span class="text-xs text-muted">{{ t('themes.editor.canvas.aurora') }}</span>
              <p class="pt-0.5 text-xs text-dimmed">{{ t('themes.editor.canvas.auroraHint') }}</p>
            </div>
            <USwitch
              :model-value="prefs.canvasAurora && !auroraLocked"
              size="sm"
              class="mt-0.5 shrink-0"
              :aria-label="t('themes.editor.canvas.aurora')"
              @update:model-value="toggleAurora($event)"
            />
          </div>
        </ThemesTierGate>

        <!-- …and how hard it blows. Sponsor. -->
        <ThemesTierGate feature="auroraMotion" :title="t('themes.editor.canvas.auroraMotion')" class="mx-1 mt-2">
          <UiSegmentedControl
            :model-value="prefs.auroraMotion"
            :items="auroraMotionItems"
            @update:model-value="setGated('auroraMotion', $event as AuroraMotionKey, 'auroraMotion')"
          />
        </ThemesTierGate>
      </ThemesEditorSection>

      <ThemesEditorSection :title="t('themes.editor.canvas.title')" icon="i-lucide-layout-dashboard" :customized="customized('canvas')" @reset="resetSection('canvas')">
        <ThemesColorRows :fields="canvasFields" :values="activeTheme.canvas" :fallback="modeFallback" @set="(key, value) => setDomainColor('canvas', key, value)" />
        <p class="px-1 pt-1.5 text-xs text-dimmed">{{ t('themes.editor.canvas.hint') }}</p>
      </ThemesEditorSection>

      <!-- Minimum widget width (small-screen reflow) -->
      <ThemesEditorSection :title="t('themes.editor.minWidthTitle')" icon="i-lucide-move-horizontal" :customized="customized('minWidgetWidth')" @reset="resetSection('minWidgetWidth')">
        <UiSegmentedControl
          :model-value="prefs.minWidgetWidth"
          :items="minWidgetWidthItems"
          @update:model-value="prefs.minWidgetWidth = $event as keyof typeof MIN_WIDGET_WIDTHS; touched()"
        />
        <p class="px-1 pt-1.5 text-xs text-dimmed">{{ t('themes.editor.minWidthHint') }}</p>
      </ThemesEditorSection>
    </div>

    <!-- ======================= Widgets ======================= -->
    <ThemesEditorSectionHeader
      :item="tabItems[2]!"
      :open="tab === tabItems[2]!.value"
      @toggle="toggleSection(tabItems[2]!.value)"
    />
    <div v-if="tab === 'widgets'" class="p-2">
      <ThemesEditorSection :title="t('themes.editor.internalWidgets')" icon="i-lucide-layout-grid" :customized="customized('widgets')" @reset="resetSection('widgets')">
        <ThemesColorRows :fields="widgetFields" :values="activeTheme.widgets" :fallback="(f) => widgetFallback(f.key as keyof ThemeDef['widgets'])" @set="(key, value) => setDomainColor('widgets', key, value)" />
        <div class="mt-1 flex items-center justify-between gap-2 px-1">
          <span class="text-xs text-muted">{{ t('themes.editor.widgetRadius') }}</span>
          <div class="flex items-center gap-2">
            <UiSegmentedControl
              :model-value="prefs.widgetRadius"
              :items="widgetRadiusItems"
              @update:model-value="prefs.widgetRadius = $event as keyof typeof WIDGET_RADII; touched()"
            />
            <div class="size-6 shrink-0 border border-accented bg-elevated" :style="{ borderRadius: WIDGET_RADII[prefs.widgetRadius] }" />
          </div>
        </div>

        <!-- The box shell itself: solid, frosted, or outline-only. -->
        <ThemesTierGate feature="widgetSurface" :title="t('themes.editor.widgetSurfaceTitle')" class="mx-1 mt-3">
          <UiSegmentedControl
            :model-value="prefs.widgetSurface"
            :items="widgetSurfaceItems"
            @update:model-value="setGated('widgetSurface', $event as WidgetSurfaceKey, 'widgetSurface')"
          />
        </ThemesTierGate>

        <!-- …and what it does under the pointer. -->
        <ThemesTierGate feature="widgetHover" :title="t('themes.editor.widgetHoverTitle')" class="mx-1 mt-2">
          <UiSegmentedControl
            :model-value="prefs.widgetHover"
            :items="widgetHoverItems"
            @update:model-value="setGated('widgetHover', $event as WidgetHoverKey, 'widgetHover')"
          />
        </ThemesTierGate>
      </ThemesEditorSection>
    </div>

    <!-- ======================= Panels ======================= -->
    <ThemesEditorSectionHeader
      :item="tabItems[3]!"
      :open="tab === tabItems[3]!.value"
      @toggle="toggleSection(tabItems[3]!.value)"
    />
    <div v-if="tab === 'panels'" class="p-2">
      <ThemesEditorSection :title="t('themes.editor.panels.title')" icon="i-lucide-panel-right" :customized="customized('panels')" @reset="resetSection('panels')">
        <ThemesColorRows :fields="panelFields" :values="activeTheme.panels" :fallback="modeFallback" @set="(key, value) => setDomainColor('panels', key, value)" />
        <p class="px-1 pt-1.5 text-xs text-dimmed">{{ t('themes.editor.panels.hint') }}</p>
      </ThemesEditorSection>

      <ThemesEditorSection
        :title="t('themes.editor.panelSurfaceTitle')"
        icon="i-lucide-blinds"
        :customized="customized('panelSurface')"
        @reset="resetSection('panelSurface')"
      >
        <!-- Frosted panels — the canvas shows through the chrome. -->
        <ThemesTierGate feature="panelGlass" :title="t('themes.editor.panelGlassTitle')">
          <UiSegmentedControl
            :model-value="prefs.panelGlass"
            :items="panelGlassItems"
            @update:model-value="setGated('panelGlass', $event as PanelGlassKey, 'panelGlass')"
          />
        </ThemesTierGate>

        <!-- The open panel's left edge: accent, or the neutral border (default). -->
        <div class="mt-2 flex items-start justify-between gap-3">
          <div class="min-w-0">
            <span class="text-xs text-muted">{{ t('themes.editor.panelAccentBorderTitle') }}</span>
            <p class="pt-0.5 text-xs text-dimmed">{{ t('themes.editor.panelAccentBorderHint') }}</p>
          </div>
          <USwitch
            :model-value="prefs.panelAccentBorder"
            size="sm"
            class="mt-0.5 shrink-0"
            :aria-label="t('themes.editor.panelAccentBorderTitle')"
            @update:model-value="prefs.panelAccentBorder = $event; touched()"
          />
        </div>

        <!-- Accent bloom along the open panel's edge. -->
        <ThemesTierGate feature="panelGlow" class="mt-2">
          <div class="flex items-start justify-between gap-3">
            <div class="min-w-0">
              <span class="text-xs text-muted">{{ t('themes.editor.panelGlowTitle') }}</span>
              <p class="pt-0.5 text-xs text-dimmed">{{ t('themes.editor.panelGlowHint') }}</p>
            </div>
            <USwitch
              :model-value="prefs.panelGlow"
              size="sm"
              class="mt-0.5 shrink-0"
              :aria-label="t('themes.editor.panelGlowTitle')"
              @update:model-value="setGated('panelGlow', $event, 'panelGlow')"
            />
          </div>
        </ThemesTierGate>

        <!-- That edge as a light, with the accent beam running down it. -->
        <ThemesTierGate feature="panelEdgeBeam" class="mt-2">
          <div class="flex items-start justify-between gap-3">
            <div class="min-w-0">
              <span class="text-xs text-muted">{{ t('themes.editor.panelEdgeBeamTitle') }}</span>
              <p class="pt-0.5 text-xs text-dimmed">{{ t('themes.editor.panelEdgeBeamHint') }}</p>
            </div>
            <USwitch
              :model-value="prefs.panelEdgeBeam"
              size="sm"
              class="mt-0.5 shrink-0"
              :aria-label="t('themes.editor.panelEdgeBeamTitle')"
              @update:model-value="setGated('panelEdgeBeam', $event, 'panelEdgeBeam')"
            />
          </div>
        </ThemesTierGate>
      </ThemesEditorSection>
    </div>

    <!-- ======================= Loader ======================= -->
    <ThemesEditorSectionHeader
      :item="tabItems[4]!"
      :open="tab === tabItems[4]!.value"
      @toggle="toggleSection(tabItems[4]!.value)"
    />
    <div v-if="tab === 'loader'" class="p-2">
      <ThemesEditorSection :title="t('themes.editor.splashLoaderTitle')" icon="i-lucide-loader-circle" :customized="customized('splashLoader')" @reset="resetSection('splashLoader')">
        <!-- Each tile runs a miniature of the real boot animation, in the theme's
             own progress color, so the pick is made by watching rather than reading. -->
        <div class="grid grid-cols-3 gap-2 px-1">
          <ThemesLoaderSwatch
            v-for="l in splashLoaderItems"
            :key="l.value"
            :loader="l.value"
            :label="l.label"
            :tier="l.tier"
            :selected="prefs.splashLoader === l.value"
            :locked="l.locked"
            :fill="splashPreviewFill"
            @select="pickSplashLoader(l.value, l.locked)"
          />
        </div>
        <div
          v-for="f in splashLoaderColorFields"
          :key="f.key"
          class="mt-2 flex items-center justify-between px-1 py-1 text-xs text-muted"
        >
          <span>{{ f.label }}</span>
          <ThemesColorPopover
            :model-value="prefs.splashLoaderColors[activeKey][f.key]"
            :fallback="modeFallback(f)"
            clearable
            @update:model-value="setSplashLoaderColor(f.key, $event)"
          />
        </div>
        <p class="px-1 pt-1.5 text-xs text-dimmed">{{ t('themes.editor.splashLoaderHint') }}</p>

        <!-- The mark in the middle of the splash: Nexow's, or your own face. -->
        <ThemesTierGate feature="splashAvatar" class="mx-1 mt-3">
          <div class="flex items-center justify-between gap-3">
            <div class="flex min-w-0 items-center gap-2.5">
              <UAvatar
                v-if="splashAvatarUrl"
                :src="splashAvatarUrl"
                size="md"
                class="shrink-0"
                alt=""
              />
              <span v-else class="grid size-8 shrink-0 place-items-center rounded-full bg-elevated">
                <UiNexowMarkIcon size="sm" />
              </span>
              <div class="min-w-0">
                <p class="text-xs leading-snug text-muted">{{ t('themes.editor.splashAvatar.title') }}</p>
                <p class="pt-0.5 text-xs leading-snug text-dimmed">
                  {{ splashAvatarUrl ? t('themes.editor.splashAvatar.hint') : t('themes.editor.splashAvatar.noAvatar') }}
                </p>
              </div>
            </div>
            <USwitch
              :model-value="prefs.splashAvatar && !splashAvatarLocked"
              size="sm"
              class="shrink-0"
              :aria-label="t('themes.editor.splashAvatar.title')"
              @update:model-value="setGated('splashAvatar', $event, 'splashAvatar')"
            />
          </div>
        </ThemesTierGate>
      </ThemesEditorSection>

      <!-- In-app loading placeholders (panels, widgets, lists): pulsing or still.
           The two bars are real `nexow-skeleton`s, so they obey the pick live. -->
      <ThemesEditorSection :title="t('themes.editor.skeletonMotionTitle')" icon="i-lucide-rows-3" :customized="customized('skeletonMotion')" @reset="resetSection('skeletonMotion')">
        <UiSegmentedControl
          :model-value="prefs.skeletonMotion"
          :items="skeletonMotionItems"
          @update:model-value="prefs.skeletonMotion = $event as SkeletonMotionKey; touched()"
        />
        <div class="flex flex-col gap-2 px-1 pt-3" aria-hidden="true">
          <div class="nexow-skeleton h-3 w-full animate-pulse rounded-full bg-elevated" />
          <div class="nexow-skeleton h-3 w-2/3 animate-pulse rounded-full bg-elevated" />
        </div>
        <p class="px-1 pt-1.5 text-xs text-dimmed">{{ t('themes.editor.skeletonMotionHint') }}</p>
      </ThemesEditorSection>
    </div>

    <!-- ======================= Modal (+ toasts) ======================= -->
    <ThemesEditorSectionHeader
      :item="tabItems[5]!"
      :open="tab === tabItems[5]!.value"
      @toggle="toggleSection(tabItems[5]!.value)"
    />
    <div v-if="tab === 'modal'" class="p-2">
      <!-- Glass strength is free: it drives modals, toasts AND the dock, so it's
           the one control here that changes the app's texture rather than a colour. -->
      <ThemesEditorSection
        :title="t('themes.editor.glassTitle')"
        icon="i-lucide-square-dashed-bottom"
        :customized="customized('glass')"
        @reset="resetSection('glass')"
      >
        <UiSegmentedControl
          :model-value="prefs.glass"
          :items="glassItems"
          @update:model-value="prefs.glass = $event as GlassLevelKey; touched()"
        />
        <p class="px-1 pt-1.5 text-xs text-dimmed">{{ t('themes.editor.glassHint') }}</p>
      </ThemesEditorSection>

      <ThemesEditorSection :title="t('themes.editor.modal.title')" icon="i-lucide-app-window" :customized="customized('modal')" @reset="resetSection('modal')">
        <ThemesColorRows :fields="modalFields" :values="activeTheme.modal" :fallback="modeFallback" @set="(key, value) => setDomainColor('modal', key, value)" />
        <p class="px-1 pt-1.5 text-xs text-dimmed">{{ t('themes.editor.modal.hint') }}</p>
      </ThemesEditorSection>

      <ThemesEditorSection :title="t('themes.editor.toast.title')" icon="i-lucide-bell" :customized="customized('toast')" @reset="resetSection('toast')">
        <ThemesColorRows :fields="toastFields" :values="activeTheme.toast" :fallback="modeFallback" @set="(key, value) => setDomainColor('toast', key, value)" />
      </ThemesEditorSection>
    </div>

    <!-- ======================= Profile ======================= -->
    <ThemesEditorSectionHeader
      :item="tabItems[6]!"
      :open="tab === tabItems[6]!.value"
      @toggle="toggleSection(tabItems[6]!.value)"
    />
    <div v-if="tab === 'profile'" class="p-2">
      <ThemesEditorSection :title="t('themes.editor.profile.title')" icon="i-lucide-user-round" :customized="customized('profile')" @reset="resetSection('profile')">
        <ThemesColorRows :fields="profileFields" :values="activeTheme.profile" :fallback="modeFallback" @set="(key, value) => setDomainColor('profile', key, value)" />
        <p class="px-1 pt-1.5 text-xs text-dimmed">{{ t('themes.editor.profile.hint') }}</p>
      </ThemesEditorSection>

      <ThemesEditorSection
        :title="t('themes.editor.profileGlowTitle')"
        icon="i-lucide-sparkles"
        :customized="customized('profileGlow')"
        @reset="resetSection('profileGlow')"
      >
        <!-- Travels with the theme snapshot, so visitors see the owner's aura —
             the same rule the rest of the profile theme already follows. -->
        <ThemesTierGate feature="profileGlow" dense>
          <div class="flex items-start justify-between gap-3">
            <div class="min-w-0">
              <span class="text-xs text-muted">{{ t('themes.editor.profileGlowTitle') }}</span>
              <p class="pt-0.5 text-xs text-dimmed">{{ t('themes.editor.profileGlowHint') }}</p>
            </div>
            <USwitch
              :model-value="prefs.profileGlow"
              size="sm"
              class="mt-0.5 shrink-0"
              :aria-label="t('themes.editor.profileGlowTitle')"
              @update:model-value="setGated('profileGlow', $event, 'profileGlow')"
            />
          </div>
        </ThemesTierGate>
      </ThemesEditorSection>
    </div>
  </div>
</template>

<style scoped>
/* The dice tumble on hover — the roller is the one control here that isn't a
   setting, so it gets the one flourish. */
.surprise-btn :deep(span) {
  transition: transform 0.35s cubic-bezier(0.34, 1.56, 0.64, 1);
}
.surprise-btn:hover :deep(span) {
  transform: rotate(-18deg) scale(1.12);
}
.surprise-btn:active :deep(span) {
  transform: rotate(180deg) scale(0.92);
}

.rgb-led-strip,
.rgb-mode-fill {
  background: linear-gradient(
    90deg,
    #ef4444,
    #f59e0b,
    #eab308,
    #22c55e,
    #06b6d4,
    #3b82f6,
    #a855f7,
    #ec4899,
    #ef4444
  );
  background-size: 300% 100%;
}
.rgb-led-strip {
  display: inline-block;
  width: 1.75rem;
  height: 0.45rem;
  flex-shrink: 0;
  border-radius: 999px;
  background-position: 0% 50%;
}
.rgb-led-strip--live,
.rgb-mode-fill {
  animation: rgb-led-slide 18s linear infinite;
}
@keyframes rgb-led-slide {
  to { background-position: 200% 50%; }
}

@media (prefers-reduced-motion: reduce) {
  .surprise-btn :deep(span) { transition: none; transform: none; }
  .rgb-led-strip--live,
  .rgb-mode-fill { animation: none; }
}
</style>

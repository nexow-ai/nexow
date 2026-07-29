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
  gradientAccentCss, NEUTRALS, RADII, WIDGET_RADII, MIN_WIDGET_WIDTHS, DENSITIES, LOGOS, SPLASH_LOADERS,
  CANVAS_PATTERNS, CANVAS_PATTERN_SCALES, PALETTE_HEX, NEUTRAL_HEX, SANS_FONTS, MONO_FONTS,
  SPLASH_LOADER_COLOR_DEFAULTS, resolveSplashLoaderColors,
  isPremiumCanvasPattern, isPremiumSplashLoader, isPremiumLogo,
  type CanvasPatternKey, type SplashLoaderKey, type LogoMode,
  type SplashLoaderThemeColors, type ResettableSection, type ThemeDef
} from '~/composables/settings/useAppearance'
import { THEME_COLOR_DOMAINS, domainFieldKeys, type ColorDomainKey } from '~/themes/domains'
import { widgetTheme } from '~/widgets/theme'

const { prefs, activeKey, activeTheme, toggleMode, resetSection, touched } = useAppearance()
const { t } = useI18n()

// ---- domain tabs -------------------------------------------------------------
type EditorTab = 'general' | 'canvas' | 'widgets' | 'panels' | 'loader' | 'modal' | 'profile'
const tab = ref<EditorTab>('general')
const tabItems = computed(() => [
  { value: 'general', label: t('themes.editor.tabs.general'), icon: 'i-lucide-sliders-horizontal' },
  { value: 'canvas', label: t('themes.editor.tabs.canvas'), icon: 'i-lucide-layout-dashboard' },
  { value: 'widgets', label: t('themes.editor.tabs.widgets'), icon: 'i-lucide-layout-grid' },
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
// Off is translated; the widths show their raw pixel value (like the radius rows).
const minWidgetWidthItems = computed(() => (Object.entries(MIN_WIDGET_WIDTHS) as [keyof typeof MIN_WIDGET_WIDTHS, number][])
  .map(([value, px]) => ({ value, label: px === 0 ? t('themes.editor.minWidth.off') : String(px) })))
const logoItems = computed(() => (Object.keys(LOGOS) as LogoMode[]).map(value => ({ value, label: t(`themes.editor.logo.${value}`) })))
const canvasScaleItems = computed(() => (Object.keys(CANVAS_PATTERN_SCALES) as (keyof typeof CANVAS_PATTERN_SCALES)[])
  .map(value => ({ value, label: String(CANVAS_PATTERN_SCALES[value]) })))

// ---- premium (Supporter / Sponsor) appearance --------------------------------
// Locked controls stay VISIBLE and show what they'd do — the tiles animate, the
// pattern swatches paint — but selecting one routes to the plans instead of
// applying. Hiding them would make the feature undiscoverable; letting them apply
// silently would be a lie, since the apply layer gates them anyway.
const { entitled: premium, promptUpgrade } = usePremiumUi()

const canvasPatternItems = computed(() => (Object.keys(CANVAS_PATTERNS) as CanvasPatternKey[]).map(value => ({
  value,
  label: t(`themes.editor.canvas.patterns.${value}`),
  locked: isPremiumCanvasPattern(value) && !premium.value
})))
const splashLoaderItems = computed(() => (Object.keys(SPLASH_LOADERS) as SplashLoaderKey[]).map(value => ({
  value,
  label: t(`themes.editor.splashLoader.${value}`),
  locked: isPremiumSplashLoader(value) && !premium.value
})))
const logoLocked = computed(() => !premium.value)
const auroraLocked = computed(() => !premium.value)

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
  if (isPremiumLogo(value) && !premium.value) return promptUpgrade()
  prefs.value.logo = value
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
function widgetFallback(key: keyof ThemeDef['widgets']): string {
  return widgetDefaults[activeKey.value][key]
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
  activeTheme.value.accent = { type: 'gradient', name }
  touched()
}
function isGradient(name: string) {
  return activeTheme.value.accent.type === 'gradient' && activeTheme.value.accent.name === name
}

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
    case 'logo': return p.logo !== d.logo
    case 'canvasPattern':
      return p.canvasPattern !== d.canvasPattern
        || p.canvasPatternScale !== d.canvasPatternScale
        || p.canvasAurora !== d.canvasAurora
    case 'splashLoader':
      return p.splashLoader !== d.splashLoader
        || JSON.stringify(p.splashLoaderColors) !== JSON.stringify(d.splashLoaderColors)
    case 'fonts': return JSON.stringify(p.fonts) !== JSON.stringify(d.fonts)
    case 'accent':
      return JSON.stringify(p.themes[k].accent) !== JSON.stringify(d.themes[k].accent)
    case 'neutral': return p.themes[k].neutral !== d.themes[k].neutral || p.themes[k].neutralCustom !== d.themes[k].neutralCustom
    default:
      // Color domains default to all-null — any set field means customized.
      // Widgets also owns the widget radius (its reset restores both).
      return Object.values(p.themes[k][section]).some(v => v !== null)
        || (section === 'widgets' && p.widgetRadius !== d.widgetRadius)
  }
}
</script>

<template>
  <div class="pb-3">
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

    <!-- Domain tabs -->
    <div class="px-2 pt-2">
      <UiSegmentedControl
        fill
        :model-value="tab"
        :items="tabItems"
        @update:model-value="tab = $event as EditorTab"
      />
    </div>

    <!-- ======================= General (base look) ======================= -->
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
        <p class="px-1 pt-2 text-xs text-dimmed">{{ t('themes.editor.gradientAccents') }}</p>
        <div class="flex flex-wrap gap-1.5 px-1 pt-1">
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
        <div
          v-for="f in surfaceFields"
          :key="f.key"
          class="flex items-center justify-between gap-2 px-1 py-1 text-xs text-muted"
        >
          <span>{{ f.label }}</span>
          <ThemesColorPopover
            :model-value="activeTheme.surfaces[f.key]"
            :fallback="modeFallback(f)"
            clearable
            @update:model-value="setColor(activeTheme.surfaces, f.key, $event)"
          />
        </div>
      </ThemesEditorSection>

      <!-- Text (Heading / Body / Muted → Nuxt UI's text scale) -->
      <ThemesEditorSection :title="t('themes.editor.text.title')" icon="i-lucide-type" :customized="customized('text')" @reset="resetSection('text')">
        <div
          v-for="f in textFields"
          :key="f.key"
          class="flex items-center justify-between gap-2 px-1 py-1 text-xs text-muted"
        >
          <span>{{ f.label }}</span>
          <ThemesColorPopover
            :model-value="activeTheme.text[f.key]"
            :fallback="modeFallback(f)"
            clearable
            @update:model-value="setColor(activeTheme.text, f.key, $event)"
          />
        </div>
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

      <!-- Logo (header brand: full wordmark / square icon / your avatar / hidden).
           `Account` puts your profile picture in the corner as an account switcher. -->
      <ThemesEditorSection :title="t('themes.editor.logoTitle')" icon="i-lucide-badge" :customized="customized('logo')" @reset="resetSection('logo')">
        <template #actions>
          <ThemesPremiumBadge v-if="logoLocked" />
        </template>
        <UiSegmentedControl
          :model-value="prefs.logo"
          :items="logoItems"
          @update:model-value="pickLogo($event as LogoMode)"
        />
        <p class="px-1 pt-1.5 text-xs text-dimmed">
          {{ logoLocked ? t('themes.editor.logoLockedHint') : t('themes.editor.logoHint') }}
        </p>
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
    </div>

    <!-- ======================= Canvas ======================= -->
    <div v-else-if="tab === 'canvas'" class="p-2">
      <!-- Backdrop pattern. Each tile previews with the real `.canvas-pattern--*`
           CSS at a small cell, so the picker can't drift from the canvas. -->
      <ThemesEditorSection
        :title="t('themes.editor.canvas.patternTitle')"
        icon="i-lucide-grid-2x2"
        :customized="customized('canvasPattern')"
        @reset="resetSection('canvasPattern')"
      >
        <template #actions>
          <ThemesPremiumBadge v-if="!premium" />
        </template>
        <div class="grid grid-cols-3 gap-2 px-1">
          <ThemesPatternSwatch
            v-for="p in canvasPatternItems"
            :key="p.value"
            :pattern="p.value"
            :label="p.label"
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

        <!-- Aurora: a slow accent glow drifting behind the pattern. -->
        <div class="mt-2 flex items-start justify-between gap-3 px-1">
          <div class="min-w-0">
            <div class="flex items-center gap-1.5">
              <span class="text-xs text-muted">{{ t('themes.editor.canvas.aurora') }}</span>
              <ThemesPremiumBadge v-if="auroraLocked" />
            </div>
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
      </ThemesEditorSection>

      <ThemesEditorSection :title="t('themes.editor.canvas.title')" icon="i-lucide-layout-dashboard" :customized="customized('canvas')" @reset="resetSection('canvas')">
        <div
          v-for="f in canvasFields"
          :key="f.key"
          class="flex items-center justify-between gap-2 px-1 py-1 text-xs text-muted"
        >
          <span>{{ f.label }}</span>
          <ThemesColorPopover
            :model-value="activeTheme.canvas[f.key]"
            :fallback="modeFallback(f)"
            clearable
            @update:model-value="setColor(activeTheme.canvas, f.key, $event)"
          />
        </div>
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
    <div v-else-if="tab === 'widgets'" class="p-2">
      <ThemesEditorSection :title="t('themes.editor.internalWidgets')" icon="i-lucide-layout-grid" :customized="customized('widgets')" @reset="resetSection('widgets')">
        <div
          v-for="f in widgetFields"
          :key="f.key"
          class="flex items-center justify-between gap-2 px-1 py-1 text-xs text-muted"
        >
          <span>{{ f.label }}</span>
          <ThemesColorPopover
            :model-value="activeTheme.widgets[f.key]"
            :fallback="widgetFallback(f.key)"
            clearable
            @update:model-value="setColor(activeTheme.widgets, f.key, $event)"
          />
        </div>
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
      </ThemesEditorSection>
    </div>

    <!-- ======================= Panels ======================= -->
    <div v-else-if="tab === 'panels'" class="p-2">
      <ThemesEditorSection :title="t('themes.editor.panels.title')" icon="i-lucide-panel-right" :customized="customized('panels')" @reset="resetSection('panels')">
        <div
          v-for="f in panelFields"
          :key="f.key"
          class="flex items-center justify-between gap-2 px-1 py-1 text-xs text-muted"
        >
          <span>{{ f.label }}</span>
          <ThemesColorPopover
            :model-value="activeTheme.panels[f.key]"
            :fallback="modeFallback(f)"
            clearable
            @update:model-value="setColor(activeTheme.panels, f.key, $event)"
          />
        </div>
        <p class="px-1 pt-1.5 text-xs text-dimmed">{{ t('themes.editor.panels.hint') }}</p>
      </ThemesEditorSection>
    </div>

    <!-- ======================= Loader ======================= -->
    <div v-else-if="tab === 'loader'" class="p-2">
      <ThemesEditorSection :title="t('themes.editor.splashLoaderTitle')" icon="i-lucide-loader-circle" :customized="customized('splashLoader')" @reset="resetSection('splashLoader')">
        <template #actions>
          <ThemesPremiumBadge v-if="!premium" />
        </template>
        <!-- Each tile runs a miniature of the real boot animation, in the theme's
             own progress color, so the pick is made by watching rather than reading. -->
        <div class="grid grid-cols-3 gap-2 px-1">
          <ThemesLoaderSwatch
            v-for="l in splashLoaderItems"
            :key="l.value"
            :loader="l.value"
            :label="l.label"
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
      </ThemesEditorSection>
    </div>

    <!-- ======================= Modal (+ toasts) ======================= -->
    <div v-else-if="tab === 'modal'" class="p-2">
      <ThemesEditorSection :title="t('themes.editor.modal.title')" icon="i-lucide-app-window" :customized="customized('modal')" @reset="resetSection('modal')">
        <div
          v-for="f in modalFields"
          :key="f.key"
          class="flex items-center justify-between gap-2 px-1 py-1 text-xs text-muted"
        >
          <span>{{ f.label }}</span>
          <ThemesColorPopover
            :model-value="activeTheme.modal[f.key]"
            :fallback="modeFallback(f)"
            clearable
            @update:model-value="setColor(activeTheme.modal, f.key, $event)"
          />
        </div>
        <p class="px-1 pt-1.5 text-xs text-dimmed">{{ t('themes.editor.modal.hint') }}</p>
      </ThemesEditorSection>

      <ThemesEditorSection :title="t('themes.editor.toast.title')" icon="i-lucide-bell" :customized="customized('toast')" @reset="resetSection('toast')">
        <div
          v-for="f in toastFields"
          :key="f.key"
          class="flex items-center justify-between gap-2 px-1 py-1 text-xs text-muted"
        >
          <span>{{ f.label }}</span>
          <ThemesColorPopover
            :model-value="activeTheme.toast[f.key]"
            :fallback="modeFallback(f)"
            clearable
            @update:model-value="setColor(activeTheme.toast, f.key, $event)"
          />
        </div>
      </ThemesEditorSection>
    </div>

    <!-- ======================= Profile ======================= -->
    <div v-else class="p-2">
      <ThemesEditorSection :title="t('themes.editor.profile.title')" icon="i-lucide-user-round" :customized="customized('profile')" @reset="resetSection('profile')">
        <div
          v-for="f in profileFields"
          :key="f.key"
          class="flex items-center justify-between gap-2 px-1 py-1 text-xs text-muted"
        >
          <span>{{ f.label }}</span>
          <ThemesColorPopover
            :model-value="activeTheme.profile[f.key]"
            :fallback="modeFallback(f)"
            clearable
            @update:model-value="setColor(activeTheme.profile, f.key, $event)"
          />
        </div>
        <p class="px-1 pt-1.5 text-xs text-dimmed">{{ t('themes.editor.profile.hint') }}</p>
      </ThemesEditorSection>
    </div>
  </div>
</template>

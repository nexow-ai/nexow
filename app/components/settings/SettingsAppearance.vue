<script setup lang="ts">
// The Appearance tab body. Edits the *currently active* theme (light or dark) so
// changes preview live; flip the Mode control to edit the other theme. All state
// + the apply layer live in useAppearance; this file is pure presentation.
import {
  useAppearance, defaultAppearance, defaultAccentPalette, PALETTES, NEUTRALS, RADII, WIDGET_RADII, MIN_WIDGET_WIDTHS, DENSITIES, LOGOS, SPLASH_LOADERS,
  PALETTE_HEX, NEUTRAL_HEX, SANS_FONTS, MONO_FONTS, SPLASH_LOADER_COLOR_DEFAULTS,
  type Surfaces, type TextColors, type WidgetColors, type SplashLoaderThemeColors, type ResettableSection
} from '~/composables/settings/useAppearance'
import { PRESETS, applyPreset } from '~/utils/appearance/appearancePresets'
import { widgetTheme } from '~/widgets/theme'

const { prefs, activeKey, activeTheme, setMode, resetSection, touched,
  userThemes, applyUserTheme, deleteUserTheme } = useAppearance()
const { panelSwitcher, panelOverlay, panelResizable, switcherActive, switcherLocked, overlayActive, overlayLocked } = usePanelBehavior()
const { resizeNeighbors } = useWidgetBehavior()
const { t } = useI18n()

const modeItems = computed(() => [
  { value: 'light', label: t('settings.appearance.light'), icon: 'i-lucide-sun' },
  { value: 'dark', label: t('settings.appearance.dark'), icon: 'i-lucide-moon' },
  { value: 'system', label: t('settings.appearance.system'), icon: 'i-lucide-monitor' }
])
const radiusItems = (Object.keys(RADII) as (keyof typeof RADII)[]).map(value => ({ value, label: value }))
const widgetRadiusItems = (Object.keys(WIDGET_RADII) as (keyof typeof WIDGET_RADII)[]).map(value => ({ value, label: value }))
const densityItems = computed(() => (Object.keys(DENSITIES) as (keyof typeof DENSITIES)[]).map(value => ({
  value, label: t(`settings.appearance.density.${value}`)
})))
// Off is translated; the widths show their raw pixel value (like the radius rows).
const minWidgetWidthItems = computed(() => (Object.entries(MIN_WIDGET_WIDTHS) as [keyof typeof MIN_WIDGET_WIDTHS, number][])
  .map(([value, px]) => ({ value, label: px === 0 ? t('settings.appearance.minWidth.off') : String(px) })))
const logoItems = computed(() => (Object.keys(LOGOS) as (keyof typeof LOGOS)[]).map(value => ({ value, label: t(`settings.appearance.logo.${value}`) })))
const splashLoaderItems = computed(() => (Object.keys(SPLASH_LOADERS) as (keyof typeof SPLASH_LOADERS)[]).map(value => ({
  value, label: t(`settings.appearance.splashLoader.${value}`)
})))
// `font` carries the family stack so each option can render in its own typeface.
const sansItems = Object.entries(SANS_FONTS).map(([value, v]) => ({ value, label: v.label, font: v.stack }))
const monoItems = Object.entries(MONO_FONTS).map(([value, v]) => ({ value, label: v.label, font: v.stack }))
// Reka UI's Select reserves the empty string for "no selection", so the
// unsaved/edited state needs a real sentinel value.
const CUSTOM = '__custom__'
const presetItems = computed(() => [
  { value: CUSTOM, label: t('settings.appearance.custom') },
  ...PRESETS.map(p => ({ value: p.id, label: p.label })),
  ...userThemes.value.map(ut => ({ value: ut.id, label: ut.name }))
])

// "Auto" seeds the picker from the value actually on screen for the theme being
// edited, so starting an override doesn't jump to an unrelated color. Surfaces
// carry per-mode Nuxt UI defaults; widget colors reuse widgetTheme()'s built-in
// light/dark defaults so the seed never drifts from what widgets actually get.
const surfaceFields: { key: keyof Surfaces, label: string, light: string, dark: string }[] = [
  { key: 'bg', label: t('settings.appearance.surfaces.background'), light: '#ffffff', dark: '#0a0a0a' },
  { key: 'elevated', label: t('settings.appearance.surfaces.elevated'), light: '#fafafa', dark: '#171717' },
  { key: 'border', label: t('settings.appearance.surfaces.border'), light: '#e5e5e5', dark: '#262626' }
]
// Text by role → Nuxt UI's text scale. Auto seeds from the per-mode default
// token color (zinc-900/700/500 light, white/zinc-200/400 dark).
const textFields: { key: keyof TextColors, label: string, light: string, dark: string }[] = [
  { key: 'heading', label: t('settings.appearance.text.heading'), light: '#18181b', dark: '#ffffff' },
  { key: 'body', label: t('settings.appearance.text.body'), light: '#3f3f46', dark: '#e4e4e7' },
  { key: 'muted', label: t('settings.appearance.text.muted'), light: '#71717a', dark: '#a1a1aa' }
]
const widgetFields: { key: keyof WidgetColors, label: string }[] = [
  { key: 'up', label: t('settings.appearance.widgets.up') },
  { key: 'down', label: t('settings.appearance.widgets.down') },
  { key: 'grid', label: t('settings.appearance.widgets.grid') },
  { key: 'accent', label: t('settings.appearance.widgets.accent') }
]
const widgetDefaults = { light: widgetTheme(false).colors, dark: widgetTheme(true).colors }
const splashLoaderColorFields: { key: keyof SplashLoaderThemeColors, label: string, light: string, dark: string }[] = [
  { key: 'fill', label: t('settings.appearance.splashLoader.fill'), light: SPLASH_LOADER_COLOR_DEFAULTS.light.fill, dark: SPLASH_LOADER_COLOR_DEFAULTS.dark.fill },
  { key: 'bg', label: t('settings.appearance.splashLoader.background'), light: SPLASH_LOADER_COLOR_DEFAULTS.light.bg, dark: SPLASH_LOADER_COLOR_DEFAULTS.dark.bg }
]
function surfaceFallback(f: { light: string, dark: string }): string {
  return activeKey.value === 'dark' ? f.dark : f.light
}
function widgetFallback(key: keyof WidgetColors): string {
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

// --- nullable color rows (surfaces + text + widgets) ---
function setColor<T extends Surfaces | TextColors | WidgetColors>(obj: T, key: keyof T, val: string | null) {
  (obj as unknown as Record<string, string | null>)[key as string] = val
  touched()
}
function setSplashLoaderColor(key: keyof SplashLoaderThemeColors, val: string | null) {
  prefs.value.splashLoaderColors[activeKey.value][key] = val
  touched()
}

// --- presets / import-export ---
const presetModel = computed({
  get: () => prefs.value.activePreset ?? CUSTOM,
  set: (id: string) => {
    if (!id || id === CUSTOM) return
    if (PRESETS.some(p => p.id === id)) prefs.value = applyPreset(prefs.value, id)
    else applyUserTheme(id)
  }
})
const activeUserTheme = computed(() => userThemes.value.find(t => t.id === prefs.value.activePreset) ?? null)

// --- per-section "customized" flags drive the reset icons ---
function customized(section: ResettableSection): boolean {
  const d = defaultAppearance()
  const p = prefs.value
  const k = activeKey.value
  switch (section) {
    case 'radius': return p.radius !== d.radius || p.widgetRadius !== d.widgetRadius
    case 'minWidgetWidth': return p.minWidgetWidth !== d.minWidgetWidth
    case 'density': return p.density !== d.density
    case 'logo': return p.logo !== d.logo
    case 'splashLoader':
      return p.splashLoader !== d.splashLoader
        || JSON.stringify(p.splashLoaderColors) !== JSON.stringify(d.splashLoaderColors)
    case 'fonts': return JSON.stringify(p.fonts) !== JSON.stringify(d.fonts)
    case 'accent':
      return JSON.stringify(p.themes[k].accent) !== JSON.stringify(d.themes[k].accent)
    case 'neutral': return p.themes[k].neutral !== d.themes[k].neutral || p.themes[k].neutralCustom !== d.themes[k].neutralCustom
    case 'surfaces': return JSON.stringify(p.themes[k].surfaces) !== JSON.stringify(d.themes[k].surfaces)
    case 'text': return JSON.stringify(p.themes[k].text) !== JSON.stringify(d.themes[k].text)
    case 'widgets': return JSON.stringify(p.themes[k].widgets) !== JSON.stringify(d.themes[k].widgets)
    default: return false
  }
}
</script>

<template>
  <div class="p-2 pb-3">
    <!-- Mode -->
    <SettingsAppearanceSection :title="$t('settings.appearance.mode')" icon="i-lucide-sun-moon">
      <UiSegmentedControl
        :model-value="prefs.mode"
        :items="modeItems"
        @update:model-value="setMode($event as 'light' | 'dark' | 'system')"
      />
      <p class="px-1 pt-1.5 text-xs text-dimmed">
        <i18n-t keypath="settings.appearance.editingTheme" tag="span">
          <template #theme>
            <span class="font-medium text-muted">{{ activeKey }}</span>
          </template>
        </i18n-t>
      </p>
    </SettingsAppearanceSection>

    <!-- Theme preset -->
    <SettingsAppearanceSection :title="$t('settings.appearance.theme')" icon="i-lucide-sparkles">
      <div class="flex items-center gap-1.5 px-1">
        <USelect v-model="presetModel" :items="presetItems" size="xs" class="flex-1" />
        <UButton
          v-if="activeUserTheme"
          icon="i-lucide-trash-2"
          size="xs"
          color="neutral"
          variant="subtle"
          square
          :aria-label="$t('settings.appearance.deleteSavedTheme', { name: activeUserTheme.name })"
          @click="deleteUserTheme(activeUserTheme.id)"
        />
        <SettingsAppearanceThemeImportExport />
      </div>
    </SettingsAppearanceSection>

    <!-- Accent -->
    <SettingsAppearanceSection :title="$t('settings.appearance.accent')" icon="i-lucide-droplet" :customized="customized('accent')" @reset="resetSection('accent')">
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
          <UTooltip :text="$t('settings.appearance.customColor')">
            <button
              type="button"
              class="relative grid size-5 place-items-center overflow-hidden rounded-full ring-offset-2 ring-offset-default transition focus:outline-none focus-visible:ring-1 focus-visible:ring-primary"
              :class="isCustomAccent ? 'ring-1 ring-primary' : 'border border-dashed border-default text-dimmed hover:scale-110 hover:text-default'"
              :aria-label="$t('settings.appearance.customAccentColor')"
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
    </SettingsAppearanceSection>

    <!-- Neutral (page background, surfaces, borders and text tone) -->
    <SettingsAppearanceSection :title="$t('settings.appearance.neutral')" icon="i-lucide-blend" :customized="customized('neutral')" @reset="resetSection('neutral')">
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
          <UTooltip :text="$t('settings.appearance.customNeutral')">
            <button
              type="button"
              class="relative grid size-5 place-items-center overflow-hidden rounded-full ring-offset-2 ring-offset-default transition focus:outline-none focus-visible:ring-1 focus-visible:ring-primary"
              :class="isCustomNeutral ? 'ring-1 ring-primary' : 'border border-dashed border-default text-dimmed hover:scale-110 hover:text-default'"
              :aria-label="$t('settings.appearance.customNeutral')"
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
        <i18n-t keypath="settings.appearance.neutralHint" tag="span">
          <template #target>
            <span class="text-muted">{{ $t('settings.appearance.neutralHintTarget') }}</span>
          </template>
        </i18n-t>
      </p>
    </SettingsAppearanceSection>

    <!-- Surfaces -->
    <SettingsAppearanceSection :title="$t('settings.appearance.surfaces.title')" icon="i-lucide-layers" :customized="customized('surfaces')" @reset="resetSection('surfaces')">
      <div
        v-for="f in surfaceFields"
        :key="f.key"
        class="flex items-center justify-between gap-2 px-1 py-1 text-xs text-muted"
      >
        <span>{{ f.label }}</span>
        <SettingsAppearanceColorPopover
          :model-value="activeTheme.surfaces[f.key]"
          :fallback="surfaceFallback(f)"
          clearable
          @update:model-value="setColor(activeTheme.surfaces, f.key, $event)"
        />
      </div>
    </SettingsAppearanceSection>

    <!-- Text (Heading / Body / Muted → Nuxt UI's text scale) -->
    <SettingsAppearanceSection :title="$t('settings.appearance.text.title')" icon="i-lucide-type" :customized="customized('text')" @reset="resetSection('text')">
      <div
        v-for="f in textFields"
        :key="f.key"
        class="flex items-center justify-between gap-2 px-1 py-1 text-xs text-muted"
      >
        <span>{{ f.label }}</span>
        <SettingsAppearanceColorPopover
          :model-value="activeTheme.text[f.key]"
          :fallback="surfaceFallback(f)"
          clearable
          @update:model-value="setColor(activeTheme.text, f.key, $event)"
        />
      </div>
    </SettingsAppearanceSection>

    <!-- Radius (app chrome + widgets, independent) -->
    <SettingsAppearanceSection :title="$t('settings.appearance.radius')" icon="i-lucide-square-round-corner" :customized="customized('radius')" @reset="resetSection('radius')">
      <div class="flex flex-col gap-2 px-1">
        <div class="flex items-center justify-between gap-2">
          <span class="text-xs text-muted">{{ $t('settings.appearance.app') }}</span>
          <div class="flex items-center gap-2">
            <UiSegmentedControl
              :model-value="prefs.radius"
              :items="radiusItems"
              @update:model-value="prefs.radius = $event as keyof typeof RADII; touched()"
            />
            <div class="size-6 shrink-0 border border-accented bg-elevated" :style="{ borderRadius: RADII[prefs.radius] }" />
          </div>
        </div>
        <div class="flex items-center justify-between gap-2">
          <span class="text-xs text-muted">{{ $t('settings.appearance.widgetsLabel') }}</span>
          <div class="flex items-center gap-2">
            <UiSegmentedControl
              :model-value="prefs.widgetRadius"
              :items="widgetRadiusItems"
              @update:model-value="prefs.widgetRadius = $event as keyof typeof WIDGET_RADII; touched()"
            />
            <div class="size-6 shrink-0 border border-accented bg-elevated" :style="{ borderRadius: WIDGET_RADII[prefs.widgetRadius] }" />
          </div>
        </div>
      </div>
    </SettingsAppearanceSection>

    <!-- Density -->
    <SettingsAppearanceSection :title="$t('settings.appearance.densityTitle')" icon="i-lucide-rows-3" :customized="customized('density')" @reset="resetSection('density')">
      <UiSegmentedControl
        :model-value="prefs.density"
        :items="densityItems"
        @update:model-value="prefs.density = $event as keyof typeof DENSITIES; touched()"
      />
    </SettingsAppearanceSection>

    <!-- Logo (header brand: full wordmark / square icon / hidden) -->
    <SettingsAppearanceSection :title="$t('settings.appearance.logoTitle')" icon="i-lucide-badge" :customized="customized('logo')" @reset="resetSection('logo')">
      <UiSegmentedControl
        :model-value="prefs.logo"
        :items="logoItems"
        @update:model-value="prefs.logo = $event as keyof typeof LOGOS; touched()"
      />
    </SettingsAppearanceSection>

    <!-- Boot splash loader (circular ring vs horizontal bar) -->
    <SettingsAppearanceSection :title="$t('settings.appearance.splashLoaderTitle')" icon="i-lucide-loader-circle" :customized="customized('splashLoader')" @reset="resetSection('splashLoader')">
      <UiSegmentedControl
        :model-value="prefs.splashLoader"
        :items="splashLoaderItems"
        @update:model-value="prefs.splashLoader = $event as keyof typeof SPLASH_LOADERS; touched()"
      />
      <div
        v-for="f in splashLoaderColorFields"
        :key="f.key"
        class="mt-2 flex items-center justify-between px-1 py-1 text-xs text-muted"
      >
        <span>{{ f.label }}</span>
        <SettingsAppearanceColorPopover
          :model-value="prefs.splashLoaderColors[activeKey][f.key]"
          :fallback="surfaceFallback(f)"
          clearable
          @update:model-value="setSplashLoaderColor(f.key, $event)"
        />
      </div>
      <p class="px-1 pt-1.5 text-xs text-dimmed">{{ $t('settings.appearance.splashLoaderHint') }}</p>
    </SettingsAppearanceSection>

    <!-- Fonts (Sans = UI text everywhere, Mono = code / numbers / kbd). The
         preview lines use font-sans / font-mono so they reflect the live pick. -->
    <SettingsAppearanceSection :title="$t('settings.appearance.fonts.title')" icon="i-lucide-a-large-small" :customized="customized('fonts')" @reset="resetSection('fonts')">
      <div class="flex flex-col gap-2.5 px-1">
        <div class="flex flex-col gap-1">
          <div class="flex items-center justify-between gap-2">
            <span class="text-xs text-muted">{{ $t('settings.appearance.fonts.sans') }}</span>
            <USelect v-model="prefs.fonts.sans" :items="sansItems" size="xs" class="w-40" @update:model-value="touched()">
              <template #item-label="{ item }">
                <span :style="{ fontFamily: item.font }">{{ item.label }}</span>
              </template>
            </USelect>
          </div>
        </div>
        <div class="flex flex-col gap-1">
          <div class="flex items-center justify-between gap-2">
            <span class="text-xs text-muted">{{ $t('settings.appearance.fonts.mono') }}</span>
            <USelect v-model="prefs.fonts.mono" :items="monoItems" size="xs" class="w-40" @update:model-value="touched()">
              <template #item-label="{ item }">
                <span :style="{ fontFamily: item.font }">{{ item.label }}</span>
              </template>
            </USelect>
          </div>
        </div>
      </div>
    </SettingsAppearanceSection>

    <!-- Widgets -->
    <SettingsAppearanceSection :title="$t('settings.appearance.internalWidgets')" icon="i-lucide-layout-grid" :customized="customized('widgets')" @reset="resetSection('widgets')">
      <div
        v-for="f in widgetFields"
        :key="f.key"
        class="flex items-center justify-between gap-2 px-1 py-1 text-xs text-muted"
      >
        <span>{{ f.label }}</span>
        <SettingsAppearanceColorPopover
          :model-value="activeTheme.widgets[f.key]"
          :fallback="widgetFallback(f.key)"
          clearable
          @update:model-value="setColor(activeTheme.widgets, f.key, $event)"
        />
      </div>
    </SettingsAppearanceSection>

    <!-- Minimum widget width (small-screen reflow) -->
    <SettingsAppearanceSection :title="$t('settings.appearance.minWidthTitle')" icon="i-lucide-move-horizontal" :customized="customized('minWidgetWidth')" @reset="resetSection('minWidgetWidth')">
      <UiSegmentedControl
        :model-value="prefs.minWidgetWidth"
        :items="minWidgetWidthItems"
        @update:model-value="prefs.minWidgetWidth = $event as keyof typeof MIN_WIDGET_WIDTHS; touched()"
      />
      <p class="px-1 pt-1.5 text-xs text-dimmed">{{ $t('settings.appearance.minWidthHint') }}</p>
    </SettingsAppearanceSection>

    <!-- Canvas (widget interaction behavior) -->
    <SettingsAppearanceSection :title="$t('settings.appearance.canvas.title')" icon="i-lucide-layout-dashboard">
      <div class="flex flex-col gap-2 px-1">
        <div class="flex items-start justify-between gap-2">
          <div class="min-w-0">
            <span class="text-xs text-muted">{{ $t('settings.appearance.canvas.resizeNeighbors') }}</span>
            <p class="text-xs text-dimmed">{{ $t('settings.appearance.canvas.resizeNeighborsHint') }}</p>
          </div>
          <USwitch v-model="resizeNeighbors" size="sm" class="mt-0.5 shrink-0" />
        </div>
      </div>
    </SettingsAppearanceSection>

    <!-- Panels (behavior: one-at-a-time / overlay / resizable) -->
    <SettingsAppearanceSection :title="$t('settings.appearance.panels.title')" icon="i-lucide-panel-left">
      <div class="flex flex-col gap-2 px-1">
        <div class="flex items-start justify-between gap-2">
          <div class="min-w-0">
            <span class="text-xs text-muted">{{ $t('settings.appearance.panels.switcher') }}</span>
            <p class="text-xs text-dimmed">{{ $t('settings.appearance.panels.switcherHint') }}</p>
          </div>
          <!-- Forced on + locked on small screens; the tooltip explains why. -->
          <UTooltip
            :text="$t('settings.appearance.panels.switcherLocked')"
            :disabled="!switcherLocked"
            :content="{ side: 'left' }"
          >
            <span class="mt-0.5 inline-flex shrink-0">
              <USwitch
                :model-value="switcherActive"
                :disabled="switcherLocked"
                size="sm"
                @update:model-value="panelSwitcher = $event"
              />
            </span>
          </UTooltip>
        </div>
        <div class="flex items-start justify-between gap-2">
          <div class="min-w-0">
            <span class="text-xs text-muted">{{ $t('settings.appearance.panels.overlay') }}</span>
            <p class="text-xs text-dimmed">{{ $t('settings.appearance.panels.overlayHint') }}</p>
          </div>
          <UTooltip
            :text="$t('settings.appearance.panels.overlayLocked')"
            :disabled="!overlayLocked"
            :content="{ side: 'left' }"
          >
            <span class="mt-0.5 inline-flex shrink-0">
              <USwitch
                :model-value="overlayActive"
                :disabled="overlayLocked"
                size="sm"
                @update:model-value="panelOverlay = $event"
              />
            </span>
          </UTooltip>
        </div>
        <div class="flex items-start justify-between gap-2">
          <div class="min-w-0">
            <span class="text-xs text-muted">{{ $t('settings.appearance.panels.resizable') }}</span>
            <p class="text-xs text-dimmed">{{ $t('settings.appearance.panels.resizableHint') }}</p>
          </div>
          <USwitch v-model="panelResizable" size="sm" class="mt-0.5 shrink-0" />
        </div>
      </div>
    </SettingsAppearanceSection>

  </div>
</template>

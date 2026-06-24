<script setup lang="ts">
// The Appearance tab body. Edits the *currently active* theme (light or dark) so
// changes preview live; flip the Mode control to edit the other theme. All state
// + the apply layer live in useAppearance; this file is pure presentation.
import {
  useAppearance, defaultAppearance, PALETTES, NEUTRALS, RADII, WIDGET_RADII, DENSITIES,
  PALETTE_HEX, NEUTRAL_HEX, SANS_FONTS, MONO_FONTS,
  type Surfaces, type WidgetColors, type ResettableSection
} from '~/composables/useAppearance'
import { PRESETS, applyPreset, exportAppearance, importAppearance } from '~/utils/appearancePresets'
import { widgetTheme } from '~/utils/widgetContract'
import { isHex } from '~/utils/colorRamp'

const { prefs, activeKey, activeTheme, setMode, resetSection, resetAll, isDefault, touched } = useAppearance()

const modeItems = [
  { value: 'light', label: 'Light', icon: 'i-lucide-sun' },
  { value: 'dark', label: 'Dark', icon: 'i-lucide-moon' },
  { value: 'system', label: 'System', icon: 'i-lucide-monitor' }
]
const radiusItems = (Object.keys(RADII) as (keyof typeof RADII)[]).map(value => ({ value, label: value }))
const widgetRadiusItems = (Object.keys(WIDGET_RADII) as (keyof typeof WIDGET_RADII)[]).map(value => ({ value, label: value }))
const densityItems = (Object.keys(DENSITIES) as (keyof typeof DENSITIES)[]).map(value => ({
  value, label: value.charAt(0).toUpperCase() + value.slice(1)
}))
const sansItems = Object.entries(SANS_FONTS).map(([value, v]) => ({ value, label: v.label }))
const monoItems = Object.entries(MONO_FONTS).map(([value, v]) => ({ value, label: v.label }))
// Reka UI's Select reserves the empty string for "no selection", so the
// unsaved/edited state needs a real sentinel value.
const CUSTOM = '__custom__'
const presetItems = [
  { value: CUSTOM, label: 'Custom' },
  ...PRESETS.map(p => ({ value: p.id, label: p.label }))
]

// "Auto" seeds the picker from the value actually on screen for the theme being
// edited, so starting an override doesn't jump to an unrelated color. Surfaces
// carry per-mode Nuxt UI defaults; widget colors reuse widgetTheme()'s built-in
// light/dark defaults so the seed never drifts from what widgets actually get.
const surfaceFields: { key: keyof Surfaces, label: string, light: string, dark: string }[] = [
  { key: 'bg', label: 'Background', light: '#ffffff', dark: '#0a0a0a' },
  { key: 'elevated', label: 'Elevated', light: '#fafafa', dark: '#171717' },
  { key: 'border', label: 'Border', light: '#e5e5e5', dark: '#262626' },
  { key: 'text', label: 'Text', light: '#171717', dark: '#e5e5e5' }
]
const widgetFields: { key: keyof WidgetColors, label: string }[] = [
  { key: 'up', label: 'Up / bullish' },
  { key: 'down', label: 'Down / bearish' },
  { key: 'grid', label: 'Grid' },
  { key: 'accent', label: 'Accent' }
]
const widgetDefaults = { light: widgetTheme(false).colors, dark: widgetTheme(true).colors }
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
  get: () => (activeTheme.value.accent.type === 'custom' ? activeTheme.value.accent.hex : '#6366f1'),
  set: (hex: string) => { activeTheme.value.accent = { type: 'custom', hex }; touched() }
})
const isCustomAccent = computed(() => activeTheme.value.accent.type === 'custom')

function pickNeutral(name: typeof NEUTRALS[number]) {
  activeTheme.value.neutral = name
  touched()
}

// --- nullable color rows (surfaces + widgets) ---
function setColor<T extends Surfaces | WidgetColors>(obj: T, key: keyof T, val: string | null) {
  (obj as unknown as Record<string, string | null>)[key as string] = val
  touched()
}

// --- presets / import-export ---
const presetModel = computed({
  get: () => prefs.value.activePreset ?? CUSTOM,
  set: (id: string) => { if (id && id !== CUSTOM) prefs.value = applyPreset(prefs.value, id) }
})

const ioOpen = ref(false)
const ioText = ref('')
const ioError = ref('')
const ioNote = ref('')
function openExport() {
  ioText.value = exportAppearance(prefs.value)
  ioError.value = ''
  ioNote.value = ''
  ioOpen.value = true
}
function doImport() {
  let parsed: unknown
  try { parsed = JSON.parse(ioText.value) }
  catch { ioError.value = 'Invalid JSON'; ioNote.value = ''; return }
  const next = importAppearance(ioText.value)
  if (!next) { ioError.value = 'Invalid JSON'; ioNote.value = ''; return }
  ioError.value = ''
  prefs.value = next
  // The importer silently repairs invalid fields — report how many so a bad or
  // outdated file doesn't quietly lose settings. Stay open to show the note.
  const bad = countInvalid(parsed)
  if (bad > 0) ioNote.value = `Imported — ${bad} invalid setting${bad === 1 ? ' was' : 's were'} reset to default.`
  else ioOpen.value = false
}

function isValidAccent(a: any): boolean {
  return !!a && typeof a === 'object'
    && ((a.type === 'palette' && (PALETTES as readonly string[]).includes(a.name))
      || (a.type === 'custom' && isHex(a.hex)))
}
// Count fields present in the file but not a legal value (what the importer had
// to drop), so the note above is honest about what changed.
function countInvalid(parsed: any): number {
  if (!parsed || typeof parsed !== 'object') return 0
  let n = 0
  const bad = (v: any, members: object) => v !== undefined && !(typeof v === 'string' && v in members)
  if (parsed.mode !== undefined && !['light', 'dark', 'system'].includes(parsed.mode)) n++
  if (bad(parsed.radius, RADII)) n++
  if (bad(parsed.widgetRadius, WIDGET_RADII)) n++
  if (bad(parsed.density, DENSITIES)) n++
  if (bad(parsed.fonts?.sans, SANS_FONTS)) n++
  if (bad(parsed.fonts?.mono, MONO_FONTS)) n++
  for (const k of ['light', 'dark'] as const) {
    const t = parsed.themes?.[k]
    if (!t || typeof t !== 'object') continue
    if (t.accent !== undefined && !isValidAccent(t.accent)) n++
    if (t.neutral !== undefined && !(NEUTRALS as readonly string[]).includes(t.neutral)) n++
  }
  return n
}

// --- per-section "customized" flags drive the reset icons ---
function customized(section: ResettableSection): boolean {
  const d = defaultAppearance()
  const p = prefs.value
  const k = activeKey.value
  switch (section) {
    case 'radius': return p.radius !== d.radius || p.widgetRadius !== d.widgetRadius
    case 'density': return p.density !== d.density
    case 'fonts': return JSON.stringify(p.fonts) !== JSON.stringify(d.fonts)
    case 'accent':
      return JSON.stringify(p.themes[k].accent) !== JSON.stringify(d.themes[k].accent)
    case 'neutral': return p.themes[k].neutral !== d.themes[k].neutral
    case 'surfaces': return JSON.stringify(p.themes[k].surfaces) !== JSON.stringify(d.themes[k].surfaces)
    case 'widgets': return JSON.stringify(p.themes[k].widgets) !== JSON.stringify(d.themes[k].widgets)
    default: return false
  }
}
</script>

<template>
  <div class="p-2">
    <!-- Reset all (fixed top-right of the panel, matching the Shortcuts tab) -->
    <div v-if="!isDefault" class="mb-1 fixed right-1 px-1">
      <UButton
        label="Reset all"
        icon="i-lucide-rotate-ccw"
        size="xs"
        color="neutral"
        variant="ghost"
        :ui="{ leadingIcon: 'size-3' }"
        @click="resetAll()"
      />
    </div>

    <!-- Mode -->
    <AppearanceSection title="Mode">
      <SegmentedControl
        :model-value="prefs.mode"
        :items="modeItems"
        @update:model-value="setMode($event as 'light' | 'dark' | 'system')"
      />
      <p class="px-1 pt-1.5 text-xs text-dimmed">
        Editing the <span class="font-medium text-muted">{{ activeKey }}</span> theme.
      </p>
    </AppearanceSection>

    <!-- Theme preset -->
    <AppearanceSection title="Theme">
      <div class="flex items-center gap-1.5 px-1">
        <USelect v-model="presetModel" :items="presetItems" size="xs" class="flex-1" />
        <UButton
          icon="i-lucide-arrow-down-up"
          size="xs"
          color="neutral"
          variant="subtle"
          square
          aria-label="Import / export theme"
          @click="openExport()"
        />
      </div>
    </AppearanceSection>

    <!-- Accent -->
    <AppearanceSection title="Accent" :customized="customized('accent')" @reset="resetSection('accent')">
      <div class="grid grid-cols-9 gap-1 px-1">
        <button
          v-for="name in PALETTES"
          :key="name"
          type="button"
          class="size-5 rounded-full ring-offset-2 ring-offset-default transition focus:outline-none focus-visible:ring-2 focus-visible:ring-primary"
          :class="isPalette(name) ? 'ring-2 ring-primary' : 'hover:scale-110'"
          :style="{ backgroundColor: PALETTE_HEX[name] }"
          :title="name"
          :aria-label="name"
          :aria-pressed="isPalette(name)"
          @click="pickPalette(name)"
        />
        <UPopover>
          <button
            type="button"
            class="relative grid size-5 place-items-center overflow-hidden rounded-full ring-offset-2 ring-offset-default transition focus:outline-none focus-visible:ring-2 focus-visible:ring-primary"
            :class="isCustomAccent ? 'ring-2 ring-primary' : 'border border-dashed border-default text-dimmed hover:scale-110 hover:text-default'"
            title="Custom color"
            aria-label="Custom accent color"
            :aria-pressed="isCustomAccent"
            :style="isCustomAccent ? { backgroundColor: customHex } : undefined"
          >
            <UIcon v-if="!isCustomAccent" name="i-lucide-plus" class="size-3" />
          </button>
          <template #content>
            <div class="flex flex-col gap-2 p-2">
              <UColorPicker v-model="customHex" size="md" />
              <UInput v-model="customHex" size="xs" class="w-full font-mono" />
            </div>
          </template>
        </UPopover>
      </div>
    </AppearanceSection>

    <!-- Neutral (page background, surfaces, borders and text tone) -->
    <AppearanceSection title="Neutral" :customized="customized('neutral')" @reset="resetSection('neutral')">
      <div class="flex gap-1.5 px-1">
        <button
          v-for="name in NEUTRALS"
          :key="name"
          type="button"
          class="size-5 rounded-full ring-offset-2 ring-offset-default transition focus:outline-none focus-visible:ring-2 focus-visible:ring-primary"
          :class="activeTheme.neutral === name ? 'ring-2 ring-primary' : 'hover:scale-110'"
          :style="{ backgroundColor: NEUTRAL_HEX[name] }"
          :title="name"
          :aria-label="name"
          :aria-pressed="activeTheme.neutral === name"
          @click="pickNeutral(name)"
        />
      </div>
      <p class="px-1 pt-1.5 text-xs text-dimmed">
        Sets the page background, panels, borders and text tone. Override the
        background explicitly in <span class="text-muted">Surfaces → Background</span>.
      </p>
    </AppearanceSection>

    <!-- Surfaces -->
    <AppearanceSection title="Surfaces" :customized="customized('surfaces')" @reset="resetSection('surfaces')">
      <div
        v-for="f in surfaceFields"
        :key="f.key"
        class="flex items-center justify-between gap-2 px-1 py-1 text-sm text-highlighted"
      >
        <span>{{ f.label }}</span>
        <ColorPopover
          :model-value="activeTheme.surfaces[f.key]"
          :fallback="surfaceFallback(f)"
          clearable
          @update:model-value="setColor(activeTheme.surfaces, f.key, $event)"
        />
      </div>
    </AppearanceSection>

    <!-- Radius (app chrome + widgets, independent) -->
    <AppearanceSection title="Radius" :customized="customized('radius')" @reset="resetSection('radius')">
      <div class="flex flex-col gap-2 px-1">
        <div class="flex items-center justify-between gap-2">
          <span class="text-sm text-highlighted">App</span>
          <div class="flex items-center gap-2">
            <SegmentedControl
              :model-value="prefs.radius"
              :items="radiusItems"
              @update:model-value="prefs.radius = $event as keyof typeof RADII; touched()"
            />
            <div class="size-6 shrink-0 border border-accented bg-elevated" :style="{ borderRadius: RADII[prefs.radius] }" />
          </div>
        </div>
        <div class="flex items-center justify-between gap-2">
          <span class="text-sm text-highlighted">Widgets</span>
          <div class="flex items-center gap-2">
            <SegmentedControl
              :model-value="prefs.widgetRadius"
              :items="widgetRadiusItems"
              @update:model-value="prefs.widgetRadius = $event as keyof typeof WIDGET_RADII; touched()"
            />
            <div class="size-6 shrink-0 border border-accented bg-elevated" :style="{ borderRadius: WIDGET_RADII[prefs.widgetRadius] }" />
          </div>
        </div>
      </div>
    </AppearanceSection>

    <!-- Density -->
    <AppearanceSection title="Density" :customized="customized('density')" @reset="resetSection('density')">
      <SegmentedControl
        :model-value="prefs.density"
        :items="densityItems"
        @update:model-value="prefs.density = $event as keyof typeof DENSITIES; touched()"
      />
    </AppearanceSection>

    <!-- Fonts -->
    <AppearanceSection title="Fonts" :customized="customized('fonts')" @reset="resetSection('fonts')">
      <div class="flex flex-col gap-1.5 px-1">
        <div class="flex items-center justify-between gap-2">
          <span class="text-sm text-highlighted">Sans</span>
          <USelect v-model="prefs.fonts.sans" :items="sansItems" size="xs" class="w-40" @update:model-value="touched()" />
        </div>
        <div class="flex items-center justify-between gap-2">
          <span class="text-sm text-highlighted">Mono</span>
          <USelect v-model="prefs.fonts.mono" :items="monoItems" size="xs" class="w-40" @update:model-value="touched()" />
        </div>
      </div>
    </AppearanceSection>

    <!-- Widgets -->
    <AppearanceSection title="Internal Widgets" :customized="customized('widgets')" @reset="resetSection('widgets')">
      <div
        v-for="f in widgetFields"
        :key="f.key"
        class="flex items-center justify-between gap-2 px-1 py-1 text-sm text-highlighted"
      >
        <span>{{ f.label }}</span>
        <ColorPopover
          :model-value="activeTheme.widgets[f.key]"
          :fallback="widgetFallback(f.key)"
          clearable
          @update:model-value="setColor(activeTheme.widgets, f.key, $event)"
        />
      </div>
    </AppearanceSection>

    <!-- Import / export -->
    <UModal v-model:open="ioOpen" title="Import / export theme">
      <template #body>
        <UTextarea
          v-model="ioText"
          :rows="12"
          class="w-full font-mono text-xs"
          autoresize
        />
        <p v-if="ioError" class="pt-1 text-xs text-error">{{ ioError }}</p>
        <p v-else-if="ioNote" class="pt-1 text-xs text-warning">{{ ioNote }}</p>
      </template>
      <template #footer>
        <div class="flex w-full justify-end gap-2">
          <UButton label="Close" color="neutral" variant="ghost" @click="ioOpen = false" />
          <UButton label="Import" color="primary" @click="doImport()" />
        </div>
      </template>
    </UModal>
  </div>
</template>

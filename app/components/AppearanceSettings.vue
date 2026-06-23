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

const surfaceFields: { key: keyof Surfaces, label: string, fallback: string }[] = [
  { key: 'bg', label: 'Background', fallback: '#0a0a0a' },
  { key: 'elevated', label: 'Elevated', fallback: '#171717' },
  { key: 'border', label: 'Border', fallback: '#262626' },
  { key: 'text', label: 'Text', fallback: '#e5e5e5' }
]
const widgetFields: { key: keyof WidgetColors, label: string, fallback: string }[] = [
  { key: 'up', label: 'Up / bullish', fallback: '#22c55e' },
  { key: 'down', label: 'Down / bearish', fallback: '#ef4444' },
  { key: 'grid', label: 'Grid', fallback: '#262626' },
  { key: 'accent', label: 'Accent', fallback: '#3b82f6' }
]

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
function openExport() {
  ioText.value = exportAppearance(prefs.value)
  ioError.value = ''
  ioOpen.value = true
}
function doImport() {
  const next = importAppearance(ioText.value)
  if (!next) { ioError.value = 'Invalid JSON'; return }
  prefs.value = next
  ioOpen.value = false
}

// --- per-section "customized" flags drive the reset icons ---
function customized(section: ResettableSection): boolean {
  const d = defaultAppearance()
  const p = prefs.value
  const k = activeKey.value
  switch (section) {
    case 'mode': return p.mode !== d.mode
    case 'radius': return p.radius !== d.radius || p.widgetRadius !== d.widgetRadius
    case 'density': return p.density !== d.density
    case 'fonts': return JSON.stringify(p.fonts) !== JSON.stringify(d.fonts)
    case 'colors':
      return JSON.stringify(p.themes[k].accent) !== JSON.stringify(d.themes[k].accent)
        || p.themes[k].neutral !== d.themes[k].neutral
    case 'surfaces': return JSON.stringify(p.themes[k].surfaces) !== JSON.stringify(d.themes[k].surfaces)
    case 'widgets': return JSON.stringify(p.themes[k].widgets) !== JSON.stringify(d.themes[k].widgets)
    default: return false
  }
}
</script>

<template>
  <div class="p-2">
    <!-- Reset all -->
    <div v-if="!isDefault" class="mb-1 flex justify-end px-1">
      <UButton
        label="Reset all"
        icon="i-lucide-rotate-ccw"
        size="xs"
        color="neutral"
        variant="ghost"
        @click="resetAll()"
      />
    </div>

    <!-- Mode -->
    <AppearanceSection title="Mode" :customized="customized('mode')" @reset="resetSection('mode')">
      <SegmentedControl
        :model-value="prefs.mode"
        :items="modeItems"
        @update:model-value="setMode($event as any)"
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
    <AppearanceSection title="Accent" :customized="customized('colors')" @reset="resetSection('colors')">
      <div class="grid grid-cols-9 gap-1 px-1">
        <button
          v-for="name in PALETTES"
          :key="name"
          class="size-5 rounded-full ring-offset-2 ring-offset-default transition"
          :class="isPalette(name) ? 'ring-2 ring-primary' : 'hover:scale-110'"
          :style="{ backgroundColor: PALETTE_HEX[name] }"
          :title="name"
          @click="pickPalette(name)"
        />
        <label
          class="relative size-5 cursor-pointer overflow-hidden rounded-full ring-offset-2 ring-offset-default transition"
          :class="isCustomAccent ? 'ring-2 ring-primary' : 'hover:scale-110'"
          title="Custom color"
          :style="isCustomAccent ? { backgroundColor: customHex } : undefined"
        >
          <UIcon
            v-if="!isCustomAccent"
            name="i-lucide-pipette"
            class="absolute inset-0 m-auto size-3 text-dimmed"
          />
          <input
            type="color"
            :value="customHex"
            class="absolute inset-0 cursor-pointer opacity-0"
            @input="customHex = ($event.target as HTMLInputElement).value"
          >
        </label>
      </div>
    </AppearanceSection>

    <!-- Neutral -->
    <AppearanceSection title="Neutral" :customized="false">
      <div class="flex gap-1.5 px-1">
        <button
          v-for="name in NEUTRALS"
          :key="name"
          class="size-5 rounded-full ring-offset-2 ring-offset-default transition"
          :class="activeTheme.neutral === name ? 'ring-2 ring-primary' : 'hover:scale-110'"
          :style="{ backgroundColor: NEUTRAL_HEX[name] }"
          :title="name"
          @click="pickNeutral(name)"
        />
      </div>
    </AppearanceSection>

    <!-- Surfaces -->
    <AppearanceSection title="Surfaces" :customized="customized('surfaces')" @reset="resetSection('surfaces')">
      <div
        v-for="f in surfaceFields"
        :key="f.key"
        class="flex items-center justify-between gap-2 px-1 py-1 text-sm text-highlighted"
      >
        <span>{{ f.label }}</span>
        <div class="flex items-center gap-1.5">
          <button
            v-if="activeTheme.surfaces[f.key] === null"
            class="rounded px-1.5 py-0.5 text-xs text-dimmed hover:bg-elevated"
            @click="setColor(activeTheme.surfaces, f.key, f.fallback)"
          >
            Auto
          </button>
          <template v-else>
            <input
              type="color"
              :value="activeTheme.surfaces[f.key] as string"
              class="size-5 cursor-pointer rounded border border-default bg-transparent p-0"
              @input="setColor(activeTheme.surfaces, f.key, ($event.target as HTMLInputElement).value)"
            >
            <UButton
              icon="i-lucide-x"
              :size="('4xs' as any)"
              color="neutral"
              variant="ghost"
              square
              aria-label="Reset to auto"
              @click="setColor(activeTheme.surfaces, f.key, null)"
            />
          </template>
        </div>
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
              @update:model-value="prefs.radius = $event as any; touched()"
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
              @update:model-value="prefs.widgetRadius = $event as any; touched()"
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
        @update:model-value="prefs.density = $event as any; touched()"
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
    <AppearanceSection title="Widgets" :customized="customized('widgets')" @reset="resetSection('widgets')">
      <div
        v-for="f in widgetFields"
        :key="f.key"
        class="flex items-center justify-between gap-2 px-1 py-1 text-sm text-highlighted"
      >
        <span>{{ f.label }}</span>
        <div class="flex items-center gap-1.5">
          <button
            v-if="activeTheme.widgets[f.key] === null"
            class="rounded px-1.5 py-0.5 text-xs text-dimmed hover:bg-elevated"
            @click="setColor(activeTheme.widgets, f.key, f.fallback)"
          >
            Auto
          </button>
          <template v-else>
            <input
              type="color"
              :value="activeTheme.widgets[f.key] as string"
              class="size-5 cursor-pointer rounded border border-default bg-transparent p-0"
              @input="setColor(activeTheme.widgets, f.key, ($event.target as HTMLInputElement).value)"
            >
            <UButton
              icon="i-lucide-x"
              :size="('4xs' as any)"
              color="neutral"
              variant="ghost"
              square
              aria-label="Reset to auto"
              @click="setColor(activeTheme.widgets, f.key, null)"
            />
          </template>
        </div>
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

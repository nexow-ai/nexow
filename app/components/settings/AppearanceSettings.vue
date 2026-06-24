<script setup lang="ts">
// The Appearance tab body. Edits the *currently active* theme (light or dark) so
// changes preview live; flip the Mode control to edit the other theme. All state
// + the apply layer live in useAppearance; this file is pure presentation.
import {
  useAppearance, defaultAppearance, PALETTES, NEUTRALS, RADII, WIDGET_RADII, DENSITIES, LOGOS,
  PALETTE_HEX, NEUTRAL_HEX, SANS_FONTS, MONO_FONTS,
  type Surfaces, type TextColors, type WidgetColors, type ResettableSection
} from '~/composables/useAppearance'
import { PRESETS, applyPreset, exportAppearance, importAppearance } from '~/utils/appearancePresets'
import { widgetTheme } from '~/utils/widgetContract'
import { isHex } from '~/utils/colorRamp'

const { prefs, activeKey, activeTheme, setMode, resetSection, touched,
  userThemes, applyUserTheme, addUserTheme, deleteUserTheme } = useAppearance()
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
const logoItems = computed(() => (Object.keys(LOGOS) as (keyof typeof LOGOS)[]).map(value => ({ value, label: t(`settings.appearance.logo.${value}`) })))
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

const ioOpen = ref(false)
const ioText = ref('')
const ioName = ref('')
const ioError = ref('')
const ioNote = ref('')
const copied = ref(false)
const fileInput = ref<HTMLInputElement | null>(null)
function openExport() {
  ioText.value = exportAppearance(prefs.value)
  ioName.value = activeUserTheme.value?.name ?? ''
  ioError.value = ''
  ioNote.value = ''
  copied.value = false
  ioOpen.value = true
}
async function copyJson() {
  try {
    await navigator.clipboard.writeText(ioText.value)
    copied.value = true
    setTimeout(() => { copied.value = false }, 1500)
  }
  catch { ioError.value = t('settings.appearance.clipboardUnavailable') }
}
function downloadJson() {
  const safe = (ioName.value.trim() || 'nexow-theme').replace(/[^a-z0-9]+/gi, '-').toLowerCase()
  const url = URL.createObjectURL(new Blob([ioText.value], { type: 'application/json' }))
  const a = document.createElement('a')
  a.href = url
  a.download = `${safe}.json`
  a.click()
  URL.revokeObjectURL(url)
}
// Parse + sanitise the JSON in the box. Sets ioError on failure, and ioNote with
// the count of fields the importer had to repair (so nothing is dropped silently).
function parseText() {
  let parsed: unknown
  try { parsed = JSON.parse(ioText.value) }
  catch { ioError.value = t('settings.appearance.invalidJson'); ioNote.value = ''; return null }
  const next = importAppearance(ioText.value)
  if (!next) { ioError.value = t('settings.appearance.invalidJson'); ioNote.value = ''; return null }
  ioError.value = ''
  const bad = countInvalid(parsed)
  ioNote.value = bad > 0 ? t('settings.appearance.invalidSettingsReset', { count: bad }, bad) : ''
  return next
}
// Commit the JSON in the box: with a name, save it as a named theme (shown in the
// selector) and apply it; without one, just apply it as "Custom". Either way the
// current light/dark mode is kept — a theme is a look, not a mode preference.
function saveOrApply() {
  const next = parseText()
  if (!next) return
  const name = ioName.value.trim()
  if (name) applyUserTheme(addUserTheme(name, next).id)
  else { next.mode = prefs.value.mode; prefs.value = next }
  if (!ioNote.value) ioOpen.value = false
}
function pickFile() { fileInput.value?.click() }
// Import a .json from the filesystem: load it into the editor and apply it. Give
// it a name and hit Save to keep it in the selector.
async function importFile(e: Event) {
  const input = e.target as HTMLInputElement
  const file = input.files?.[0]
  input.value = '' // let the same file be re-picked later
  if (!file) return
  let text: string
  try { text = await file.text() }
  catch { ioError.value = t('settings.appearance.couldNotReadFile'); return }
  ioText.value = text
  if (!ioName.value.trim()) ioName.value = file.name.replace(/\.json$/i, '')
  const next = parseText()
  if (!next) return
  next.mode = prefs.value.mode
  prefs.value = next // applied live; stays open so it can be named + saved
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
  if (bad(parsed.logo, LOGOS)) n++
  if (bad(parsed.fonts?.sans, SANS_FONTS)) n++
  if (bad(parsed.fonts?.mono, MONO_FONTS)) n++
  for (const k of ['light', 'dark'] as const) {
    const t = parsed.themes?.[k]
    if (!t || typeof t !== 'object') continue
    if (t.accent !== undefined && !isValidAccent(t.accent)) n++
    if (t.neutral !== undefined && !(NEUTRALS as readonly string[]).includes(t.neutral)) n++
    if (t.neutralCustom != null && !isHex(t.neutralCustom)) n++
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
    case 'logo': return p.logo !== d.logo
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
  <div class="p-2">
    <!-- Mode -->
    <SettingsAppearanceSection :title="$t('settings.appearance.mode')">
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
    <SettingsAppearanceSection :title="$t('settings.appearance.theme')">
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
        <UButton
          icon="i-lucide-arrow-down-up"
          size="xs"
          color="neutral"
          variant="subtle"
          square
          :aria-label="$t('settings.appearance.importExportTheme')"
          @click="openExport()"
        />
      </div>
    </SettingsAppearanceSection>

    <!-- Accent -->
    <SettingsAppearanceSection :title="$t('settings.appearance.accent')" :customized="customized('accent')" @reset="resetSection('accent')">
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
    <SettingsAppearanceSection :title="$t('settings.appearance.neutral')" :customized="customized('neutral')" @reset="resetSection('neutral')">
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
    <SettingsAppearanceSection :title="$t('settings.appearance.surfaces.title')" :customized="customized('surfaces')" @reset="resetSection('surfaces')">
      <div
        v-for="f in surfaceFields"
        :key="f.key"
        class="flex items-center justify-between gap-2 px-1 py-1 text-sm text-highlighted"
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
    <SettingsAppearanceSection :title="$t('settings.appearance.text.title')" :customized="customized('text')" @reset="resetSection('text')">
      <div
        v-for="f in textFields"
        :key="f.key"
        class="flex items-center justify-between gap-2 px-1 py-1 text-sm text-highlighted"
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
    <SettingsAppearanceSection :title="$t('settings.appearance.radius')" :customized="customized('radius')" @reset="resetSection('radius')">
      <div class="flex flex-col gap-2 px-1">
        <div class="flex items-center justify-between gap-2">
          <span class="text-sm text-highlighted">{{ $t('settings.appearance.app') }}</span>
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
          <span class="text-sm text-highlighted">{{ $t('settings.appearance.widgetsLabel') }}</span>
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
    <SettingsAppearanceSection :title="$t('settings.appearance.densityTitle')" :customized="customized('density')" @reset="resetSection('density')">
      <UiSegmentedControl
        :model-value="prefs.density"
        :items="densityItems"
        @update:model-value="prefs.density = $event as keyof typeof DENSITIES; touched()"
      />
    </SettingsAppearanceSection>

    <!-- Logo (header brand: full wordmark / square icon / hidden) -->
    <SettingsAppearanceSection :title="$t('settings.appearance.logoTitle')" :customized="customized('logo')" @reset="resetSection('logo')">
      <UiSegmentedControl
        :model-value="prefs.logo"
        :items="logoItems"
        @update:model-value="prefs.logo = $event as keyof typeof LOGOS; touched()"
      />
    </SettingsAppearanceSection>

    <!-- Fonts (Sans = UI text everywhere, Mono = code / numbers / kbd). The
         preview lines use font-sans / font-mono so they reflect the live pick. -->
    <SettingsAppearanceSection :title="$t('settings.appearance.fonts.title')" :customized="customized('fonts')" @reset="resetSection('fonts')">
      <div class="flex flex-col gap-2.5 px-1">
        <div class="flex flex-col gap-1">
          <div class="flex items-center justify-between gap-2">
            <span class="text-sm text-highlighted">{{ $t('settings.appearance.fonts.sans') }}</span>
            <USelect v-model="prefs.fonts.sans" :items="sansItems" size="xs" class="w-40" @update:model-value="touched()">
              <template #item-label="{ item }">
                <span :style="{ fontFamily: item.font }">{{ item.label }}</span>
              </template>
            </USelect>
          </div>
        </div>
        <div class="flex flex-col gap-1">
          <div class="flex items-center justify-between gap-2">
            <span class="text-sm text-highlighted">{{ $t('settings.appearance.fonts.mono') }}</span>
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
    <SettingsAppearanceSection :title="$t('settings.appearance.internalWidgets')" :customized="customized('widgets')" @reset="resetSection('widgets')">
      <div
        v-for="f in widgetFields"
        :key="f.key"
        class="flex items-center justify-between gap-2 px-1 py-1 text-sm text-highlighted"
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

    <!-- Import / export -->
    <UModal v-model:open="ioOpen" :title="$t('settings.appearance.importExportTheme')">
      <template #body>
        <div class="flex flex-col gap-2">
          <UInput
            v-model="ioName"
            size="sm"
            icon="i-lucide-tag"
            :placeholder="$t('settings.appearance.nameToSave')"
          />
          <div class="relative">
            <UTextarea
              v-model="ioText"
              :rows="12"
              class="w-full font-mono text-xs"
              autoresize
            />
            <!-- Export actions sit with the JSON they act on. -->
            <div class="absolute right-1.5 top-1.5 flex gap-1">
              <UButton
                :icon="copied ? 'i-lucide-check' : 'i-lucide-copy'"
                size="xs"
                color="neutral"
                variant="subtle"
                square
                :aria-label="copied ? $t('settings.appearance.copied') : $t('settings.appearance.copyJson')"
                @click="copyJson()"
              />
              <UButton
                icon="i-lucide-download"
                size="xs"
                color="neutral"
                variant="subtle"
                square
                :aria-label="$t('settings.appearance.downloadJson')"
                @click="downloadJson()"
              />
            </div>
          </div>
          <p v-if="ioError" class="text-xs text-error">{{ ioError }}</p>
          <p v-else-if="ioNote" class="text-xs text-warning">{{ $t('settings.appearance.appliedNote', { note: ioNote }) }}</p>
        </div>
      </template>
      <template #footer>
        <div class="flex w-full items-center justify-between gap-2">
          <UButton
            :label="$t('settings.appearance.importFile')"
            icon="i-lucide-upload"
            color="neutral"
            variant="subtle"
            size="sm"
            @click="pickFile()"
          />
          <input ref="fileInput" type="file" accept="application/json,.json" class="hidden" @change="importFile">
          <div class="flex gap-2">
            <UButton :label="$t('settings.appearance.close')" color="neutral" variant="ghost" size="sm" @click="ioOpen = false" />
            <UButton
              :label="ioName.trim() ? $t('settings.appearance.save') : $t('settings.appearance.apply')"
              :icon="ioName.trim() ? 'i-lucide-save' : 'i-lucide-check'"
              color="primary"
              size="sm"
              @click="saveOrApply()"
            />
          </div>
        </div>
      </template>
    </UModal>
  </div>
</template>

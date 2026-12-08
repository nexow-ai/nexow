<script setup lang="ts">
// Theme import/export: a trigger button that opens a modal to copy / download
// the current look as JSON, or paste / upload one to apply (and optionally save
// it as a named theme, cap permitting). A theme's JSON is one self-contained
// config — both light + dark ThemeDefs plus the structural settings.
import {
  useAppearance, canonicalLook, RADII, WIDGET_RADII, DENSITIES, LOGOS, NEUTRALS, PALETTES,
  HEADER_POSITIONS, HEADER_DIRECTIONS, RAIL_SIDES, HEADER_TABS,
  GRADIENT_ACCENTS, SANS_FONTS, MONO_FONTS, LETTER_SPACINGS, ELEVATIONS, GLASS_LEVELS,
  CANVAS_PATTERNS, CANVAS_PATTERN_SCALES, CANVAS_VIGNETTES, AURORA_MOTIONS,
  WIDGET_SURFACES, WIDGET_HOVERS, PANEL_GLASS, SPLASH_LOADERS, SKELETON_MOTIONS
} from '~/composables/settings/useAppearance'
import { MAX_THEMES } from '~/themes/contract'
import { exportAppearance, importAppearance } from '~/utils/appearance/appearancePresets'
import { isHex } from '~/utils/appearance/colorRamp'

const { prefs, userThemes, editingThemeId, applyUserTheme, addUserTheme } = useAppearance()
const { t } = useI18n({ useScope: 'global' })
const { saveFile } = useFilePicker()
const { launchedFile, claimLaunchedFile } = useLaunchedFile()

const activeUserTheme = computed(() => userThemes.value.find(ut => ut.id === prefs.value.activePreset) ?? null)

const ioOpen = ref(false)
const ioText = ref('')
const ioName = ref('')
const ioError = ref('')
const ioNote = ref('')
const copied = ref(false)
const fileInput = ref<HTMLInputElement | null>(null)

function openExport() {
  // Export the canonical look — `mode` and `activePreset` are per-device state,
  // not part of a theme.
  ioText.value = exportAppearance(canonicalLook(prefs.value))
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
  catch { ioError.value = t('themes.io.clipboardUnavailable') }
}
async function downloadJson() {
  const safe = (ioName.value.trim() || 'nexow-theme').replace(/[^a-z0-9]+/gi, '-').toLowerCase()
  // Save dialog on desktop Chromium, plain download elsewhere (useFilePicker).
  // Themes are shared far more often than backups, so landing them somewhere the
  // user chose — next to the others — matters more here than the file count.
  await saveFile(ioText.value, {
    suggestedName: `${safe}.json`,
    mimeType: 'application/json',
    extensions: ['.json'],
    pickerId: 'nexow-theme'
  })
}
// Parse + sanitise the JSON in the box. Sets ioError on failure, and ioNote with
// the count of fields the importer had to repair (so nothing is dropped silently).
function parseText() {
  let parsed: unknown
  try { parsed = JSON.parse(ioText.value) }
  catch { ioError.value = t('themes.io.invalidJson'); ioNote.value = ''; return null }
  const next = importAppearance(ioText.value)
  if (!next) { ioError.value = t('themes.io.invalidJson'); ioNote.value = ''; return null }
  ioError.value = ''
  const bad = countInvalid(parsed)
  ioNote.value = bad > 0 ? t('themes.io.invalidSettingsReset', { count: bad }, bad) : ''
  return next
}
// Commit the JSON in the box: with a name, save it as a named theme (shown in the
// library) and apply it; without one, just apply it as "Custom". Either way the
// current light/dark mode is kept — a theme is a look, not a mode preference.
function saveOrApply() {
  const next = parseText()
  if (!next) return
  const name = ioName.value.trim()
  if (name) {
    const added = addUserTheme(name, next)
    if (!added) { ioError.value = t('themes.capReachedHint', { max: MAX_THEMES }); return }
    applyUserTheme(added.id)
  }
  else { next.mode = prefs.value.mode; prefs.value = next; editingThemeId.value = null }
  if (!ioNote.value) ioOpen.value = false
}
function pickFile() { fileInput.value?.click() }

// A theme file opened from the OS ("Open with Nexow" → the launch plugin routed
// it here). Lands in the editor, applied live, exactly as if it had been picked
// from the file dialog — including the pre-filled name, so one click saves it.
watch(launchedFile, () => {
  const file = claimLaunchedFile('theme')
  if (!file) return
  ioOpen.value = true
  ioText.value = file.text
  if (!ioName.value.trim()) ioName.value = file.name.replace(/\.json$/i, '')
  const next = parseText()
  if (!next) return
  next.mode = prefs.value.mode
  prefs.value = next
  editingThemeId.value = null
}, { immediate: true })
// Import a .json from the filesystem: load it into the editor and apply it. Give
// it a name and hit Save to keep it in the library.
async function importFile(e: Event) {
  const input = e.target as HTMLInputElement
  const file = input.files?.[0]
  input.value = '' // let the same file be re-picked later
  if (!file) return
  let text: string
  try { text = await file.text() }
  catch { ioError.value = t('themes.io.couldNotReadFile'); return }
  ioText.value = text
  if (!ioName.value.trim()) ioName.value = file.name.replace(/\.json$/i, '')
  const next = parseText()
  if (!next) return
  next.mode = prefs.value.mode
  prefs.value = next // applied live; stays open so it can be named + saved
  editingThemeId.value = null
}

type Loose = Record<string, unknown>
const asObj = (v: unknown): Loose | null => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Loose) : null)
const oneOf = (v: unknown, list: readonly string[]) => typeof v === 'string' && list.includes(v)

function isValidAccent(raw: unknown): boolean {
  const a = asObj(raw)
  return !!a
    && ((a.type === 'palette' && oneOf(a.name, PALETTES))
      || (a.type === 'custom' && isHex(a.hex))
      || (a.type === 'gradient' && oneOf(a.name, GRADIENT_ACCENTS))
      || (a.type === 'customGradient' && isHex(a.from) && isHex(a.to)))
}
// Count fields present in the file but not a legal value (what the importer had
// to drop), so the note above is honest about what changed.
function countInvalid(raw: unknown): number {
  const parsed = asObj(raw)
  if (!parsed) return 0
  let n = 0
  const bad = (v: unknown, members: object) => v !== undefined && !(typeof v === 'string' && v in members)
  const fonts = asObj(parsed.fonts)
  const themes = asObj(parsed.themes)
  if (parsed.mode !== undefined && !oneOf(parsed.mode, ['light', 'dark', 'system'])) n++
  if (bad(parsed.radius, RADII)) n++
  if (bad(parsed.widgetRadius, WIDGET_RADII)) n++
  if (bad(parsed.density, DENSITIES)) n++
  if (bad(parsed.logo, LOGOS)) n++
  const headerPosition = asObj(parsed.headerPosition)
  const headerDirection = asObj(parsed.headerDirection)
  if (bad(headerPosition?.desktop, HEADER_POSITIONS)) n++
  if (bad(headerPosition?.mobile, HEADER_POSITIONS)) n++
  if (bad(headerDirection?.desktop, HEADER_DIRECTIONS)) n++
  if (bad(headerDirection?.mobile, HEADER_DIRECTIONS)) n++
  if (bad(parsed.railSide, RAIL_SIDES)) n++
  if (bad(parsed.headerTabs, HEADER_TABS)) n++
  if (bad(fonts?.sans, SANS_FONTS)) n++
  if (bad(fonts?.mono, MONO_FONTS)) n++
  if (bad(parsed.letterSpacing, LETTER_SPACINGS)) n++
  if (bad(parsed.elevation, ELEVATIONS)) n++
  if (bad(parsed.glass, GLASS_LEVELS)) n++
  if (bad(parsed.canvasPattern, CANVAS_PATTERNS)) n++
  if (bad(parsed.canvasPatternScale, CANVAS_PATTERN_SCALES)) n++
  if (bad(parsed.canvasVignette, CANVAS_VIGNETTES)) n++
  if (bad(parsed.auroraMotion, AURORA_MOTIONS)) n++
  if (bad(parsed.widgetSurface, WIDGET_SURFACES)) n++
  if (bad(parsed.widgetHover, WIDGET_HOVERS)) n++
  if (bad(parsed.panelGlass, PANEL_GLASS)) n++
  if (bad(parsed.splashLoader, SPLASH_LOADERS)) n++
  if (bad(parsed.skeletonMotion, SKELETON_MOTIONS)) n++
  for (const k of ['light', 'dark'] as const) {
    const t = asObj(themes?.[k])
    if (!t) continue
    if (t.accent !== undefined && !isValidAccent(t.accent)) n++
    if (t.neutral !== undefined && !oneOf(t.neutral, NEUTRALS)) n++
    if (t.neutralCustom != null && !isHex(t.neutralCustom)) n++
  }
  return n
}
</script>

<template>
  <UTooltip :text="t('themes.io.importExportTheme')">
    <UButton
      icon="i-lucide-arrow-down-up"
      size="3xs"
      color="neutral"
      variant="subtle"
      square
      :aria-label="t('themes.io.importExportTheme')"
      @click="openExport()"
    />
  </UTooltip>

  <UiModal v-model:open="ioOpen" :title="t('themes.io.importExportTheme')">
    <template #body>
      <div class="flex flex-col gap-2">
        <UInput
          v-model="ioName"
          size="sm"
          icon="i-lucide-tag"
          :placeholder="t('themes.io.nameToSave')"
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
              :aria-label="copied ? t('themes.io.copied') : t('themes.io.copyJson')"
              @click="copyJson()"
            />
            <UButton
              icon="i-lucide-download"
              size="xs"
              color="neutral"
              variant="subtle"
              square
              :aria-label="t('themes.io.downloadJson')"
              @click="downloadJson()"
            />
          </div>
        </div>
        <p v-if="ioError" class="text-xs text-error">{{ ioError }}</p>
        <p v-else-if="ioNote" class="text-xs text-warning">{{ t('themes.io.appliedNote', { note: ioNote }) }}</p>
      </div>
    </template>
    <template #footer>
      <div class="flex w-full items-center justify-between gap-2">
        <UButton
          :label="t('themes.io.importFile')"
          icon="i-lucide-upload"
          color="neutral"
          variant="subtle"
          size="sm"
          @click="pickFile()"
        />
        <input ref="fileInput" type="file" accept="application/json,.json" class="hidden" @change="importFile">
        <div class="flex gap-2">
          <UButton :label="t('themes.io.close')" color="neutral" variant="ghost" size="sm" @click="ioOpen = false" />
          <UButton
            :label="ioName.trim() ? t('themes.io.save') : t('themes.io.apply')"
            :icon="ioName.trim() ? 'i-lucide-save' : 'i-lucide-check'"
            color="primary"
            size="sm"
            @click="saveOrApply()"
          />
        </div>
      </div>
    </template>
  </UiModal>
</template>

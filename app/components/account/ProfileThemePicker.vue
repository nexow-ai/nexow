<script setup lang="ts">
// Profile theme picker: built-in presets plus the user's own themes. Emits a
// ProfileThemeSelection — presets carry their id (back-compat column) AND a
// resolved snapshot; user themes carry a canonical snapshot only, frozen at
// save time (later edits to the source theme don't retro-change the profile).
// Uses the same pluggable ThemeGrid as Settings → Themes (labeled tiles here).
import type { ThemeGridItem } from '~/components/themes/ThemeGrid.vue'
import {
  useAppearance, canonicalLook, sanitizePrefs, sameLook,
  type UserTheme
} from '~/composables/settings/useAppearance'
import { applyPreset, PRESETS } from '~/utils/appearance/appearancePresets'
import { resolveProfileThemePreset, type ProfileThemeSelection } from '~/utils/profile/theme'

const model = defineModel<ProfileThemeSelection>({ required: true })

const { userThemes } = useAppearance()
const { t } = useI18n({ useScope: 'global' })

// A preset is highlighted when explicitly chosen — or as the resolved default
// when the profile has neither a preset nor a snapshot (legacy rows).
const selectedPresetId = computed(() => {
  if (model.value.preset) return resolveProfileThemePreset(model.value.preset)
  return model.value.snapshot ? null : resolveProfileThemePreset(null)
})

// A user theme is highlighted when the stored snapshot still IS that theme's
// look (sameLook) — a frozen snapshot of a since-edited theme matches nothing.
const selectedUserThemeId = computed(() => {
  if (model.value.preset || !model.value.snapshot) return null
  const snap = sanitizePrefs(model.value.snapshot)
  return userThemes.value.find(th => sameLook(snap, th.prefs))?.id ?? null
})

function pickPreset(id: string) {
  model.value = { preset: id, snapshot: canonicalLook(applyPreset(id)) }
}

function pickUserTheme(theme: UserTheme) {
  model.value = { preset: null, snapshot: canonicalLook(theme.prefs) }
}

function onSelect(id: string) {
  const theme = userThemes.value.find(th => th.id === id)
  if (theme) pickUserTheme(theme)
  else pickPreset(id)
}

const presetItems = computed<ThemeGridItem[]>(() =>
  PRESETS.map((preset) => {
    const prefs = applyPreset(preset.id)
    return {
      id: preset.id,
      label: preset.label,
      light: prefs.themes.light,
      dark: prefs.themes.dark,
      selected: selectedPresetId.value === preset.id
    }
  })
)

const userThemeItems = computed<ThemeGridItem[]>(() =>
  userThemes.value.map(theme => ({
    id: theme.id,
    label: theme.name,
    light: theme.prefs.themes.light,
    dark: theme.prefs.themes.dark,
    selected: selectedUserThemeId.value === theme.id
  }))
)
</script>

<template>
  <div class="flex flex-col gap-2">
    <ThemesThemeGrid
      :items="presetItems"
      labeled
      size="md"
      @select="onSelect"
    />

    <template v-if="userThemes.length">
      <p class="text-[10px] font-medium uppercase tracking-wide text-dimmed">{{ t('themes.myThemes') }}</p>
      <ThemesThemeGrid
        :items="userThemeItems"
        labeled
        size="md"
        @select="onSelect"
      />
    </template>
  </div>
</template>

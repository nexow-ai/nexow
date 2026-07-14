<script setup lang="ts">
// Profile theme picker: built-in presets plus the user's own themes. Emits a
// ProfileThemeSelection — presets carry their id (back-compat column) AND a
// resolved snapshot; user themes carry a canonical snapshot only, frozen at
// save time (later edits to the source theme don't retro-change the profile).
import ThemeSwatch from '~/components/settings/appearance/ThemeSwatch.vue'
import {
  useAppearance, defaultAppearance, canonicalLook, sanitizePrefs, sameLook,
  type UserTheme
} from '~/composables/settings/useAppearance'
import { applyPreset, PRESETS } from '~/utils/appearance/appearancePresets'
import { resolveProfileThemePreset, type ProfileThemeSelection } from '~/utils/profile/theme'

const model = defineModel<ProfileThemeSelection>({ required: true })

const { userThemes } = useAppearance()
const { t } = useI18n()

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

function presetPrefs(id: string) {
  return applyPreset(defaultAppearance(), id)
}

function pickPreset(id: string) {
  model.value = { preset: id, snapshot: canonicalLook(applyPreset(defaultAppearance(), id)) }
}

function pickUserTheme(theme: UserTheme) {
  model.value = { preset: null, snapshot: canonicalLook(theme.prefs) }
}

const buttonClass = (selected: boolean) => [
  'flex min-w-[7.5rem] items-center gap-2 rounded-lg border px-2.5 py-2 text-left transition-[border-color,background-color,box-shadow,transform] duration-200',
  selected
    ? 'border-primary bg-primary/5 shadow-[0_0_0_1px_color-mix(in_oklch,var(--ui-primary)_35%,transparent),0_0_16px_color-mix(in_oklch,var(--ui-primary)_12%,transparent)]'
    : 'border-default bg-elevated/20 hover:scale-[1.02] hover:bg-elevated/45'
]
</script>

<template>
  <div class="flex flex-col gap-2">
    <div class="flex flex-wrap gap-2">
      <button
        v-for="preset in PRESETS"
        :key="preset.id"
        type="button"
        :class="buttonClass(selectedPresetId === preset.id)"
        :aria-pressed="selectedPresetId === preset.id"
        @click="pickPreset(preset.id)"
      >
        <ThemeSwatch
          :light="presetPrefs(preset.id).themes.light"
          :dark="presetPrefs(preset.id).themes.dark"
        />
        <span class="truncate text-xs font-medium text-highlighted">{{ preset.label }}</span>
      </button>
    </div>

    <template v-if="userThemes.length">
      <p class="text-[10px] font-medium uppercase tracking-wide text-dimmed">{{ t('themes.myThemes') }}</p>
      <div class="flex flex-wrap gap-2">
        <button
          v-for="theme in userThemes"
          :key="theme.id"
          type="button"
          :class="buttonClass(selectedUserThemeId === theme.id)"
          :aria-pressed="selectedUserThemeId === theme.id"
          @click="pickUserTheme(theme)"
        >
          <ThemeSwatch
            :light="theme.prefs.themes.light"
            :dark="theme.prefs.themes.dark"
          />
          <span class="truncate text-xs font-medium text-highlighted">{{ theme.name }}</span>
        </button>
      </div>
    </template>
  </div>
</template>

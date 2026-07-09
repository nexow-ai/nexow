<script setup lang="ts">
import ThemeSwatch from '~/components/settings/appearance/ThemeSwatch.vue'
import { defaultAppearance } from '~/composables/settings/useAppearance'
import { applyPreset, PRESETS } from '~/utils/appearance/appearancePresets'
import { resolveProfileThemePreset } from '~/utils/profile/theme'

const model = defineModel<string | null>({ required: true })

const selectedId = computed({
  get: () => resolveProfileThemePreset(model.value),
  set: (value: string) => { model.value = value }
})

function presetPrefs(id: string) {
  return applyPreset(defaultAppearance(), id)
}
</script>

<template>
  <div class="flex flex-wrap gap-2">
    <button
      v-for="preset in PRESETS"
      :key="preset.id"
      type="button"
      class="flex min-w-[7.5rem] items-center gap-2 rounded-lg border px-2.5 py-2 text-left transition"
      :class="selectedId === preset.id
        ? 'border-primary bg-primary/5 ring-1 ring-primary/30'
        : 'border-default bg-elevated/20 hover:bg-elevated/45'"
      :aria-pressed="selectedId === preset.id"
      @click="selectedId = preset.id"
    >
      <ThemeSwatch
        :light="presetPrefs(preset.id).themes.light"
        :dark="presetPrefs(preset.id).themes.dark"
      />
      <span class="truncate text-xs font-medium text-highlighted">{{ preset.label }}</span>
    </button>
  </div>
</template>

<script setup lang="ts">
// One theme domain's colour rows (ThemeEditor): a label and a nullable picker per
// field ("Auto" = null), seeded from the fallback the editor computes for the mode.
interface ColorRowField { key: string, label: string, light: string, dark: string }

const props = defineProps<{
  fields: ColorRowField[]
  /** The domain's group in the theme under edit. */
  values: object
  fallback: (field: ColorRowField) => string
}>()

const emit = defineEmits<{ set: [key: string, value: string | null] }>()

const valueOf = (key: string) => (props.values as Record<string, string | null | undefined>)[key] ?? null
</script>

<template>
  <div
    v-for="f in fields"
    :key="f.key"
    class="flex items-center justify-between gap-2 px-1 py-1 text-xs text-muted"
  >
    <span>{{ f.label }}</span>
    <ThemesColorPopover
      :model-value="valueOf(f.key)"
      :fallback="fallback(f)"
      clearable
      @update:model-value="emit('set', f.key, $event)"
    />
  </div>
</template>

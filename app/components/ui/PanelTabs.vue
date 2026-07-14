<script setup lang="ts">
import type { ButtonProps } from '@nuxt/ui'

// Standard panel tab row — every side panel uses this under its title bar so tab
// sizing, padding, and the chrome-tab-sub shape stay consistent.

interface PanelTabItem {
  value: string | null
  label?: string
  icon?: string
  color?: ButtonProps['color']
  chip?: { show?: boolean, color?: ButtonProps['color'] }
}

withDefaults(
  defineProps<{
    modelValue: string | null
    items: PanelTabItem[]
    /** Stretch tabs equally; icon tabs collapse to icon-only when labels don't fit. */
    fill?: boolean
  }>(),
  { fill: true }
)

const emit = defineEmits<{ 'update:modelValue': [value: string | null] }>()
</script>

<template>
  <UiPanelSubheader>
    <div class="flex w-full min-w-0 items-center gap-2">
      <UiSegmentedControl
        variant="tabs"
        :fill="fill"
        :model-value="modelValue"
        :items="items"
        class="min-w-0 flex-1"
        @update:model-value="emit('update:modelValue', $event)"
      />
      <slot name="trailing" />
    </div>
  </UiPanelSubheader>
</template>

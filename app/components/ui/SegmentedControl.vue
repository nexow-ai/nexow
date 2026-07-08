<script setup lang="ts">
import type { ButtonProps } from '@nuxt/ui'
// SegmentedControl: a generic single-select row of toggle buttons.
//
// Replaces the repeated "row of UButtons where the selected one gets
// variant='soft' + a color and the rest get variant='ghost' color='neutral'"
// pattern found in WidgetPromptPanel.vue (Prompt/Code/Logs tabs and the
// View/Edit code toggle) and WidgetLogPanel.vue (All/Errors/Warnings filter).
//
// Each item may carry its own active `color` (e.g. All->primary, Errors->error,
// Warnings->warning); when omitted the selected item defaults to 'primary'.
// A `null` value is a valid, selectable option (used by the "All" filter), so
// selection is compared with strict equality rather than truthiness.

interface SegmentedItem {
  value: string | null
  label?: string
  icon?: string
  color?: ButtonProps['color']
}

const props = withDefaults(
  defineProps<{
    modelValue: string | null
    items: SegmentedItem[]
    size?: ButtonProps['size']
    /** Stretch tabs equally across the row; icon items become icon-only with tooltips. */
    fill?: boolean
  }>(),
  { size: 'xs', fill: false }
)

const emit = defineEmits<{ 'update:modelValue': [value: string | null] }>()

// Strict equality so that `null` is treated as a real selected value, not "none".
function isSelected(item: SegmentedItem): boolean {
  return item.value === props.modelValue
}
</script>

<template>
  <div class="flex items-center gap-1" :class="fill ? 'w-full min-w-0' : ''">
    <template v-for="(item, i) in items" :key="i">
      <UTooltip
        v-if="fill && item.icon"
        :text="item.label ?? ''"
        :disabled="!item.label"
        class="flex min-w-0 flex-1 basis-0"
      >
        <UButton
          :size="size"
          :variant="isSelected(item) ? 'soft' : 'ghost'"
          :color="isSelected(item) ? (item.color ?? 'primary') : 'neutral'"
          :icon="item.icon"
          square
          block
          class="justify-center"
          :aria-label="item.label"
          @click="emit('update:modelValue', item.value)"
        />
      </UTooltip>
      <UButton
        v-else
        :size="size"
        :variant="isSelected(item) ? 'soft' : 'ghost'"
        :color="isSelected(item) ? (item.color ?? 'primary') : 'neutral'"
        :icon="item.icon"
        :label="item.label"
        :class="fill ? 'min-w-0 flex-1 basis-0 justify-center overflow-hidden' : ''"
        :ui="fill ? { label: 'truncate' } : undefined"
        @click="emit('update:modelValue', item.value)"
      />
    </template>
  </div>
</template>

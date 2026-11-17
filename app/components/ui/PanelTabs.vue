<script setup lang="ts">
import type { ButtonProps } from '@nuxt/ui'

// Standard panel tab row — every side panel uses this under its title bar so tab
// sizing, padding, and the chrome-tab-sub shape stay consistent.
//
// `flush` is what tells the chrome the row sits directly under that title bar. In
// push mode the accent rule runs along the title bars, and a flush row hangs its
// tabs from it — the rule dips DOWN around the selected one instead of the row
// lighting a rule of its own. A panel that puts anything between (Connections'
// search, Bots' fleet monitor, Agents' picker) has no such line overhead, so it
// says so and keeps the standing tabs it has always had.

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
    /** Stretch tabs equally (icon tabs collapse to icon-only when labels don't fit).
     *  Off by default: tabs are compact and left-aligned like the header's screen tabs. */
    fill?: boolean
    /** Does this row sit directly under the panel's title bar? See the header. */
    flush?: boolean
  }>(),
  { fill: false, flush: true }
)

const emit = defineEmits<{ 'update:modelValue': [value: string | null] }>()
</script>

<template>
  <UiPanelSubheader :class="flush ? 'chrome-panel-subheader--flush' : ''">
    <div class="flex w-full min-w-0 items-end gap-2">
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

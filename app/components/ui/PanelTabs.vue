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

const props = withDefaults(
  defineProps<{
    modelValue: string | null
    items: PanelTabItem[]
    /** Stretch tabs equally; icon tabs collapse to icon-only when labels don't fit. */
    fill?: boolean
    /** Does this row sit directly under the panel's title bar? See the header. */
    flush?: boolean
  }>(),
  { fill: true, flush: true }
)

const emit = defineEmits<{ 'update:modelValue': [value: string | null] }>()

// As a page of the app shell (usePanelPage) the row stops stretching across the
// width, and a page whose tabs are long forms (Settings, Account) gets them as a
// list beside the content instead.
const panelPage = usePanelPage()
</script>

<template>
  <nav
    v-if="panelPage.sidenav"
    class="panel-page-sidenav flex flex-col gap-0.5 p-3"
    data-panel-page-tabs
  >
    <button
      v-for="item in props.items"
      :key="String(item.value)"
      type="button"
      class="flex h-9 items-center gap-2.5 rounded-lg px-3 text-left text-sm font-medium outline-none transition-colors focus-visible:ring-2 focus-visible:ring-primary"
      :class="item.value === modelValue ? 'bg-primary/10 text-primary' : 'text-muted hover:bg-elevated hover:text-highlighted'"
      :aria-current="item.value === modelValue ? 'page' : undefined"
      @click="emit('update:modelValue', item.value)"
    >
      <UIcon v-if="item.icon" :name="item.icon" class="size-4 shrink-0" />
      <span class="min-w-0 flex-1 truncate">{{ item.label }}</span>
      <span v-if="item.chip?.show" class="size-2 shrink-0 rounded-full bg-primary" />
    </button>
    <slot name="trailing" />
  </nav>
  <UiPanelSubheader v-else :class="[flush && !panelPage.page ? 'chrome-panel-subheader--flush' : '', panelPage.page ? 'panel-page-tabs' : '']" data-panel-page-tabs>
    <div class="flex w-full min-w-0 items-end gap-2">
      <UiSegmentedControl
        variant="tabs"
        :fill="fill && !panelPage.page"
        :model-value="modelValue"
        :items="items"
        class="min-w-0 flex-1"
        @update:model-value="emit('update:modelValue', $event)"
      />
      <slot name="trailing" />
    </div>
  </UiPanelSubheader>
</template>

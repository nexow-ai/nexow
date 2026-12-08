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
  /** `text` is the unread count, when the tab has one to show. */
  chip?: { show?: boolean, color?: ButtonProps['color'], text?: string | number }
}

const props = withDefaults(
  defineProps<{
    modelValue: string | null
    items: PanelTabItem[]
    /** Stretch tabs equally; icon tabs collapse to icon-only when labels don't fit. */
    fill?: boolean
    /** Does this row sit directly under the panel's title bar? See the header. */
    flush?: boolean
    /** Lay the tabs out as a list beside the content instead of a row above it —
     *  what a panel does once its column is wide (maximized, or dragged wide). */
    vertical?: boolean
  }>(),
  { fill: true, flush: true, vertical: false }
)

const emit = defineEmits<{ 'update:modelValue': [value: string | null] }>()

// As a page of the app shell (usePanelPage) the row stops stretching across the
// width, and a page whose tabs are long forms (Settings, Account) gets them as a
// list beside the content instead.
const panelPage = usePanelPage()

const list = computed(() => panelPage.sidenav || props.vertical)

// The list is a vertical tablist: one tab stop, Up / Down / Home / End move and select.
const nav = ref<HTMLElement | null>(null)
function onListKeydown(event: KeyboardEvent) {
  const keys = ['ArrowUp', 'ArrowDown', 'Home', 'End']
  if (!keys.includes(event.key)) return
  const buttons = Array.from(nav.value?.querySelectorAll<HTMLElement>('[role="tab"]') ?? [])
  if (!buttons.length) return
  const current = buttons.indexOf(document.activeElement as HTMLElement)
  let next: number
  if (event.key === 'Home') next = 0
  else if (event.key === 'End') next = buttons.length - 1
  else if (event.key === 'ArrowDown') next = current < 0 ? 0 : (current + 1) % buttons.length
  else next = current <= 0 ? buttons.length - 1 : current - 1
  if (next === current) return
  event.preventDefault()
  buttons[next]?.focus()
  const item = props.items[next]
  if (item) emit('update:modelValue', item.value)
}

const focusValue = computed(() =>
  props.items.some(item => item.value === props.modelValue) ? props.modelValue : props.items[0]?.value
)
</script>

<template>
  <nav
    v-if="list"
    ref="nav"
    class="panel-page-sidenav flex flex-col gap-0.5 p-3"
    :class="vertical ? 'panel-tabs-list' : ''"
    role="tablist"
    aria-orientation="vertical"
    data-panel-page-tabs
    @keydown="onListKeydown"
  >
    <!-- What the panel keeps above its tabs (an accounts strip, a connected shelf)
         leads the list when the tabs are one. -->
    <slot name="leading" />
    <button
      v-for="item in props.items"
      :key="String(item.value)"
      type="button"
      role="tab"
      class="flex h-9 shrink-0 items-center gap-2.5 rounded-lg px-3 text-left text-sm font-medium outline-none transition-colors focus-visible:ring-2 focus-visible:ring-primary"
      :class="item.value === modelValue ? 'bg-primary/10 text-primary' : 'text-muted hover:bg-elevated hover:text-highlighted'"
      :aria-selected="item.value === modelValue"
      :aria-current="item.value === modelValue ? 'page' : undefined"
      :tabindex="item.value === focusValue ? 0 : -1"
      @click="emit('update:modelValue', item.value)"
    >
      <UIcon v-if="item.icon" :name="item.icon" class="size-4 shrink-0" />
      <span class="min-w-0 flex-1 truncate">{{ item.label }}</span>
      <span
        v-if="item.chip?.show && item.chip.text != null"
        class="flex h-5 min-w-5 shrink-0 items-center justify-center rounded-full bg-primary px-1.5 text-[11px] font-semibold tabular-nums text-inverted"
      >{{ item.chip.text }}</span>
      <span v-else-if="item.chip?.show" class="size-2 shrink-0 rounded-full bg-primary" />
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

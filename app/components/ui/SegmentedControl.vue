<script setup lang="ts">
import type { ButtonProps } from '@nuxt/ui'
import { whenFontsReady } from '~/utils/fontsReady'
import UiTabSubShell from '~/components/ui/TabSubShell.vue'
// SegmentedControl: a generic single-select row of toggle buttons.
//
// Replaces the repeated "row of UButtons where the selected one gets a gray
// background + accent ring and the rest get variant='ghost' color='neutral'"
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
  /** Optional inset chip (e.g. error badge on the Logs tab). `text` is an unread
   *  count: the chip then spells it out instead of being a bare dot. */
  chip?: { show?: boolean, color?: ButtonProps['color'], text?: string | number }
}

const props = withDefaults(
  defineProps<{
    modelValue: string | null
    items: SegmentedItem[]
    size?: ButtonProps['size']
    /** Stretch tabs equally across the row. A tab is never drawn as a bare icon:
     *  when icon + name do not all fit, the row first drops the icons and keeps
     *  every NAME; if the names alone still do not fit, the trailing ones move into
     *  a labelled "More" menu and the selected tab always stays in the row. */
    fill?: boolean
    /**
     * 'segmented' (default) — the selected item gets a raised fill + ring. Right for
     * a filter or a toggle, where the row is just a row.
     * 'tabs' — the selected item becomes a tab: it stands on the rule at the bottom
     * of its container, rounds its top corners and breaks that rule underneath
     * itself, so it reads as attached to the body below. Only makes sense inside a
     * container that *has* such a rule — .chrome-panel-subheader / UiPanelTabs.
     */
    variant?: 'segmented' | 'tabs'
    /** Fully-round every chip (icon tabs become circles, labeled ones capsules). */
    pill?: boolean
  }>(),
  { size: 'xs', fill: false, variant: 'segmented', pill: false }
)

const emit = defineEmits<{ 'update:modelValue': [value: string | null] }>()

const tabs = computed(() => props.variant === 'tabs')

// Strict equality so that `null` is treated as a real selected value, not "none".
function isSelected(item: SegmentedItem): boolean {
  return item.value === props.modelValue
}

const SELECTED_RING: Partial<Record<NonNullable<ButtonProps['color']>, string>> = {
  primary: 'ring-primary/50',
  secondary: 'ring-secondary/50',
  success: 'ring-success/50',
  info: 'ring-info/50',
  warning: 'ring-warning/50',
  error: 'ring-error/50',
  neutral: 'ring-accented'
}

/** The per-item classes: a tab's shape, or the segmented fill + ring. */
function selectedClass(item: SegmentedItem): string {
  const shape = props.pill ? 'rounded-full' : ''
  if (tabs.value) {
    // The shape lives in CSS (unlayered, so it beats the button's own rounding);
    // per-item colour is deliberately dropped — a tab is a shape, not a state colour.
    const tab = isSelected(item) ? 'chrome-tab-sub chrome-tab-sub--active' : 'chrome-tab-sub'
    return [tab, shape].filter(Boolean).join(' ')
  }
  if (!isSelected(item)) return shape
  const ring = SELECTED_RING[item.color ?? 'primary'] ?? 'ring-primary/50'
  return [`bg-elevated ring-1 ring-inset ${ring}`, shape].filter(Boolean).join(' ')
}

const { t } = useI18n({ useScope: 'global' })

// Fill rows with icon tabs are RESPONSIVE, and what they give up is never the name.
// Roomy, a tab is its icon and its name. Too narrow for that, the icons go and every
// name stays (five destinations you can read beat three you can read and a menu).
// Too narrow even for the names, the ones that do not fit move into a labelled
// "More" menu and the selected tab is always kept in the row. A tab is never
// something to guess from a glyph. Driven by the row's live width (panel resize,
// window resize) via ResizeObserver + two hidden mirror rows that hold every tab —
// and the More button — at its natural size, with and without its icon.
const rootEl = ref<HTMLElement | null>(null)
const mirrorEl = ref<HTMLElement | null>(null)
const mirrorPlainEl = ref<HTMLElement | null>(null)

/** The row has dropped its icons to keep every name. */
const plain = ref(false)

/** Indexes of the tabs drawn in the row; null = all of them. */
const shown = ref<number[] | null>(null)
/** Every label fits an equal share of the row: the tabs divide it evenly. */
const equal = ref(true)

const responsive = computed(
  () => props.fill && props.items.some(item => item.icon)
)

interface Slot { item: SegmentedItem, index: number }

const visible = computed<Slot[]>(() => {
  const all = props.items.map((item, index) => ({ item, index }))
  const keep = shown.value
  if (!responsive.value || !keep) return all
  return all.filter(slot => keep.includes(slot.index))
})

const hidden = computed<Slot[]>(() => {
  const keep = shown.value
  if (!responsive.value || !keep) return []
  return props.items.map((item, index) => ({ item, index })).filter(slot => !keep.includes(slot.index))
})

/** A tab's share of the row — an equal slice, or its natural size (and a share of
 *  what is left) once the labels differ too much for equal slices to hold them. */
const slotClass = computed(() => {
  if (!props.fill) return ''
  return equal.value ? 'min-w-0 flex-1 basis-0' : 'min-w-0 flex-auto'
})

/** With the icons gone the names stand a little closer, so five of them hold in a
 *  380px panel. The mirror's name-only row is drawn the same way. */
const PLAIN_PAD = '!px-1.5'

const moreItems = computed(() => [hidden.value.map(({ item }) => ({
  label: item.label,
  icon: item.icon,
  onSelect: () => emit('update:modelValue', item.value)
}))])

const moreChip = computed(() => hidden.value.some(({ item }) => item.chip?.show))

function sameIndexes(a: number[] | null, b: number[] | null): boolean {
  if (a === null || b === null) return a === b
  return a.length === b.length && a.every((v, i) => v === b[i])
}

function measureLabels() {
  if (!responsive.value) return
  const root = rootEl.value
  const mirror = mirrorEl.value
  if (!root || !mirror) return
  // Inside a dormant panel (content-visibility: hidden) there is nothing to measure,
  // and every read below would force a layout of the whole document — these controls
  // sit by the dozen in panels that warm up behind the boot splash and re-measure on
  // each parent render. The observer delivers the real size when the panel opens.
  if (root.closest('.chrome-panel-dormant, .screen-dormant')) return

  const n = props.items.length
  if (!n) return

  const containerW = root.clientWidth
  if (containerW <= 0) return

  const gap = parseFloat(getComputedStyle(root).columnGap)
  const gapW = Number.isNaN(gap) ? 4 : gap

  /** Natural widths of one mirror row: one entry per tab, then the More button. */
  const read = (row: HTMLElement | null): number[] | null => {
    if (!row) return null
    // offsetWidth, not the bounding rect: the row's own width below is a LAYOUT
    // width (clientWidth), and under the app's page zoom a bounding rect is in
    // visual pixels — at 125% every name measured a quarter too wide and tabs left
    // for the More menu with room to spare. (No layout, as in a test: the rect.)
    const widths = (Array.from(row.children) as HTMLElement[]).map(child => child.offsetWidth || Math.ceil(child.getBoundingClientRect().width))
    return widths.length === n + 1 ? widths : null
  }
  const withIcons = read(mirror)
  if (!withIcons) return

  let nextShown: number[] | null = null
  let nextEqual = true
  let nextPlain = false

  const slotW = (containerW - (n - 1) * gapW) / n
  const rowWidth = (widths: number[]) => widths.slice(0, n).reduce((sum, w) => sum + w, 0) + (n - 1) * gapW

  if (!withIcons.slice(0, n).every(w => w <= slotW)) {
    nextEqual = false
    if (rowWidth(withIcons) > containerW) {
      // Icon + name does not fit: the names alone, if that row measures.
      const names = read(mirrorPlainEl.value)
      const widths = names ?? withIcons
      nextPlain = !!names
      if (names && names.slice(0, n).every(w => w <= slotW)) {
        nextEqual = true
      } else if (rowWidth(widths) > containerW) {
        // Not everything fits: keep the selected tab, then as many of the others as
        // there is room for in their own order, next to the More button.
        const budget = containerW - (widths[n] ?? 0) - gapW
        const selectedIdx = props.items.findIndex(item => item.value === props.modelValue)
        const keep: number[] = []
        let used = selectedIdx >= 0 ? (widths[selectedIdx] ?? 0) : 0
        let taken = selectedIdx >= 0 ? 1 : 0
        for (let i = 0; i < n; i++) {
          if (i === selectedIdx) continue
          const cost = (widths[i] ?? 0) + (taken > 0 ? gapW : 0)
          if (used + cost > budget) break
          keep.push(i)
          used += cost
          taken++
        }
        if (selectedIdx >= 0) keep.push(selectedIdx)
        // Never an empty row: with no selection and no room, the first tab stays.
        if (!keep.length) keep.push(0)
        keep.sort((a, b) => a - b)
        nextShown = keep
      }
    }
  }

  // Only write when the value changes — a ResizeObserver → layout → observe
  // loop otherwise keeps the test runner (and the panel) busy forever.
  if (!sameIndexes(shown.value, nextShown)) shown.value = nextShown
  if (equal.value !== nextEqual) equal.value = nextEqual
  if (plain.value !== nextPlain) plain.value = nextPlain
}

let observer: ResizeObserver | null = null
let measureRaf = 0

function scheduleMeasure() {
  if (!import.meta.client) return
  cancelAnimationFrame(measureRaf)
  measureRaf = requestAnimationFrame(() => measureLabels())
}

onMounted(() => {
  measureLabels()
  if (import.meta.client && typeof ResizeObserver !== 'undefined' && rootEl.value) {
    observer = new ResizeObserver(() => scheduleMeasure())
    observer.observe(rootEl.value)
  }
  // One shared promise — reading `document.fonts.ready` forces a style pass (see the util).
  void whenFontsReady().then(() => measureLabels())
})

watch(() => props.items, () => nextTick(measureLabels), { deep: true })
watch(() => props.size, () => nextTick(measureLabels))
watch(() => props.modelValue, () => nextTick(measureLabels))

onBeforeUnmount(() => {
  observer?.disconnect()
  observer = null
  cancelAnimationFrame(measureRaf)
})

// --- keyboard + semantics -------------------------------------------------------
// The tab variant is a real tablist: one tab stop, arrows / Home / End move between
// the tabs in the row and select as they go. (Tabs waiting in the More menu are
// reached through that menu, which is the next tab stop.)

/** The one tab that takes focus from outside the row. */
const focusIndex = computed(() => {
  const selected = visible.value.find(slot => isSelected(slot.item))
  return (selected ?? visible.value[0])?.index ?? -1
})

/** Semantics for one tab's button. */
function itemAttrs(slot: Slot) {
  if (tabs.value) {
    return {
      'role': 'tab',
      'aria-selected': isSelected(slot.item),
      'tabindex': slot.index === focusIndex.value ? 0 : -1,
      'data-seg-item': ''
    }
  }
  return { 'aria-pressed': isSelected(slot.item), 'data-seg-item': '' }
}

function onKeydown(event: KeyboardEvent) {
  if (!tabs.value) return
  const keys = ['ArrowLeft', 'ArrowRight', 'Home', 'End']
  if (!keys.includes(event.key)) return
  const buttons = Array.from(rootEl.value?.querySelectorAll<HTMLElement>('[data-seg-item]') ?? [])
  if (!buttons.length) return
  const current = buttons.indexOf(document.activeElement as HTMLElement)
  let next: number
  if (event.key === 'Home') next = 0
  else if (event.key === 'End') next = buttons.length - 1
  else if (event.key === 'ArrowRight') next = current < 0 ? 0 : (current + 1) % buttons.length
  else next = current <= 0 ? buttons.length - 1 : current - 1
  if (next === current) return
  event.preventDefault()
  const slot = visible.value[next]
  buttons[next]?.focus()
  if (slot) emit('update:modelValue', slot.item.value)
}
</script>

<template>
  <div
    ref="rootEl"
    class="relative flex gap-1"
    :class="[
      fill ? 'w-full min-w-0' : '',
      tabs ? 'chrome-tab-sub-row items-end overflow-visible' : 'items-center'
    ]"
    :role="tabs ? 'tablist' : 'group'"
    @keydown="onKeydown"
  >
    <template v-for="slot in visible" :key="slot.index">
      <UiTabSubShell
        v-if="tabs"
        :active="isSelected(slot.item)"
        :class="slotClass"
      >
        <UChip
          v-if="slot.item.chip"
          :show="!!slot.item.chip.show"
          :color="slot.item.chip.color ?? 'error'"
          :text="slot.item.chip.text"
          :size="slot.item.chip.text != null ? 'xl' : 'sm'"
          :inset="true"
          class="h-full w-full min-w-0"
        >
          <UButton
            v-bind="itemAttrs(slot)"
            :size="size"
            variant="ghost"
            color="neutral"
            :icon="plain ? undefined : slot.item.icon"
            :label="slot.item.label"
            class="h-full w-full justify-center overflow-hidden"
            :class="[fill ? 'min-w-0' : '', plain ? PLAIN_PAD : '', selectedClass(slot.item)]"
            :ui="fill ? { label: 'truncate' } : undefined"
            :aria-label="slot.item.label"
            @click="emit('update:modelValue', slot.item.value)"
          />
        </UChip>
        <UButton
          v-else
          v-bind="itemAttrs(slot)"
          :size="size"
          variant="ghost"
          color="neutral"
          :icon="plain ? undefined : slot.item.icon"
          :label="slot.item.label"
          class="h-full w-full justify-center overflow-hidden"
          :class="[fill ? 'min-w-0' : '', plain ? PLAIN_PAD : '', selectedClass(slot.item)]"
          :ui="fill ? { label: 'truncate' } : undefined"
          :aria-label="slot.item.label"
          @click="emit('update:modelValue', slot.item.value)"
        />
      </UiTabSubShell>
      <UChip
        v-else-if="slot.item.chip"
        :show="!!slot.item.chip.show"
        :color="slot.item.chip.color ?? 'error'"
        :text="slot.item.chip.text"
        :size="slot.item.chip.text != null ? 'xl' : 'sm'"
        :inset="true"
        :class="slotClass"
      >
        <UButton
          v-bind="itemAttrs(slot)"
          :size="size"
          variant="ghost"
          color="neutral"
          :icon="plain ? undefined : slot.item.icon"
          :label="slot.item.label"
          :class="[fill ? 'w-full min-w-0 justify-center overflow-hidden' : '', plain ? PLAIN_PAD : '', selectedClass(slot.item)]"
          :ui="fill ? { label: 'truncate' } : undefined"
          :aria-label="slot.item.label"
          @click="emit('update:modelValue', slot.item.value)"
        />
      </UChip>
      <UButton
        v-else
        v-bind="itemAttrs(slot)"
        :size="size"
        variant="ghost"
        color="neutral"
        :icon="plain ? undefined : slot.item.icon"
        :label="slot.item.label"
        :class="[fill ? `${slotClass} justify-center overflow-hidden` : '', plain ? PLAIN_PAD : '', selectedClass(slot.item)]"
        :ui="fill ? { label: 'truncate' } : undefined"
        :aria-label="slot.item.label"
        @click="emit('update:modelValue', slot.item.value)"
      />
    </template>

    <!-- The tabs that did not fit, by name. -->
    <component
      :is="tabs ? UiTabSubShell : 'div'"
      v-if="hidden.length"
      class="shrink-0"
      data-seg-more
    >
      <UDropdownMenu :items="moreItems" :content="{ align: 'end' }">
        <UChip
          :show="moreChip"
          color="error"
          size="sm"
          :inset="true"
          :class="tabs ? 'h-full' : ''"
        >
          <UButton
            :size="size"
            variant="ghost"
            color="neutral"
            :label="t('common.more')"
            trailing-icon="i-lucide-chevron-down"
            class="justify-center"
            :class="[tabs ? 'chrome-tab-sub h-full' : '', pill ? 'rounded-full' : '']"
          />
        </UChip>
      </UDropdownMenu>
    </component>

    <!-- Hidden mirrors: every tab, then the More button, at their natural widths —
         with icons, and with the names alone. The fit decision is made on these.
         Clipped to a zero-sized box so they never count toward the row's own width. -->
    <div
      v-if="responsive"
      aria-hidden="true"
      class="pointer-events-none invisible absolute left-0 top-0 size-0 overflow-hidden"
    >
      <div ref="mirrorEl" class="flex items-center gap-1 whitespace-nowrap">
        <UButton
          v-for="(item, i) in items"
          :key="i"
          :size="size"
          variant="ghost"
          color="neutral"
          :icon="item.icon"
          :label="item.label"
          tabindex="-1"
          class="shrink-0"
        />
        <UButton
          :size="size"
          variant="ghost"
          color="neutral"
          :label="t('common.more')"
          trailing-icon="i-lucide-chevron-down"
          tabindex="-1"
          class="shrink-0"
        />
      </div>
      <div ref="mirrorPlainEl" class="flex items-center gap-1 whitespace-nowrap">
        <UButton
          v-for="(item, i) in items"
          :key="i"
          :size="size"
          variant="ghost"
          color="neutral"
          :label="item.label"
          tabindex="-1"
          class="shrink-0"
          :class="PLAIN_PAD"
        />
        <UButton
          :size="size"
          variant="ghost"
          color="neutral"
          :label="t('common.more')"
          trailing-icon="i-lucide-chevron-down"
          tabindex="-1"
          class="shrink-0"
        />
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import type { ButtonProps } from '@nuxt/ui'
import { whenFontsReady } from '~/utils/fontsReady'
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
  /** Optional inset chip (e.g. error badge on the Logs tab). */
  chip?: { show?: boolean, color?: ButtonProps['color'] }
}

const props = withDefaults(
  defineProps<{
    modelValue: string | null
    items: SegmentedItem[]
    size?: ButtonProps['size']
    /** Stretch tabs equally across the row; icon items show labels when they fit,
     *  otherwise icon-only with tooltips — except the selected tab, which keeps
     *  its label so the active section stays readable. */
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

/** A fill+icon tab's shell width: equal share normally, but the selected tab
 *  claims its natural (icon + label) width once the row falls back to
 *  icon-only — it's the one tab that keeps its label, so it needs the room
 *  the others just gave up. */
function tabShellClass(item: SegmentedItem): string {
  return iconOnly.value && isSelected(item) ? 'min-w-0 shrink-0' : 'min-w-0 flex-1 basis-0'
}

// Fill + icon tabs: show labels when each tab's equal share fits the natural
// label width; otherwise icon-only with tooltips. Driven by the row's live width
// (panel resize, window resize) via ResizeObserver + a hidden mirror row.
const rootEl = ref<HTMLElement | null>(null)
const mirrorEl = ref<HTMLElement | null>(null)
const iconOnly = ref(true)

/** Narrowest an icon tab may get before the row stops dividing the width and
 *  starts scrolling instead. Twelve tabs (a profile in a 260px panel) sharing
 *  the row equally leave ~18px each: the icons collide and nothing is tappable,
 *  so past this floor the tabs keep their size and the row becomes a rail. */
const MIN_SLOT = 32

const tight = ref(false)

const responsiveIcons = computed(
  () => props.fill && props.items.some(item => item.icon)
)

/** A tab's share of the row — an equal slice, or its natural size on the rail. */
const slotClass = computed(() =>
  tight.value ? 'min-w-8 shrink-0 snap-start' : 'min-w-0 flex-1 basis-0'
)

/** …and inside that slot the button fills it, except on the rail where filling
 *  the row is exactly what it must not do (`w-100%` there resolves against the
 *  whole scroller, so every tab would be a row of its own). */
const slotFillClass = computed(() => (tight.value ? '' : 'w-full'))

function measureLabels() {
  if (!responsiveIcons.value) return
  const root = rootEl.value
  const mirror = mirrorEl.value
  if (!root || !mirror) return
  // Inside a dormant panel (content-visibility: hidden) there is nothing to measure,
  // and every read below would force a layout of the whole document — these controls
  // sit by the dozen in panels that warm up behind the boot splash and re-measure on
  // each parent render. The observer delivers the real size when the panel opens.
  if (root.closest('.chrome-panel-dormant, .screen-dormant')) return

  const iconItems = props.items.filter(item => item.icon)
  const n = iconItems.length
  if (!n) return

  const containerW = root.clientWidth
  if (containerW <= 0) return

  const gap = parseFloat(getComputedStyle(root).columnGap)
  const gapW = Number.isNaN(gap) ? 4 : gap
  const gapsTotal = (n - 1) * gapW
  const slotW = (containerW - gapsTotal) / n

  const children = Array.from(mirror.children) as HTMLElement[]
  const widths = children.map(child => Math.ceil(child.getBoundingClientRect().width))
  const allFit = widths.length === n && widths.every(w => w <= slotW)

  const nextIconOnly = !allFit
  // Only write when the value changes — a ResizeObserver → layout → observe
  // loop otherwise keeps the test runner (and the panel) busy forever.
  if (iconOnly.value !== nextIconOnly) iconOnly.value = nextIconOnly

  // The tab shape stands on the rule under it and would be clipped by a
  // scroller, so tab-variant rows keep dividing the width however thin they get.
  let nextTight = false
  if (!tabs.value) {
    // When labels collapse, the SELECTED tab keeps its full label width
    // (shrink-wrap). Equal-slot maths then under-count the row, the icons get
    // crushed or the track overflows and the panel clips it. Reserve the
    // selected label first, then decide whether the remaining icon slots still
    // clear the tap-target floor.
    if (!allFit) {
      const selectedIdx = iconItems.findIndex(item => item.value === props.modelValue)
      const selectedW = widths[selectedIdx >= 0 ? selectedIdx : 0] ?? MIN_SLOT
      if (n <= 1) {
        nextTight = selectedW > containerW
      } else {
        const iconSlotW = (containerW - selectedW - gapsTotal) / (n - 1)
        nextTight = iconSlotW < MIN_SLOT
      }
    } else {
      nextTight = slotW < MIN_SLOT
    }
  }
  if (tight.value !== nextTight) tight.value = nextTight
}

/** On a rail the selected tab can sit offscreen — bring it back into the row. */
function revealSelected() {
  if (!tight.value) return
  const el = rootEl.value?.querySelector('[data-seg-active="true"]')
  if (el instanceof HTMLElement) el.scrollIntoView?.({ block: 'nearest', inline: 'nearest' })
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
watch(() => props.modelValue, () => {
  nextTick(() => {
    measureLabels()
    revealSelected()
  })
})
watch(tight, (isTight) => {
  if (isTight) nextTick(revealSelected)
})

onBeforeUnmount(() => {
  observer?.disconnect()
  observer = null
  cancelAnimationFrame(measureRaf)
})
</script>

<template>
  <div
    ref="rootEl"
    class="relative flex gap-1"
    :class="[
      fill ? 'w-full min-w-0' : '',
      // Only scroll when the row is actually tight. Leaving overflow-x-auto on
      // all the time reserves a bottom gutter (even with the scrollbar hidden)
      // and knocks the tabs off the vertical centre of a pill track.
      tabs ? 'chrome-tab-sub-row items-end overflow-visible' : 'items-center',
      tight ? 'rail-x snap-x scroll-px-1 overflow-x-auto overflow-y-hidden' : ''
    ]"
  >
    <template v-for="(item, i) in items" :key="i">
      <UiTabSubShell
        v-if="tabs && fill && item.icon"
        :active="isSelected(item)"
        :class="tabShellClass(item)"
      >
        <!-- The selected tab keeps its label even when the row falls back to
             icon-only — it's the one tab you need to read, not just recognise. -->
        <UTooltip
          v-if="iconOnly && !isSelected(item)"
          :text="item.label"
          class="h-full w-full min-w-0"
        >
          <UChip
            v-if="item.chip"
            :show="!!item.chip.show"
            :color="item.chip.color ?? 'error'"
            size="sm"
            :inset="true"
            class="h-full w-full"
          >
            <UButton
              :size="size"
              variant="ghost"
              color="neutral"
              :icon="item.icon"
              square
              block
              class="h-full w-full justify-center"
              :class="selectedClass(item)"
              :aria-label="item.label"
              @click="emit('update:modelValue', item.value)"
            />
          </UChip>
          <UButton
            v-else
            :size="size"
            variant="ghost"
            color="neutral"
            :icon="item.icon"
            square
            block
            class="h-full w-full justify-center"
            :class="selectedClass(item)"
            :aria-label="item.label"
            @click="emit('update:modelValue', item.value)"
          />
        </UTooltip>
        <UChip
          v-else-if="item.chip"
          :show="!!item.chip.show"
          :color="item.chip.color ?? 'error'"
          size="sm"
          :inset="true"
          class="h-full w-full min-w-0"
        >
          <UButton
            :size="size"
            variant="ghost"
            color="neutral"
            :icon="item.icon"
            :label="item.label"
            class="h-full w-full justify-center overflow-hidden"
            :class="selectedClass(item)"
            :ui="{ label: 'truncate' }"
            :aria-label="item.label"
            @click="emit('update:modelValue', item.value)"
          />
        </UChip>
        <UButton
          v-else
          :size="size"
          variant="ghost"
          color="neutral"
          :icon="item.icon"
          :label="item.label"
          class="h-full w-full justify-center overflow-hidden"
          :class="selectedClass(item)"
          :ui="{ label: 'truncate' }"
          :aria-label="item.label"
          @click="emit('update:modelValue', item.value)"
        />
      </UiTabSubShell>
      <template v-else-if="fill && item.icon">
        <!-- Selected tab keeps its label in icon-only mode (same as tabs
             variant) — it's the one name you need to read, not just recognise.
             Slot width lives on a real flex child: UTooltip's root does not
             honour flex-1, so putting the slot class on it left the row
             content-sized and overflowing the track. -->
        <div
          v-if="iconOnly && !isSelected(item)"
          :class="slotClass"
        >
          <UTooltip
            :text="item.label"
            :class="slotFillClass"
          >
            <UChip
              v-if="item.chip"
              :show="!!item.chip.show"
              :color="item.chip.color ?? 'error'"
              size="sm"
              :inset="true"
              :class="slotFillClass"
            >
              <UButton
                :size="size"
                variant="ghost"
                color="neutral"
                :icon="item.icon"
                square
                :block="!tight"
                class="justify-center"
                :class="[slotFillClass, selectedClass(item)]"
                :aria-label="item.label"
                :data-seg-active="isSelected(item) ? 'true' : undefined"
                @click="emit('update:modelValue', item.value)"
              />
            </UChip>
            <UButton
              v-else
              :size="size"
              variant="ghost"
              color="neutral"
              :icon="item.icon"
              square
              :block="!tight"
              class="justify-center"
              :class="[slotFillClass, selectedClass(item)]"
              :aria-label="item.label"
              :data-seg-active="isSelected(item) ? 'true' : undefined"
              @click="emit('update:modelValue', item.value)"
            />
          </UTooltip>
        </div>
        <div
          v-else
          :class="iconOnly && isSelected(item) ? 'min-w-0 shrink-0' : slotClass"
        >
          <UChip
            v-if="item.chip"
            :show="!!item.chip.show"
            :color="item.chip.color ?? 'error'"
            size="sm"
            :inset="true"
            :class="slotFillClass"
          >
            <UButton
              :size="size"
              variant="ghost"
              color="neutral"
              :icon="item.icon"
              :label="item.label"
              class="justify-center overflow-hidden"
              :class="[slotFillClass, selectedClass(item)]"
              :ui="{ label: 'truncate' }"
              :aria-label="item.label"
              :data-seg-active="isSelected(item) ? 'true' : undefined"
              @click="emit('update:modelValue', item.value)"
            />
          </UChip>
          <UButton
            v-else
            :size="size"
            variant="ghost"
            color="neutral"
            :icon="item.icon"
            :label="item.label"
            class="justify-center overflow-hidden"
            :class="[slotFillClass, selectedClass(item)]"
            :ui="{ label: 'truncate' }"
            :aria-label="item.label"
            :data-seg-active="isSelected(item) ? 'true' : undefined"
            @click="emit('update:modelValue', item.value)"
          />
        </div>
      </template>
      <!-- Compact tabs (the header's screen-tab look): natural width, left-aligned,
           shrinking and truncating the label when the row runs out of room. -->
      <UiTabSubShell
        v-else-if="tabs"
        :active="isSelected(item)"
        :class="fill ? 'min-w-0 flex-1 basis-0' : 'min-w-0 shrink'"
      >
        <UButton
          :size="size"
          variant="ghost"
          color="neutral"
          :icon="item.icon"
          :label="item.label"
          class="h-full w-full justify-center overflow-hidden"
          :class="[fill ? 'min-w-0' : 'min-w-0 px-2.5 font-medium', selectedClass(item)]"
          :ui="{ label: 'truncate' }"
          :aria-label="item.label"
          @click="emit('update:modelValue', item.value)"
        />
      </UiTabSubShell>
      <UChip
        v-else-if="item.chip"
        :show="!!item.chip.show"
        :color="item.chip.color ?? 'error'"
        size="sm"
        :inset="true"
        :class="fill ? 'min-w-0 flex-1 basis-0' : ''"
      >
        <UButton
          :size="size"
          variant="ghost"
          color="neutral"
          :icon="item.icon"
          :label="item.label"
          :class="[fill ? 'w-full min-w-0 justify-center overflow-hidden' : '', selectedClass(item)]"
          :ui="fill ? { label: 'truncate' } : undefined"
          :aria-label="item.label"
          @click="emit('update:modelValue', item.value)"
        />
      </UChip>
      <UButton
        v-else
        :size="size"
        variant="ghost"
        color="neutral"
        :icon="item.icon"
        :label="item.label"
        :class="[fill ? 'min-w-0 flex-1 basis-0 justify-center overflow-hidden' : '', selectedClass(item)]"
        :ui="fill ? { label: 'truncate' } : undefined"
        :aria-label="item.label"
        @click="emit('update:modelValue', item.value)"
      />
    </template>

    <!-- Hidden mirror: natural icon+label widths for the fit decision. Clipped to
         a zero-sized box so its (wider than the row) contents never count toward
         the scrollable width once the row turns into a rail. -->
    <div
      v-if="responsiveIcons"
      aria-hidden="true"
      class="pointer-events-none invisible absolute left-0 top-0 size-0 overflow-hidden"
    >
      <div ref="mirrorEl" class="flex items-center gap-1 whitespace-nowrap">
        <UButton
          v-for="(item, i) in items.filter(x => x.icon)"
          :key="i"
          :size="size"
          variant="ghost"
          color="neutral"
          :icon="item.icon"
          :label="item.label"
          class="shrink-0"
        />
      </div>
    </div>
  </div>
</template>

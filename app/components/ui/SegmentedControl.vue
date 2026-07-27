<script setup lang="ts">
import type { ButtonProps } from '@nuxt/ui'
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
    /** Stretch tabs equally across the row; icon items show labels when they fit, otherwise icon-only with tooltips. */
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
  }>(),
  { size: 'xs', fill: false, variant: 'segmented' }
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
  if (tabs.value) {
    // The shape lives in CSS (unlayered, so it beats the button's own rounding);
    // per-item colour is deliberately dropped — a tab is a shape, not a state colour.
    return isSelected(item) ? 'chrome-tab-sub chrome-tab-sub--active' : 'chrome-tab-sub'
  }
  if (!isSelected(item)) return ''
  const ring = SELECTED_RING[item.color ?? 'primary'] ?? 'ring-primary/50'
  return `bg-elevated ring-1 ring-inset ${ring}`
}

// Fill + icon tabs: show labels when each tab's equal share fits the natural
// label width; otherwise icon-only with tooltips. Driven by the row's live width
// (panel resize, window resize) via ResizeObserver + a hidden mirror row.
const rootEl = ref<HTMLElement | null>(null)
const mirrorEl = ref<HTMLElement | null>(null)
const iconOnly = ref(true)

const responsiveIcons = computed(
  () => props.fill && props.items.some(item => item.icon)
)

function measureLabels() {
  if (!responsiveIcons.value) return
  const root = rootEl.value
  const mirror = mirrorEl.value
  if (!root || !mirror) return

  const iconItems = props.items.filter(item => item.icon)
  const n = iconItems.length
  if (!n) return

  const containerW = root.clientWidth
  if (containerW <= 0) return

  const gap = parseFloat(getComputedStyle(root).columnGap)
  const gapW = Number.isNaN(gap) ? 4 : gap
  const slotW = (containerW - (n - 1) * gapW) / n

  const children = Array.from(mirror.children) as HTMLElement[]
  const allFit = children.length === n
    && children.every(child => Math.ceil(child.getBoundingClientRect().width) <= slotW)

  iconOnly.value = !allFit
}

let observer: ResizeObserver | null = null

onMounted(() => {
  measureLabels()
  if (import.meta.client && typeof ResizeObserver !== 'undefined' && rootEl.value) {
    observer = new ResizeObserver(() => measureLabels())
    observer.observe(rootEl.value)
  }
  if (import.meta.client && 'fonts' in document) {
    document.fonts.ready.then(() => measureLabels()).catch(() => {})
  }
})

watch(() => [props.items, props.size] as const, () => nextTick(measureLabels), { deep: true })

onBeforeUnmount(() => {
  observer?.disconnect()
  observer = null
})
</script>

<template>
  <div
    ref="rootEl"
    class="relative flex gap-1"
    :class="[
      fill ? 'w-full min-w-0' : '',
      tabs ? 'items-end overflow-visible' : 'items-center'
    ]"
  >
    <template v-for="(item, i) in items" :key="i">
      <UiTabSubShell
        v-if="tabs && fill && item.icon"
        :active="isSelected(item)"
        class="min-w-0 flex-1 basis-0"
      >
        <UTooltip
          v-if="iconOnly"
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
        <UTooltip
          v-if="iconOnly"
          :text="item.label"
          class="min-w-0 flex-1 basis-0"
        >
          <UChip
            v-if="item.chip"
            :show="!!item.chip.show"
            :color="item.chip.color ?? 'error'"
            size="sm"
            :inset="true"
            class="w-full"
          >
            <UButton
              :size="size"
              variant="ghost"
              color="neutral"
              :icon="item.icon"
              square
              block
              class="w-full justify-center"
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
            class="w-full justify-center"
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
          class="min-w-0 flex-1 basis-0"
        >
          <UButton
            :size="size"
            variant="ghost"
            color="neutral"
            :icon="item.icon"
            :label="item.label"
            class="w-full justify-center overflow-hidden"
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
          class="min-w-0 flex-1 basis-0 justify-center overflow-hidden"
          :class="selectedClass(item)"
          :ui="{ label: 'truncate' }"
          :aria-label="item.label"
          @click="emit('update:modelValue', item.value)"
        />
      </template>
      <UiTabSubShell
        v-else-if="tabs"
        :active="isSelected(item)"
        :class="fill ? 'min-w-0 flex-1 basis-0' : ''"
      >
        <UButton
          :size="size"
          variant="ghost"
          color="neutral"
          :icon="item.icon"
          :label="item.label"
          class="h-full w-full justify-center overflow-hidden"
          :class="[fill ? 'min-w-0' : '', selectedClass(item)]"
          :ui="fill ? { label: 'truncate' } : undefined"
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

    <!-- Hidden mirror: natural icon+label widths for the fit decision. -->
    <div
      v-if="responsiveIcons"
      ref="mirrorEl"
      aria-hidden="true"
      class="pointer-events-none invisible absolute left-0 top-0 flex items-center gap-1 whitespace-nowrap"
    >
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
</template>

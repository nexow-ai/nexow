<script setup lang="ts">
// Discover's one filter row: an active #hashtag (dismissible), the Only widgets
// switch, then every widget category as a hue-coded chip. One line that scrolls
// sideways (a vertical wheel scrolls it too). Every chip is a toggle — pressing the
// active one lifts it — and picking a category implies widgets, so the switch shows
// on (and can't be turned off) while one is picked.
//
// `categories: false` (the community panel's Discover tab) leaves the category list out:
// there, categories are picked in Search, which hands Discover a filtered feed. The ACTIVE
// category still shows — one pressed chip, tap to lift it — so a narrowed feed always says
// why it is narrowed and how to undo it.
//
// `widgets: false` leaves the switch out too. The community panel puts it in its toolbar
// row instead. With nothing left to draw (no hashtag, no category) the rail is not drawn.
//
// Presentation only: the host owns the filter (v-model) and the reloading.
import { WIDGET_CATEGORIES, type WidgetCategory } from '~/codegen/metaContract'
import type { FeedFilter } from '~/utils/community/feedFilter'

const filter = defineModel<FeedFilter>({ required: true })

const props = withDefaults(defineProps<{
  /** The hashtag the feed is narrowed to, shown first with an ✕. */
  tag?: string | null
  /** Offer every widget category as a chip (false: only the active one, to lift it). */
  categories?: boolean
  /** Draw the Only widgets switch (false: the host shows it elsewhere). */
  widgets?: boolean
}>(), { tag: null, categories: true, widgets: true })

/** The chips to draw: all of them, or — without the list — just the one in force. */
const categoryChips = computed<WidgetCategory[]>(() =>
  props.categories ? [...WIDGET_CATEGORIES] : (filter.value.category ? [filter.value.category] : [])
)

/** Drawn only with something in it: the switch, a hashtag or a category chip. */
const visible = computed(() => props.widgets || !!props.tag || categoryChips.value.length > 0)

const emit = defineEmits<{ 'clear-tag': [] }>()

const { t } = useI18n({ useScope: 'global' })

function toggleCategory(slug: WidgetCategory) {
  filter.value = filter.value.category === slug
    ? { widgetsOnly: filter.value.widgetsOnly, category: null }
    : { widgetsOnly: filter.value.widgetsOnly, category: slug }
}

// ---- Rail scrolling: a vertical wheel scrolls it sideways; edges fade when more
// is hidden behind them. ----------------------------------------------------------
const rail = ref<HTMLElement | null>(null)
const fadeStart = ref(false)
const fadeEnd = ref(false)

function updateFades() {
  const el = rail.value
  if (!el) return
  fadeStart.value = el.scrollLeft > 4
  fadeEnd.value = el.scrollLeft + el.clientWidth < el.scrollWidth - 4
}

function onWheel(event: WheelEvent) {
  const el = rail.value
  if (!el || Math.abs(event.deltaY) <= Math.abs(event.deltaX)) return
  if (el.scrollWidth <= el.clientWidth) return
  event.preventDefault()
  el.scrollLeft += event.deltaY
}

// The rail comes and goes with `visible`, so watch the element rather than mount once.
let resizeObserver: ResizeObserver | null = null
watch(rail, (el) => {
  resizeObserver?.disconnect()
  resizeObserver = null
  if (!el) return
  updateFades()
  if (typeof ResizeObserver !== 'undefined') {
    resizeObserver = new ResizeObserver(updateFades)
    resizeObserver.observe(el)
  }
}, { flush: 'post' })
onBeforeUnmount(() => resizeObserver?.disconnect())
</script>

<template>
  <div v-if="visible" class="feed-filter-rail relative shrink-0" :class="{ 'fade-start': fadeStart, 'fade-end': fadeEnd }">
    <div
      ref="rail"
      class="rail-scroller flex items-center gap-1.5 overflow-x-auto px-3 pb-2"
      role="group"
      :aria-label="t('community.filters.label')"
      @scroll.passive="updateFades"
      @wheel="onWheel"
    >
      <button
        v-if="props.tag"
        type="button"
        class="flex h-7 shrink-0 items-center gap-1 rounded-full bg-primary/12 pl-2.5 pr-1.5 text-[11px] font-semibold text-primary ring-1 ring-inset ring-primary/40 transition-colors hover:bg-primary/20"
        :aria-label="t('community.filters.clearTag', { tag: props.tag })"
        data-testid="feed-filter-tag"
        @click="emit('clear-tag')"
      >
        <span class="max-w-32 truncate">#{{ props.tag }}</span>
        <UIcon name="i-lucide-x" class="size-3" />
      </button>

      <CommunityFeedWidgetsSwitch v-if="props.widgets" v-model="filter" class="h-7" />

      <span v-if="props.widgets && categoryChips.length" class="h-4 w-px shrink-0 bg-border" aria-hidden="true" />

      <WidgetsCategoryChip
        v-for="slug in categoryChips"
        :key="slug"
        :category="slug"
        :pressed="filter.category === slug"
        :data-testid="`feed-filter-category-${slug}`"
        @click="toggleCategory(slug)"
      />
    </div>
  </div>
</template>

<style scoped>
.rail-scroller {
  scrollbar-width: none;
}

.rail-scroller::-webkit-scrollbar {
  display: none;
}

/* Soft fades on whichever edge has more behind it. */
.feed-filter-rail.fade-start .rail-scroller {
  mask-image: linear-gradient(to right, transparent, black 1.5rem);
}

.feed-filter-rail.fade-end .rail-scroller {
  mask-image: linear-gradient(to left, transparent, black 1.5rem);
}

/* Quiet at rest: a dozen chips each in its own hue, every one boxed, made the
   rail the loudest thing on the page. Here only the picked chip takes colour;
   the rest are plain labels with a grey icon until hovered. */
.rail-scroller :deep(.category-chip:not(.is-pressed)) {
  background: transparent;
  box-shadow: none;
}

.rail-scroller :deep(.category-chip:not(.is-pressed):hover) {
  background: color-mix(in oklch, var(--ui-bg-elevated) 80%, transparent);
}

.rail-scroller :deep(.category-chip:not(.is-pressed) .category-chip-icon) {
  color: var(--ui-text-dimmed);
  transition: color 0.15s ease;
}

.rail-scroller :deep(.category-chip:not(.is-pressed):hover .category-chip-icon) {
  color: var(--chip);
}

.feed-filter-rail.fade-start.fade-end .rail-scroller {
  mask-image: linear-gradient(to right, transparent, black 1.5rem, black calc(100% - 1.5rem), transparent);
}
</style>

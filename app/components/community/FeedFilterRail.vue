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
// Presentation only: the host owns the filter (v-model) and the reloading.
import { WIDGET_CATEGORIES, type WidgetCategory } from '~/codegen/metaContract'
import { showsWidgetsOnly, type FeedFilter } from '~/utils/community/feedFilter'

const filter = defineModel<FeedFilter>({ required: true })

const props = withDefaults(defineProps<{
  /** The hashtag the feed is narrowed to, shown first with an ✕. */
  tag?: string | null
  /** Offer every widget category as a chip (false: only the active one, to lift it). */
  categories?: boolean
}>(), { tag: null, categories: true })

/** The chips to draw: all of them, or — without the list — just the one in force. */
const categoryChips = computed<WidgetCategory[]>(() =>
  props.categories ? [...WIDGET_CATEGORIES] : (filter.value.category ? [filter.value.category] : [])
)

const emit = defineEmits<{ 'clear-tag': [] }>()

const { t } = useI18n({ useScope: 'global' })

const widgetsOn = computed(() => showsWidgetsOnly(filter.value))

function toggleWidgets() {
  // With a category picked the switch is implied; lifting it lifts the category too.
  if (filter.value.category) {
    filter.value = { widgetsOnly: false, category: null }
    return
  }
  filter.value = { widgetsOnly: !filter.value.widgetsOnly, category: null }
}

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

let resizeObserver: ResizeObserver | null = null
onMounted(() => {
  updateFades()
  if (typeof ResizeObserver !== 'undefined' && rail.value) {
    resizeObserver = new ResizeObserver(updateFades)
    resizeObserver.observe(rail.value)
  }
})
onBeforeUnmount(() => resizeObserver?.disconnect())
</script>

<template>
  <div class="feed-filter-rail relative shrink-0" :class="{ 'fade-start': fadeStart, 'fade-end': fadeEnd }">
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

      <button
        type="button"
        class="widgets-switch flex h-7 shrink-0 items-center gap-1.5 rounded-full pl-1 pr-2.5 text-[11px] font-semibold transition-colors"
        :class="widgetsOn ? 'is-on' : ''"
        role="switch"
        :aria-checked="widgetsOn"
        data-testid="feed-filter-widgets"
        @click="toggleWidgets"
      >
        <span class="widgets-switch-track" aria-hidden="true">
          <span class="widgets-switch-thumb" />
        </span>
        <UIcon name="i-lucide-box" class="size-3.5" />
        {{ t('community.filters.onlyWidgets') }}
      </button>

      <span v-if="categoryChips.length" class="h-4 w-px shrink-0 bg-border" aria-hidden="true" />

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

.feed-filter-rail.fade-start.fade-end .rail-scroller {
  mask-image: linear-gradient(to right, transparent, black 1.5rem, black calc(100% - 1.5rem), transparent);
}

.widgets-switch {
  color: var(--ui-text-muted);
  background: color-mix(in oklch, var(--ui-bg-elevated) 55%, transparent);
  box-shadow: inset 0 0 0 1px var(--ui-border);
}

.widgets-switch:hover {
  color: var(--ui-text-highlighted);
}

.widgets-switch.is-on {
  color: var(--ui-primary);
  background: color-mix(in oklch, var(--ui-primary) 12%, var(--ui-bg));
  box-shadow: inset 0 0 0 1px color-mix(in oklch, var(--ui-primary) 50%, transparent);
}

.widgets-switch:focus-visible {
  outline: 2px solid color-mix(in oklch, var(--ui-primary) 60%, transparent);
  outline-offset: 1px;
}

.widgets-switch-track {
  position: relative;
  display: inline-block;
  width: 1.6rem;
  height: 1rem;
  border-radius: 9999px;
  background: var(--ui-bg-accented);
  transition: background-color 0.18s ease;
}

.widgets-switch-thumb {
  position: absolute;
  top: 0.125rem;
  left: 0.125rem;
  width: 0.75rem;
  height: 0.75rem;
  border-radius: 9999px;
  background: var(--ui-bg);
  box-shadow: 0 1px 2px rgb(0 0 0 / 0.25);
  transition: transform 0.2s cubic-bezier(0.34, 1.3, 0.64, 1);
}

.widgets-switch.is-on .widgets-switch-track {
  background: var(--ui-primary);
}

.widgets-switch.is-on .widgets-switch-thumb {
  transform: translateX(0.6rem);
}

@media (prefers-reduced-motion: reduce) {
  .widgets-switch-track,
  .widgets-switch-thumb {
    transition: none;
  }
}
</style>

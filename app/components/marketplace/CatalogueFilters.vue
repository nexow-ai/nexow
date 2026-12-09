<script setup lang="ts">
// The Marketplace's filter deck: everything that narrows the widget shelf, ON
// SCREEN rather than behind a dropdown or a fold.
//
//   row 1   search · the Popular / New switch · Free / Paid · "Works with…" ·
//           clear-all (only when something is on)
//   row 2   every category as a quiet chip — grey until one is picked
//   row 3   "Works with" — the connectors widgets on the shelf actually use, with
//           their logos and counts. Folded behind its row-1 button: a long rail of
//           logos on screen at all times was the loudest thing on the shelf.
//
// Rows 2 and 3 are RAILS: one line that scrolls sideways (a vertical wheel scrolls
// it too) with soft fades on whichever edge has more behind it. Every chip is a
// toggle — pressing the active one again lifts it — so there is no "All" chip to
// hunt for; the clear-all button is the way out of everything at once.
//
// The deck is presentation only. The catalogue owns the values (v-model) and the
// fetching; this component never talks to the server.
import { WIDGET_CATEGORIES } from '~/codegen/metaContract'
import { CATEGORY_STYLE } from '~/widgets/categoryStyle'
import { loadConnectionLogos } from '~/connections/logoAssets'

export interface ConnectorFacet {
  /** The connector id stored on listings (`binance`, `alpaca`, …). */
  value: string
  /** Display name. */
  label: string
  /** How many listings on the shelf use it. */
  count: number
}

const query = defineModel<string>('query', { required: true })
// Sort, price and connector belong to the widget shelf. A shelf with none of them
// (`plain` — the Templates tab) leaves them unbound.
const sort = defineModel<'installs' | 'recent'>('sort', { default: 'installs' })
const price = defineModel<'free' | 'paid' | null>('price', { default: null })
const category = defineModel<string | null>('category', { required: true })
const connector = defineModel<string | null>('connector', { default: null })

/** A chip of the category rail. `hue` is an OKLCH hue (`--chip-hue`). */
export interface FilterCategory {
  slug: string
  label: string
  icon: string
  hue: number
}

const props = withDefaults(
  defineProps<{
    connectors?: ConnectorFacet[]
    /** The category rail's chips. Defaults to the widget categories. */
    categoryItems?: FilterCategory[]
    /** Search and categories only: no Popular / New switch, no Free / Paid chips. */
    plain?: boolean
    /** The search box's placeholder, when the shelf is not the widget catalogue. */
    searchPlaceholder?: string
  }>(),
  { connectors: () => [], categoryItems: undefined, plain: false, searchPlaceholder: undefined }
)

const emit = defineEmits<{ clear: [] }>()

const { t } = useI18n({ useScope: 'global' })

// ---- What is on --------------------------------------------------------------

/** Filters narrowing the shelf. Sort is an ordering, not a filter, so it is not
 *  counted and clear-all leaves it alone. */
const activeCount = computed(
  () =>
    (query.value.trim() ? 1 : 0) +
    (price.value ? 1 : 0) +
    (category.value ? 1 : 0) +
    (connector.value ? 1 : 0)
)

// ---- Sort switch ---------------------------------------------------------------

const sortItems = computed(() => [
  { value: 'installs' as const, label: t('marketplace.filters.popular'), icon: 'i-lucide-flame' },
  { value: 'recent' as const, label: t('marketplace.filters.newest'), icon: 'i-lucide-sparkles' }
])

// ---- Quick filters ---------------------------------------------------------------

const categories = computed<FilterCategory[]>(() =>
  props.categoryItems ?? WIDGET_CATEGORIES.map((slug) => ({
    slug,
    label: t(`widget.categories.${slug}`, slug),
    icon: CATEGORY_STYLE[slug].icon,
    hue: CATEGORY_STYLE[slug].hue
  }))
)

const priceItems = computed(() => [
  { value: 'free' as const, label: t('marketplace.free'), icon: 'i-lucide-gift', hue: 150 },
  { value: 'paid' as const, label: t('marketplace.priceOnlyPaid'), icon: 'i-lucide-coins', hue: 80 }
])

const hueStyle = (hue: number) => ({ '--chip-hue': String(hue) })

function togglePrice(value: 'free' | 'paid') {
  price.value = price.value === value ? null : value
}
function toggleCategory(slug: string) {
  category.value = category.value === slug ? null : slug
}
function toggleConnector(value: string) {
  connector.value = connector.value === value ? null : value
}

// The connector rail is folded until asked for; a chosen connector names itself on
// the button, so the filter in force is never hidden.
const connectorsOpen = ref(false)
const connectorLabel = computed(() =>
  props.connectors.find((c) => c.value === connector.value)?.label ?? null
)

// ---- Connector logos -------------------------------------------------------------

// The venue list is a heavy JSON, so it loads only once there is a connector rail
// to dress — and a chip with no logo falls back to its initial, never a broken image.
const logos = ref<Record<string, { url: string; fit: 'cover' | 'contain' }>>({})
watch(
  () => props.connectors.length,
  async (n) => {
    if (!n || Object.keys(logos.value).length) return
    try {
      const all = await loadConnectionLogos()
      logos.value = Object.fromEntries(all.map((l) => [l.id, { url: l.url, fit: l.fit }]))
    } catch {
      // Initials stand in.
    }
  },
  { immediate: true }
)

// ---- Rails ---------------------------------------------------------------------

/** Fades follow the scroll position: the edge with more behind it fades out, the
 *  edge you are flush against stays crisp — so a fade always MEANS "keep going". */
function updateFades(el: HTMLElement) {
  const max = el.scrollWidth - el.clientWidth
  el.dataset.fadeStart = el.scrollLeft > 2 ? 'true' : 'false'
  el.dataset.fadeEnd = el.scrollLeft < max - 2 ? 'true' : 'false'
}

function onRailScroll(event: Event) {
  updateFades(event.currentTarget as HTMLElement)
}

/** A mouse wheel has no sideways axis; on a rail, vertical wheel means sideways. */
function onRailWheel(event: WheelEvent) {
  const el = event.currentTarget as HTMLElement
  if (el.scrollWidth <= el.clientWidth) return
  if (Math.abs(event.deltaX) >= Math.abs(event.deltaY)) return
  event.preventDefault()
  el.scrollLeft += event.deltaY
}

// Plain refs, not useTemplateRef: the latter breaks mountSuspended in the suite.
const quickRail = ref<HTMLElement | null>(null)
const connectorRail = ref<HTMLElement | null>(null)

function refreshFades() {
  if (quickRail.value) updateFades(quickRail.value)
  if (connectorRail.value) updateFades(connectorRail.value)
}

// Width changes (a panel drag) and new connector chips both move the overflow.
let observer: ResizeObserver | null = null
onMounted(() => {
  refreshFades()
  if (typeof ResizeObserver === 'undefined') return
  observer = new ResizeObserver(refreshFades)
  if (quickRail.value) observer.observe(quickRail.value)
  if (connectorRail.value) observer.observe(connectorRail.value)
})
watch(
  () => props.connectors,
  async () => {
    await nextTick()
    if (connectorRail.value && observer) observer.observe(connectorRail.value)
    refreshFades()
  }
)
onBeforeUnmount(() => {
  observer?.disconnect()
  observer = null
})
</script>

<template>
  <div class="filter-deck flex shrink-0 flex-col gap-1.5 pb-2">
    <!-- Row 1: search, sort, clear. -->
    <div class="flex items-center gap-1.5">
      <UInput
        v-model="query"
        icon="i-lucide-search"
        size="sm"
        class="min-w-28 flex-1"
        :placeholder="props.searchPlaceholder ?? t('marketplace.filters.search')"
        :ui="{ trailing: 'pe-1' }"
      >
        <template v-if="query" #trailing>
          <UButton
            icon="i-lucide-x"
            color="neutral"
            variant="link"
            size="xs"
            :aria-label="t('marketplace.filters.clearSearch')"
            @click="query = ''"
          />
        </template>
      </UInput>

      <!-- Popular / New: a two-position switch with a sliding thumb. -->
      <div
        v-if="!props.plain"
        class="sort-switch"
        role="radiogroup"
        :aria-label="t('marketplace.sortLabel')"
        :data-side="sort === 'recent' ? 'end' : 'start'"
      >
        <span class="sort-thumb" aria-hidden="true" />
        <button
          v-for="item in sortItems"
          :key="item.value"
          type="button"
          role="radio"
          class="sort-option"
          :aria-checked="sort === item.value"
          :aria-label="item.label"
          :title="item.label"
          @click="sort = item.value"
        >
          <UIcon :name="item.icon" class="size-3.5 shrink-0" />
          <span class="sort-option-label">{{ item.label }}</span>
        </button>
      </div>

      <div v-if="!props.plain" class="price-group" role="group" :aria-label="t('marketplace.filters.priceLabel')">
        <button
          v-for="item in priceItems"
          :key="item.value"
          type="button"
          class="price-option"
          :aria-pressed="price === item.value"
          @click="togglePrice(item.value)"
        >
          {{ item.label }}
        </button>
      </div>

      <button
        v-if="props.connectors.length"
        type="button"
        class="works-with-toggle"
        :class="{ 'works-with-toggle--on': !!connector }"
        :aria-expanded="connectorsOpen"
        data-testid="works-with-toggle"
        @click="connectorsOpen = !connectorsOpen"
      >
        <UIcon name="i-lucide-plug-zap" class="size-3.5 shrink-0" />
        <span class="works-with-label truncate">{{ connectorLabel ?? t('marketplace.filters.worksWith') }}</span>
        <UIcon name="i-lucide-chevron-down" class="size-3 shrink-0 transition-transform" :class="connectorsOpen ? 'rotate-180' : ''" />
      </button>

      <UTooltip v-if="activeCount" :text="t('marketplace.empty.clear')">
          <button
            type="button"
            class="clear-all"
            :aria-label="t('marketplace.empty.clear')"
            @click="emit('clear')"
          >
            <UIcon name="i-lucide-filter-x" class="size-3.5" />
            <span class="clear-all-count tabular-nums">{{ activeCount }}</span>
          </button>
      </UTooltip>
    </div>

    <!-- Row 2: price, then categories — one sideways rail. -->
    <div
      ref="quickRail"
      class="filter-rail"
      role="group"
      :aria-label="t('marketplace.categoriesLabel')"
      @scroll.passive="onRailScroll"
      @wheel="onRailWheel"
    >
      <button
        v-for="c in categories"
        :key="c.slug"
        type="button"
        class="filter-chip"
        :style="hueStyle(c.hue)"
        :aria-pressed="category === c.slug"
        @click="toggleCategory(c.slug)"
      >
        <UIcon :name="c.icon" class="filter-chip-icon size-3.5" />
        {{ c.label }}
      </button>
    </div>

    <!-- Row 3: the connectors widgets on this shelf actually need. -->
    <div
      v-if="props.connectors.length && connectorsOpen"
      ref="connectorRail"
      class="filter-rail"
      role="group"
      :aria-label="t('marketplace.filters.worksWith')"
      @scroll.passive="onRailScroll"
      @wheel="onRailWheel"
    >
      <button
        v-for="c in props.connectors"
        :key="c.value"
        type="button"
        class="connector-chip"
        :aria-pressed="connector === c.value"
        @click="toggleConnector(c.value)"
      >
        <span class="connector-logo" aria-hidden="true">
          <img
            v-if="logos[c.value]"
            :src="logos[c.value]!.url"
            alt=""
            loading="lazy"
            :class="logos[c.value]!.fit === 'cover' ? 'object-cover' : 'object-contain p-px'"
          >
          <span v-else>{{ c.label.charAt(0).toUpperCase() }}</span>
        </span>
        <span class="truncate">{{ c.label }}</span>
        <span class="connector-count tabular-nums">{{ c.count }}</span>
      </button>
    </div>
  </div>
</template>

<style scoped>
/* The deck answers to its OWN width — a side panel the user drags — not the
   viewport's. */
.filter-deck {
  container-type: inline-size;
}

/* ---- Sort switch ------------------------------------------------------------ */
.sort-switch {
  position: relative;
  display: grid;
  grid-template-columns: 1fr 1fr;
  flex-shrink: 0;
  height: 2rem;
  padding: 2px;
  border-radius: 9999px;
  background: color-mix(in oklch, var(--ui-bg-elevated) 70%, transparent);
  box-shadow: inset 0 0 0 1px var(--ui-border);
}

.sort-thumb {
  position: absolute;
  inset: 2px auto 2px 2px;
  width: calc(50% - 2px);
  border-radius: 9999px;
  background: var(--ui-bg);
  box-shadow:
    0 1px 2px color-mix(in oklch, var(--ui-text) 12%, transparent),
    inset 0 0 0 1px color-mix(in oklch, var(--ui-primary) 35%, transparent);
  transition: transform 0.28s cubic-bezier(0.22, 1, 0.36, 1);
}

.sort-switch[data-side='end'] .sort-thumb {
  transform: translateX(100%);
}

.sort-option {
  position: relative;
  z-index: 1;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 0.25rem;
  padding: 0 0.6rem;
  border-radius: 9999px;
  font-size: 11px;
  font-weight: 600;
  white-space: nowrap;
  color: var(--ui-text-muted);
  transition: color 0.18s ease;
}

.sort-option:hover {
  color: var(--ui-text-highlighted);
}

.sort-option[aria-checked='true'] {
  color: var(--ui-primary);
}

/* Narrow panel: the switch drops its words (icons + tooltips stay) so the search
   box keeps room to type in. */
@container (max-width: 340px) {
  .sort-option {
    padding: 0 0.55rem;
  }

  .sort-option-label {
    display: none;
  }
}

/* ---- Clear all ------------------------------------------------------------- */
.clear-all {
  display: inline-flex;
  flex-shrink: 0;
  align-items: center;
  gap: 0.2rem;
  height: 2rem;
  padding: 0 0.55rem;
  border-radius: 9999px;
  font-size: 11px;
  font-weight: 600;
  color: var(--ui-primary);
  background: color-mix(in oklch, var(--ui-primary) 12%, transparent);
  box-shadow: inset 0 0 0 1px color-mix(in oklch, var(--ui-primary) 30%, transparent);
  transition: background 0.15s ease;
}

.clear-all:hover {
  background: color-mix(in oklch, var(--ui-primary) 20%, transparent);
}

/* Pops in when the first filter goes on (it only exists while one is on). */
.clear-all {
  animation: clear-pop 0.22s cubic-bezier(0.22, 1, 0.36, 1);
}

@keyframes clear-pop {
  from {
    opacity: 0;
    transform: scale(0.8);
  }
}

/* ---- Rails ----------------------------------------------------------------- */
.filter-rail {
  display: flex;
  align-items: center;
  gap: 0.375rem;
  overflow-x: auto;
  overscroll-behavior-x: contain;
  scrollbar-width: none;
  padding: 2px 1px;
  --fade-start: 0px;
  --fade-end: 0px;
  mask-image: linear-gradient(
    to right,
    transparent 0,
    #000 var(--fade-start),
    #000 calc(100% - var(--fade-end)),
    transparent 100%
  );
}

.filter-rail::-webkit-scrollbar {
  display: none;
}

.filter-rail[data-fade-start='true'] {
  --fade-start: 1.5rem;
}

.filter-rail[data-fade-end='true'] {
  --fade-end: 1.5rem;
}

.filter-rail-divider {
  height: 1rem;
  width: 1px;
  flex-shrink: 0;
  background: var(--ui-border);
}

/* In the left column of a wide panel (panel-page-split): the chips wrap instead of
 * scrolling sideways, and the divider becomes a line break between the groups. */
.panel-wide .panel-page-split .filter-rail {
  flex-wrap: wrap;
  overflow-x: visible;
  mask-image: none;
}

.panel-wide .panel-page-split .filter-rail-divider {
  flex-basis: 100%;
  height: 0;
}

.filter-rail-label {
  display: inline-flex;
  flex-shrink: 0;
  align-items: center;
  gap: 0.25rem;
  padding-right: 0.125rem;
  font-size: 10px;
  font-weight: 600;
  text-transform: uppercase;
  letter-spacing: 0.04em;
  color: var(--ui-text-dimmed);
}

/* ---- Category / price chips --------------------------------------------------
   One hue per chip (--chip-hue). Resting: the icon carries the colour, the label
   stays quiet. Pressed: the whole chip takes the hue — tinted fill, ring and a
   soft halo — mixed with the theme's own text so it holds in light and dark. */
/* Quiet at rest: no box, a grey icon; the hue arrives on hover and when picked. */
.filter-chip {
  --chip: oklch(0.7 0.16 var(--chip-hue, 250));
  display: inline-flex;
  flex-shrink: 0;
  align-items: center;
  gap: 0.3rem;
  height: 1.75rem;
  padding: 0 0.65rem 0 0.5rem;
  border-radius: 9999px;
  font-size: 11px;
  font-weight: 500;
  white-space: nowrap;
  color: var(--ui-text-muted);
  background: transparent;
  transition:
    color 0.15s ease,
    background 0.15s ease,
    box-shadow 0.2s ease,
    transform 0.12s ease;
}

.filter-chip:hover {
  color: var(--ui-text-highlighted);
  background: color-mix(in oklch, var(--chip) 8%, var(--ui-bg-elevated));
}

.filter-chip:active,
.connector-chip:active {
  transform: scale(0.96);
}

.filter-chip-icon {
  flex-shrink: 0;
  color: var(--ui-text-dimmed);
  transition: color 0.15s ease;
}

.filter-chip:hover .filter-chip-icon,
.filter-chip[aria-pressed='true'] .filter-chip-icon {
  color: var(--chip);
}

/* ---- Free / Paid and Works with ------------------------------------------------ */
.price-group {
  display: inline-flex;
  flex-shrink: 0;
  height: 2rem;
  padding: 2px;
  gap: 2px;
  border-radius: 9999px;
  background: color-mix(in oklch, var(--ui-bg-elevated) 70%, transparent);
  box-shadow: inset 0 0 0 1px var(--ui-border);
}

.price-option {
  padding: 0 0.6rem;
  border-radius: 9999px;
  font-size: 11px;
  font-weight: 600;
  white-space: nowrap;
  color: var(--ui-text-muted);
  transition: color 0.15s ease, background 0.15s ease;
}

.price-option:hover {
  color: var(--ui-text-highlighted);
}

.price-option[aria-pressed='true'] {
  color: var(--ui-primary);
  background: var(--ui-bg);
  box-shadow:
    0 1px 2px color-mix(in oklch, var(--ui-text) 12%, transparent),
    inset 0 0 0 1px color-mix(in oklch, var(--ui-primary) 35%, transparent);
}

.works-with-toggle {
  display: inline-flex;
  min-width: 0;
  max-width: 12rem;
  flex-shrink: 1;
  align-items: center;
  gap: 0.3rem;
  height: 2rem;
  padding: 0 0.65rem;
  border-radius: 9999px;
  font-size: 11px;
  font-weight: 600;
  color: var(--ui-text-muted);
  background: color-mix(in oklch, var(--ui-bg-elevated) 70%, transparent);
  box-shadow: inset 0 0 0 1px var(--ui-border);
  transition: color 0.15s ease, box-shadow 0.15s ease;
}

.works-with-toggle:hover,
.works-with-toggle[aria-expanded='true'] {
  color: var(--ui-text-highlighted);
}

.works-with-toggle--on {
  color: var(--ui-primary);
  box-shadow: inset 0 0 0 1px color-mix(in oklch, var(--ui-primary) 45%, transparent);
}

@container (max-width: 420px) {
  .works-with-label {
    display: none;
  }
}

.filter-chip[aria-pressed='true'] {
  font-weight: 600;
  color: color-mix(in oklch, var(--chip) 62%, var(--ui-text-highlighted));
  background: color-mix(in oklch, var(--chip) 16%, var(--ui-bg));
  box-shadow:
    inset 0 0 0 1px color-mix(in oklch, var(--chip) 55%, transparent),
    0 0 0 3px color-mix(in oklch, var(--chip) 12%, transparent);
}

/* ---- Connector chips ----------------------------------------------------------- */
.connector-chip {
  display: inline-flex;
  flex-shrink: 0;
  align-items: center;
  gap: 0.35rem;
  max-width: 11rem;
  height: 1.75rem;
  padding: 0 0.5rem 0 0.2rem;
  border-radius: 9999px;
  font-size: 11px;
  font-weight: 500;
  white-space: nowrap;
  color: var(--ui-text-muted);
  background: color-mix(in oklch, var(--ui-bg-elevated) 55%, transparent);
  box-shadow: inset 0 0 0 1px var(--ui-border);
  transition:
    color 0.15s ease,
    background 0.15s ease,
    box-shadow 0.2s ease,
    transform 0.12s ease;
}

.connector-chip:hover {
  color: var(--ui-text-highlighted);
  background: var(--ui-bg-elevated);
}

.connector-chip[aria-pressed='true'] {
  font-weight: 600;
  color: var(--ui-text-highlighted);
  background: color-mix(in oklch, var(--ui-primary) 12%, var(--ui-bg));
  box-shadow:
    inset 0 0 0 1px color-mix(in oklch, var(--ui-primary) 50%, transparent),
    0 0 0 3px color-mix(in oklch, var(--ui-primary) 10%, transparent);
}

/* Logos are drawn for every background imaginable; a white disc gives all of them
   the same stage. */
.connector-logo {
  display: inline-flex;
  flex-shrink: 0;
  align-items: center;
  justify-content: center;
  overflow: hidden;
  width: 1.25rem;
  height: 1.25rem;
  border-radius: 9999px;
  background: #fff;
  box-shadow: 0 0 0 1px color-mix(in oklch, var(--ui-text) 10%, transparent);
  font-size: 10px;
  font-weight: 700;
  color: #334155;
}

.connector-logo img {
  width: 100%;
  height: 100%;
}

.connector-count {
  flex-shrink: 0;
  border-radius: 9999px;
  padding: 0 0.3rem;
  font-size: 10px;
  color: var(--ui-text-dimmed);
  background: color-mix(in oklch, var(--ui-bg-elevated) 80%, transparent);
}

.connector-chip[aria-pressed='true'] .connector-count {
  color: var(--ui-primary);
  background: color-mix(in oklch, var(--ui-primary) 14%, transparent);
}

@media (prefers-reduced-motion: reduce) {
  .sort-thumb,
  .filter-chip,
  .connector-chip {
    transition: none;
  }

  .clear-all {
    animation: none;
  }
}
</style>

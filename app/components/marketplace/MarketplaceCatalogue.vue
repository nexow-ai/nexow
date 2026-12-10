<script setup lang="ts">
// The body of the Marketplace panel: a browsable catalogue of the WIDGETS the
// community publishes, narrowed by the filter deck above the grid (search, Popular /
// New, Free / Paid, colour-coded categories and a "Works with" connector rail — see
// MarketplaceCatalogueFilters). Seller/buyer ledgers live in the panel's Store view
// (MarketplaceMyListings).
//
// WIDGETS ONLY (2026-11-02). The catalogue used to be six shelves behind a kind tab
// bar — widgets, screens, workspaces, bots, agents, themes. The other kinds still
// exist in the data model (old listings, the ledger, the listing page all read
// them), but the shelf shows widgets and nothing else, so there is no tab bar and no
// "try another shelf" suggestion on an empty view.
//
// SHOWCASE FIRST (2026-12-09). With nothing typed or picked, the catalogue opens on
// titled rows — most installed, new, for you (a connector you have), works with the
// shelf's top connector, and its two busiest categories — 8 cards each with "See
// all". The full grid is what "See all", a search or a filter leads to. A flat grid
// of every widget, each running, was the whole page before: loud, and no hierarchy.
//
// It is a UNIFORM GRID, not a list: every card is the same PHONE-SHAPED tile (9:16) the
// Discover mosaic and Rooms use, filled edge to edge by the widget's picture (or the
// author's cover shot, or the widget itself running) with its details on frosted glass.
// Column count follows the panel's own width; see MarketplaceAssetCard for what each
// card shows.
//
// Data comes from browse_marketplace_assets, which returns ONE card per creator per
// lineage (their latest version) — so an author's update replaces their card while
// somebody else's remake stands beside it — and every card carries its provenance:
// version, remake credit, and a History button onto the whole lineage.
//
// The numbers on a card are LIVE (useMarketplaceLive): an install or a fork
// anywhere in the marketplace moves them while the shelf is open.
//
// PRICED cards look different on purpose. Their preview is the one the server sends
// for someone who hasn't bought: a widget's code, an agent's instructions, a bot's
// parameters and a theme's look are the product, so the card shows the pitch and a
// Buy button, and the code arrives only after a settled payment. `owned` is the
// server's answer, so an author browsing their own listing sees Add, not Buy.
import { whenIdle } from '~/utils/idle'
import { onPanelActivated } from '~/composables/ui-chrome/usePanelLife'
import { notify } from '~/utils/notify'
import { categoryIcon, categoryLabelKey } from '~/widgets/categoryStyle'
import { PROVIDERS } from '~/connections'
import { parseAssetPreview, type AssetKind } from '~/marketplace/assetTypes'
import type { WidgetArtifact } from '~/types/profileFeed'
import type { CatalogueAsset } from '~/composables/marketplace/useMarketplaceAssets'
import type { ConnectorFacet } from '~/components/marketplace/CatalogueFilters.vue'

const { t } = useI18n({ useScope: 'global' })
const { browse, connectors: browseConnectors } = useMarketplaceAssets()
const { isVenueConnected, ensureLoaded: ensureConnectionsLoaded } = useConnections()
const { installOrPrice } = useAssetInstall()
const { userId } = useAuth()
const entitlements = useEntitlements()

// Bubbles the shelf scroller so the panel can fold the Live strip and give the
// grid its height back the moment someone starts browsing.
const emit = defineEmits<{ scroll: [event: Event] }>()

const PAGE = 24

/** The one shelf the marketplace shows. */
const KIND: AssetKind = 'widget'

const query = ref('')
const category = ref<string | null>(null)
const connector = ref<string | null>(null)
const priceFilter = ref<'free' | 'paid' | null>(null)
const sort = ref<'installs' | 'recent'>('installs')
const rows = ref<CatalogueAsset[]>([])

// Starts true: until the first page lands the shelf is LOADING, not empty — the panel
// can be on screen (sliding in) before that first fetch goes out, and must show the
// ghost cards rather than "nothing here".
const loading = ref(true)
const done = ref(false)
const busy = ref<string | null>(null)

// Request sequence: filters change faster than pages arrive, so a second query can
// go out while the first is still in flight. Only the newest response may write to
// `rows` — otherwise a slow earlier page lands last and shows the previous filters'
// results.
let seq = 0

async function fetchPage(reset: boolean) {
  const ticket = ++seq
  loading.value = true
  try {
    const page = await browse({
      kind: KIND,
      query: query.value,
      category: category.value,
      connector: connector.value,
      price: priceFilter.value,
      sort: sort.value,
      limit: PAGE,
      offset: reset ? 0 : rows.value.length
    })
    if (ticket !== seq) return
    rows.value = reset ? page : [...rows.value, ...page]
    done.value = page.length < PAGE
  } catch {
    if (ticket !== seq) return
    if (reset) rows.value = []
    done.value = true
  } finally {
    if (ticket === seq) loading.value = false
  }
}

// ---- Filters, read back ------------------------------------------------------

/** True when something the viewer chose is narrowing the shelf. An empty result
 *  means two completely different things either side of this line: "nothing matches
 *  what you asked for" and "nobody has published one of these". */
const hasFilters = computed(
  () =>
    !!query.value.trim() ||
    category.value !== null ||
    connector.value !== null ||
    priceFilter.value !== null
)

/** The active filters as liftable chips — an empty view should show WHY it is
 *  empty, and let each reason go on its own rather than only all at once. */
const filterChips = computed(() => {
  const chips: { id: string; label: string; icon: string }[] = []
  const text = query.value.trim()
  if (text) chips.push({ id: 'query', label: `“${text}”`, icon: 'i-lucide-search' })
  if (category.value) {
    chips.push({ id: 'category', label: categoryLabel(category.value), icon: categoryIcon(category.value) })
  }
  if (connector.value) {
    const found = connectorFacets.value.find((c) => c.value === connector.value)
    chips.push({ id: 'connector', label: found?.label ?? connector.value, icon: 'i-lucide-plug' })
  }
  if (priceFilter.value) {
    const free = priceFilter.value === 'free'
    chips.push({
      id: 'price',
      label: free ? t('marketplace.free') : t('marketplace.priceOnlyPaid'),
      icon: free ? 'i-lucide-gift' : 'i-lucide-coins'
    })
  }
  return chips
})

function liftFilter(id: string) {
  if (id === 'query') query.value = ''
  else if (id === 'category') category.value = null
  else if (id === 'connector') connector.value = null
  else if (id === 'price') priceFilter.value = null
}

function clearFilters() {
  query.value = ''
  category.value = null
  connector.value = null
  priceFilter.value = null
}

// ---- The showcase ----------------------------------------------------------------

/** "See all" was pressed: the full grid even with nothing filtering it. */
const showAll = ref(false)
const showcase = computed(() => !hasFilters.value && !showAll.value)

interface Shelf {
  id: string
  title: string
  subtitle?: string
  icon: string
  rows: CatalogueAsset[]
  /** What "See all" puts in force before showing the grid. */
  open: () => void
}
const SHELF_SIZE = 8
const shelves = ref<Shelf[]>([])
const shelvesLoading = ref(true)
let shelfSeq = 0

async function loadShelves() {
  const ticket = ++shelfSeq
  shelvesLoading.value = true
  const fetchShelf = (opts: { sort?: 'installs' | 'recent', connector?: string | null, category?: string | null }) =>
    browse({ kind: KIND, sort: opts.sort ?? 'installs', connector: opts.connector ?? null, category: opts.category ?? null, limit: SHELF_SIZE, offset: 0 })
      .catch(() => [] as CatalogueAsset[])

  const [popular, recent] = await Promise.all([fetchShelf({ sort: 'installs' }), fetchShelf({ sort: 'recent' })])
  if (ticket !== shelfSeq) return

  // For you: the connector you HAVE that the most widgets use.
  await ensureConnectionsLoaded().catch(() => {})
  const mine = connectorFacets.value.find((c) => isVenueConnected(c.value))
  const top = connectorFacets.value.find((c) => c.value !== mine?.value)
  // The two busiest categories among the most installed widgets.
  const tally = new Map<string, number>()
  for (const row of popular) if (row.category) tally.set(row.category, (tally.get(row.category) ?? 0) + 1)
  const topCategories = [...tally.entries()].sort((a, b) => b[1] - a[1]).slice(0, 2).map(([slug]) => slug)

  const [forYou, worksWith, ...byCategory] = await Promise.all([
    mine ? fetchShelf({ connector: mine.value }) : Promise.resolve([] as CatalogueAsset[]),
    top ? fetchShelf({ connector: top.value }) : Promise.resolve([] as CatalogueAsset[]),
    ...topCategories.map((slug) => fetchShelf({ category: slug }))
  ])
  if (ticket !== shelfSeq) return

  const next: Shelf[] = [
    { id: 'popular', title: t('marketplace.shelves.popular'), icon: 'i-lucide-flame', rows: popular, open: () => { sort.value = 'installs' } },
    { id: 'recent', title: t('marketplace.shelves.recent'), icon: 'i-lucide-sparkles', rows: recent, open: () => { sort.value = 'recent' } }
  ]
  if (mine && forYou.length) {
    next.push({
      id: 'for-you',
      title: t('marketplace.shelves.forYou'),
      subtitle: t('marketplace.shelves.forYouHint', { name: mine.label }),
      icon: 'i-lucide-heart-handshake',
      rows: forYou,
      open: () => { connector.value = mine.value }
    })
  }
  if (top && worksWith.length) {
    next.push({
      id: 'works-with',
      title: t('marketplace.shelves.worksWith', { name: top.label }),
      icon: 'i-lucide-plug-zap',
      rows: worksWith,
      open: () => { connector.value = top.value }
    })
  }
  topCategories.forEach((slug, i) => {
    const rows = byCategory[i] ?? []
    if (!rows.length) return
    next.push({ id: `category-${slug}`, title: categoryLabel(slug), icon: categoryIcon(slug), rows, open: () => { category.value = slug } })
  })
  shelves.value = next.filter((shelf) => shelf.rows.length)
  shelvesLoading.value = false
}

function seeAll(shelf: Shelf) {
  shelf.open()
  showAll.value = true
}

// Picking Popular / New on the showcase is asking for the whole shelf in that order.
let resettingSort = false
watch(sort, () => {
  if (resettingSort) { resettingSort = false; return }
  showAll.value = true
})

function backToShowcase() {
  clearFilters()
  if (sort.value !== 'installs') {
    resettingSort = true
    sort.value = 'installs'
  }
  showAll.value = false
}

// The connectors widgets on the shelf actually use, most-used first — the "Works
// with" rail. A connector nobody's widget needs is not a filter worth offering.
const connectorFacets = ref<ConnectorFacet[]>([])
async function loadConnectors() {
  const found = await browseConnectors(KIND)
  connectorFacets.value = found
    .map((c) => ({
      value: c.connector,
      label: (PROVIDERS as Record<string, { name?: string }>)[c.connector]?.name ?? c.connector,
      count: c.n
    }))
    .sort((a, b) => b.count - a.count || a.label.localeCompare(b.label))
}

let timer: ReturnType<typeof setTimeout> | null = null
watch(query, () => {
  if (timer) clearTimeout(timer)
  timer = setTimeout(() => fetchPage(true), 300)
})
watch([category, sort, connector, priceFilter], () => fetchPage(true))

// A shelf request (`openMarketplace('theme')`, `?marketplace=screen`) is from the
// days of six shelves. There is one now, so the request is simply consumed — it
// must not linger and be misread later — and the URL always mirrors `widget`.
const { marketplaceTab, marketplaceKind, marketplaceQuery, openMarketItem } = useMarketplacePanel()
watch(
  marketplaceTab,
  (requested) => {
    if (requested) marketplaceTab.value = null
  },
  { immediate: true }
)
marketplaceKind.value = KIND

// The search box and the `q` param are the same thing seen from two sides: a link
// seeds the box, and typing rewrites the link. `immediate` is what lets
// `/?marketplace=widget&q=binance` arrive with the query already applied.
watch(marketplaceQuery, (next) => {
  if (next !== query.value) query.value = next
}, { immediate: true })
watch(query, (next) => {
  marketplaceQuery.value = next
})

// The shelf, live. One channel for the whole grid — an install or a fork anywhere
// moves the number on the card it belongs to, and a listing published while you are
// looking gets announced rather than waiting for the next fetch.
const freshCount = ref(0)
const live = useMarketplaceLive(() => rows.value, {
  onEvent: (event) => {
    // Only "something NEW exists" needs an invitation to refetch; installs and forks
    // have already patched the cards they belong to.
    if (event.kind !== 'published') return
    if (rows.value.some((row) => row.assetId === event.assetId)) return
    freshCount.value += 1
  }
})

/** Take the "new listings" pill up on its offer. */
function loadFresh() {
  freshCount.value = 0
  void fetchPage(true)
}

// Counters that ticked while a card was off-screen land when it arrives.
watch(rows, () => live.reconcile())

// The shelf, its connector facets and both realtime channels start when the panel is
// first OPENED (and done sliding in) — not when the stack warms it in the background,
// which used to pull a catalogue page and hold two channels open for a panel nobody
// had looked at. Outside a panel this is plain onMounted.
onPanelActivated(() => {
  void fetchPage(true)
  void loadConnectors().then(loadShelves)
  entitlements.bind()
  live.start()
})

// A purchase settled anywhere — another tab, another device, the listing page in
// front of this one — unlocks its card here without a reload. Entitlement is per
// LINEAGE, so a bought root unlocks every one of that author's versions on screen.
watch(entitlements.rev, () => {
  let touched = false
  for (const row of rows.value) {
    if (row.owned || !entitlements.owns(row.rootId)) continue
    row.owned = true
    previewCache.delete(row.assetId)
    touched = true
  }
  // The locked cards were showing a stripped preview; only a refetch has the real
  // one (a widget's code, a theme's look) to put in its place.
  if (touched) void fetchPage(true)
})
onBeforeUnmount(() => {
  if (timer) clearTimeout(timer)
})

// Parsed previews, cached per asset so the wireframe/sandbox isn't rebuilt on every
// render (the widget branch mounts a real runtime).
const previewCache = new Map<string, unknown>()
function previewOf(row: CatalogueAsset) {
  if (!previewCache.has(row.assetId)) {
    previewCache.set(row.assetId, parseAssetPreview(row.kind, row.preview))
  }
  return previewCache.get(row.assetId) ?? null
}

/** True when this card is showing the paywalled preview rather than the asset. */
function isLocked(row: CatalogueAsset): boolean {
  return row.priceUsdc > 0 && !row.owned
}

// A locked widget has no code to run, so its live-sandbox branch must not mount.
function widgetPreview(row: CatalogueAsset): WidgetArtifact | null {
  if (row.kind !== 'widget' || isLocked(row)) return null
  return (previewOf(row) as WidgetArtifact | null) ?? null
}

function categoryLabel(slug: string): string {
  return t(categoryLabelKey(slug), slug)
}


/** The line under a card's title: what the widget connects to, so "do I need an
 *  account somewhere for this?" is answered before anyone opens it. Names come from
 *  the Works-with facets (same spelling as the rail), then the provider registry.
 *  A listing that declares no connectors gets its publish time instead — NOT "needs
 *  no connection": the declaration is the author's metadata and can be incomplete
 *  (a widget calling OANDA has shipped with an empty list). */
const connectorNames = computed(() => new Map(connectorFacets.value.map((c) => [c.value, c.label])))
const { relativeTime } = useRelativeTime(() => t('community.time.now'))
function subtitleOf(row: CatalogueAsset): string {
  const ids = Array.isArray(row.connectors)
    ? (row.connectors as unknown[]).filter((x): x is string => typeof x === 'string' && !!x)
    : []
  if (!ids.length) {
    const when = relativeTime(row.publishedAt)
    return when ? t('marketplace.card.published', { time: when }) : ''
  }
  const names = ids
    .slice(0, 2)
    .map((id) => connectorNames.value.get(id) ?? (PROVIDERS as Record<string, { name?: string }>)[id]?.name ?? id)
  const more = ids.length > 2 ? ` +${ids.length - 2}` : ''
  return names.join(' · ') + more
}

function authorName(row: CatalogueAsset): string {
  return row.authorDisplayName || row.authorUsername || t('community.post.unnamed')
}

// ---- The grid -------------------------------------------------------------------
//
// Columns follow the PANEL, not the viewport: this is a side panel whose width the
// user drags, so a media query would answer about the wrong element.

const grid = ref<HTMLElement | null>(null)
// Cards are the Discover mosaic's phone shape (9:16), so the shelf takes the mosaic's
// sizing too: 168px is the narrowest a phone card still reads at, 8px between them.
const { columns } = useGridColumns(grid, { minCardPx: 168, gapPx: 8, max: 6 })

// FIRST ROWS NOW, THE REST AT IDLE. A page is 24 cards and every card is a Nuxt UI
// composition (buttons, badges, a preview), so mounting a whole page in the click's own
// task was a 400-500ms long task on a production build — the panel slid open onto a
// frozen frame. The rows that fit above the fold mount with the panel; each idle slice
// then reveals the next few, well before the user has scrolled to them.
const shownCount = ref(0)
const shownRows = computed(() => rows.value.slice(0, shownCount.value))
let stopReveal: (() => void) | null = null
/** One grid line at a time, and never fewer than three cards. */
const firstBatch = () => Math.max(3, columns.value)
function revealMore() {
  stopReveal?.()
  stopReveal = null
  if (shownCount.value >= rows.value.length) return
  stopReveal = whenIdle(() => {
    stopReveal = null
    shownCount.value = Math.min(rows.value.length, shownCount.value + firstBatch())
    revealMore()
  }, 120)
}
watch(rows, (next, prev) => {
  // A fresh list (filter, sort) starts over from the first rows; more pages
  // appended to the same list keep what is shown and reveal the rest.
  const fresh = !prev || !next.length || !prev.length || next[0] !== prev[0]
  shownCount.value = fresh ? Math.min(next.length, firstBatch()) : Math.min(shownCount.value, next.length)
  revealMore()
}, { immediate: true })
onBeforeUnmount(() => { stopReveal?.(); stopReveal = null })

// ---- Installing --------------------------------------------------------------

async function install(row: CatalogueAsset, target: 'canvas' | 'library') {
  if (busy.value) return
  busy.value = `${target}:${row.assetId}`
  try {
    const { kind: installed, payment } = await installOrPrice(row.assetId, target)
    // The server says this one has to be bought — that's not a failure, it's the
    // checkout. (Reachable when a card's `owned` is stale, e.g. the author repriced
    // a free asset while the catalogue page was open.)
    if (payment) {
      openPurchaseGate(row, target)
      return
    }
    if (!installed) throw new Error('unavailable')
    row.installCount += 1
    notify({
      level: 'success',
      title: target === 'canvas' ? t('community.artifact.deployed') : t('community.artifact.added')
    })
  } catch {
    notify({
      level: 'error',
      title: target === 'canvas' ? t('community.artifact.deployFailed') : t('community.artifact.addFailed')
    })
  } finally {
    busy.value = null
  }
}

// ---- Buying ------------------------------------------------------------------

const checkoutRow = ref<CatalogueAsset | null>(null)
const gateOpen = ref(false)
const checkoutOpen = ref(false)
/** Where to land the asset after a purchase settles (Save vs Fork). */
const pendingTarget = ref<'canvas' | 'library'>('canvas')

/** Warning first — Phantom, USDC, finality — then the checkout machine. */
function openPurchaseGate(row: CatalogueAsset, target: 'canvas' | 'library' = 'canvas') {
  if (!userId.value) {
    notify({ level: 'info', title: t('marketplace.buy.errors.notSignedIn') })
    return
  }
  checkoutRow.value = row
  pendingTarget.value = target
  gateOpen.value = true
}

function continueToCheckout() {
  gateOpen.value = false
  checkoutOpen.value = true
}

/** Settled: the card becomes an ordinary owned one, and the thing is installed
 *  immediately into the place they asked for — nobody pays 20 USDC to then hunt
 *  for a Save / Fork button. */
async function onPurchased(assetId: string) {
  const row = rows.value.find((r) => r.assetId === assetId)
  if (!row) return
  row.owned = true
  previewCache.delete(assetId)
  await install(row, pendingTarget.value)
}

// ---- Lineage -------------------------------------------------------------------

const historyAsset = ref<CatalogueAsset | null>(null)
const historyOpen = ref(false)
function openHistory(row: CatalogueAsset) {
  historyAsset.value = row
  historyOpen.value = true
}

/** How many card ghosts to draw while the first page is out: enough to fill the
 *  columns that exist, so the shelf keeps its shape instead of collapsing to one. */
const ghostCount = computed(() => Math.max(4, columns.value * 3))
</script>

<template>
  <!-- One column at every width: the filter deck is a compact bar over the shelf
       (it used to become a left column in a wide panel). -->
  <div class="flex h-full min-h-0 flex-col p-2">
    <!-- Money that has moved but not landed. Above the tabs, because it outranks
         browsing: it is the one thing here the viewer has already paid for. -->
    <MarketplacePendingPayments />

    <!-- The filter deck: search, Popular / New, Free / Paid, categories and the
         connectors widgets on the shelf use — all on screen, no dropdowns. -->
    <MarketplaceCatalogueFilters
      v-model:query="query"
      v-model:sort="sort"
      v-model:price="priceFilter"
      v-model:category="category"
      v-model:connector="connector"
      :connectors="connectorFacets"
      @clear="clearFilters"
    />

    <!-- Catalogue: a uniform grid whose column count follows the panel's own width. -->
    <div class="panel-page-main relative min-h-0 flex-1 overflow-y-auto" @scroll.passive="emit('scroll', $event)">
      <!-- Something new was published while you were looking. An offer, not a
           jump: refetching under a reader mid-scroll is a hostile refresh. -->
      <Transition name="fresh">
        <button
          v-if="freshCount && rows.length"
          type="button"
          class="sticky top-1 z-20 mx-auto flex items-center gap-1.5 rounded-full border border-primary/30 bg-default/95 px-3 py-1 text-[11px] font-semibold text-primary shadow-sm backdrop-blur transition-colors hover:bg-primary/10"
          @click="loadFresh"
        >
          <UIcon name="i-lucide-arrow-up" class="size-3" />
          {{ t('marketplace.freshListings', { n: freshCount }, freshCount) }}
        </button>
      </Transition>

      <!-- ---- Showcase: titled rows, each with "See all" ---------------------- -->
      <div v-if="showcase" class="flex flex-col gap-5 pb-3 pt-1" data-testid="marketplace-showcase">
        <template v-if="shelvesLoading && !shelves.length">
          <section v-for="n in 2" :key="n" class="flex flex-col gap-2" aria-hidden="true">
            <div class="h-4 w-40 rounded bg-elevated" />
            <div class="flex gap-2 overflow-hidden">
              <div v-for="i in 6" :key="i" class="ghost aspect-[9/16] w-40 shrink-0 rounded-2xl bg-elevated/50 ring-1 ring-default" :style="{ '--i': i - 1 }" />
            </div>
          </section>
        </template>
        <section
          v-for="shelf in shelves"
          :key="shelf.id"
          class="flex flex-col gap-2"
          :data-testid="`marketplace-shelf-${shelf.id}`"
        >
          <header class="flex items-end justify-between gap-3 px-0.5">
            <div class="min-w-0">
              <h3 class="flex items-center gap-1.5 text-sm font-semibold text-highlighted">
                <UIcon :name="shelf.icon" class="size-4 text-muted" />
                <span class="truncate">{{ shelf.title }}</span>
              </h3>
              <p v-if="shelf.subtitle" class="truncate text-xs text-muted">{{ shelf.subtitle }}</p>
            </div>
            <UButton
              :label="t('marketplace.shelves.seeAll')"
              trailing-icon="i-lucide-arrow-right"
              color="neutral"
              variant="ghost"
              size="xs"
              class="shrink-0"
              :data-testid="`marketplace-shelf-${shelf.id}-all`"
              @click="seeAll(shelf)"
            />
          </header>
          <div class="shelf-row -mx-2 flex snap-x gap-2 overflow-x-auto px-2 pb-1">
            <div v-for="row in shelf.rows" :key="row.assetId" class="w-40 shrink-0 snap-start sm:w-44">
              <MarketplaceAssetCard
                :row="row"
                :busy="busy"
                :widget-preview="widgetPreview(row)"
                :subtitle="subtitleOf(row)"
                @open="openMarketItem(row.assetId, { try: row.kind === 'widget', details: true })"
                @history="openHistory(row)"
                @buy="(target) => openPurchaseGate(row, target)"
                @install="(target) => install(row, target)"
              />
            </div>
          </div>
        </section>
        <MarketplaceEmptyShelf
          v-if="!shelvesLoading && !shelves.length"
          kind="widget"
          :filtered="false"
          :chips="[]"
          @clear="clearFilters"
          @lift="liftFilter"
        />
      </div>

      <template v-else>
      <!-- Back to the showcase from a "See all" with nothing else filtering. -->
      <div v-if="showAll && !hasFilters" class="flex items-center gap-2 pb-2">
        <UButton
          icon="i-lucide-arrow-left"
          :label="t('marketplace.shelves.back')"
          color="neutral"
          variant="ghost"
          size="xs"
          data-testid="marketplace-back-to-showcase"
          @click="backToShowcase"
        />
      </div>

      <!-- Loading: card-shaped ghosts rather than a spinner, so the shelf keeps
           its shape while it fills and nothing jumps when the real cards land. -->
      <div
        v-if="loading && !rows.length"
        ref="grid"
        class="marketplace-grid grid gap-2 pb-2"
        :style="{ gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))` }"
        role="status"
      >
        <span class="sr-only">{{ t('marketplace.loadingShelf') }}</span>
        <div
          v-for="i in ghostCount"
          :key="i"
          class="ghost nexow-skeleton relative aspect-[9/16] w-full overflow-hidden rounded-2xl bg-elevated/50 ring-1 ring-default"
          :style="{ '--i': i - 1 }"
          aria-hidden="true"
        >
          <div class="absolute inset-x-2 bottom-2 flex flex-col gap-1.5 rounded-xl bg-elevated p-2.5">
            <div class="h-3 w-2/3 rounded bg-accented/60" />
            <div class="flex items-center gap-1.5">
              <div class="size-4 shrink-0 rounded-full bg-accented/60" />
              <div class="h-2 w-16 rounded bg-accented/40" />
            </div>
          </div>
        </div>
      </div>

      <!-- Empty: the animated shelf art, and whichever way out actually applies —
           lift a filter, or publish the first one of these. -->
      <MarketplaceEmptyShelf
        v-else-if="!rows.length"
        kind="widget"
        :filtered="hasFilters"
        :chips="filterChips"
        @clear="clearFilters"
        @lift="liftFilter"
      />

      <template v-else>
        <div
          ref="grid"
          class="marketplace-grid grid gap-2 pb-2"
          :style="{ gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))` }"
        >
          <div
            v-for="row in shownRows"
            :key="row.assetId"
            class="min-w-0"
          >
            <MarketplaceAssetCard
              :row="row"
              :busy="busy"
              :widget-preview="widgetPreview(row)"
              :subtitle="subtitleOf(row)"
              @open="openMarketItem(row.assetId, { try: row.kind === 'widget', details: true })"
              @history="openHistory(row)"
              @buy="(target) => openPurchaseGate(row, target)"
              @install="(target) => install(row, target)"
            />
          </div>
        </div>

        <div class="flex items-center justify-center py-2">
          <UButton
            v-if="!done"
            :label="t('marketplace.loadMore')"
            color="neutral"
            variant="ghost"
            size="3xs"
            :loading="loading"
            @click="fetchPage(false)"
          />
        </div>
      </template>
      </template>
    </div>

    <MarketplaceAssetHistory
      v-model:open="historyOpen"
      :asset-id="historyAsset?.assetId ?? null"
      :kind="historyAsset?.kind ?? 'widget'"
      :current-asset-id="historyAsset?.assetId ?? null"
    />

    <!-- Paid listing: explain Phantom / USDC / finality before the wallet opens. -->
    <MarketplacePurchaseGateModal
      v-model:open="gateOpen"
      :kind="checkoutRow?.kind ?? 'widget'"
      :title="checkoutRow?.title ?? ''"
      :seller="checkoutRow ? authorName(checkoutRow) : ''"
      :price-usdc="checkoutRow?.priceUsdc ?? 0"
      :intent="pendingTarget"
      @continue="continueToCheckout"
    />

    <!-- Checkout: quote → pay → verify → install. -->
    <MarketplaceCheckoutModal
      v-model:open="checkoutOpen"
      :asset-id="checkoutRow?.assetId ?? null"
      :kind="checkoutRow?.kind ?? 'widget'"
      :title="checkoutRow?.title ?? ''"
      :seller="checkoutRow ? authorName(checkoutRow) : ''"
      :price-usdc="checkoutRow?.priceUsdc ?? 0"
      @purchased="onPurchased"
    />
  </div>
</template>

<style scoped>
/* Every card is a 9:16 phone (MarketplaceAssetCard), so rows are as tall as one. */
.marketplace-grid {
  grid-auto-rows: auto;
  align-items: start;
}

/* Shelf rows scroll sideways without a bar eating the cards' bottom. */
.shelf-row {
  scrollbar-width: thin;
}

/* The "new listings" pill drops in from the top of the scroller. */
.fresh-enter-active,
.fresh-leave-active {
  transition: opacity 180ms ease, transform 180ms ease;
}

.fresh-enter-from,
.fresh-leave-to {
  opacity: 0;
  transform: translateY(-6px);
}

/* Ghost cards breathe out of phase, which reads as loading rather than as three
   broken cards. */
.ghost {
  animation: ghost-pulse 1.6s ease-in-out infinite;
  animation-delay: calc(var(--i) * 0.14s);
}

@keyframes ghost-pulse {
  0%,
  100% {
    opacity: 0.45;
  }
  50% {
    opacity: 0.85;
  }
}

@media (prefers-reduced-motion: reduce) {
  .ghost {
    animation: none;
    opacity: 0.6;
  }

  .fresh-enter-active,
  .fresh-leave-active {
    transition: none;
  }
}
</style>

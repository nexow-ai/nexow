<script setup lang="ts">
// The body of the Marketplace panel: a browsable catalogue of everything the
// community publishes — WIDGETS, SCREENS (a complete dashboard configuration),
// WORKSPACES (several screens), BOTS (cloud automations, installed paused into the
// viewer's fleet), AGENTS (a described harness, installed undeployed) and THEMES
// (an appearance snapshot, installed but never auto-applied) — with category chips,
// text search, connector filter, a free/paid filter and install/recency sort. A
// seventh tab, MINE, is the seller's side: what you have listed, what it earned,
// and what you have bought.
//
// It is a RESIZABLE MOSAIC, not a list. A single column gave a four-colour theme
// swatch exactly as much room as a live trading widget somebody is deciding whether
// to buy, which is the wrong allocation in both directions. Cards sit on a dense
// span grid whose column count follows the panel's own width, each card can be
// dragged (or tapped, or arrow-keyed) between 1×1 and 3×3, and every card decides
// what it can honestly show at its size — see MarketplaceAssetCard. Sizes are
// remembered per listing, locally: it is a reading preference, not shared state.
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
import { notify } from '~/utils/notify'
import { WIDGET_CATEGORIES } from '~/codegen/metaContract'
import { PROVIDERS } from '~/connections'
import {
  ASSET_ICONS,
  ASSET_KINDS,
  SINGLE_TARGET_KINDS,
  parseAssetPreview,
  type AgentAssetPreview,
  type AssetKind,
  type BotAssetPreview,
  type ScreenAssetPreview,
  type ThemeAssetPreview,
  type WorkspaceAssetPreview
} from '~/marketplace/assetTypes'
import { clampAxis, type TileSpan } from '~/utils/community/tileSpan'
import { defaultAssetSpan } from '~/composables/marketplace/useMarketplaceTileSpans'
import type { WidgetArtifact } from '~/types/profileFeed'
import type { CatalogueAsset } from '~/composables/marketplace/useMarketplaceAssets'

const { t } = useI18n({ useScope: 'global' })
const { browse, connectors: browseConnectors } = useMarketplaceAssets()
const { installOrPrice } = useAssetInstall()
const { userId } = useAuth()
const entitlements = useEntitlements()

const PAGE = 24

// 'mine' is not an asset kind: it renders the seller/buyer ledger instead of a
// catalogue query.
type CatalogueTab = AssetKind | 'mine'

const kind = ref<CatalogueTab>('widget')
const isAssetTab = computed(() => kind.value !== 'mine')
const query = ref('')
const category = ref<string | null>(null)
// 'all' sentinel: Reka UI select items reject an empty-string value.
const connector = ref<string>('all')
const priceFilter = ref<'all' | 'free' | 'paid'>('all')
const sort = ref<'installs' | 'recent'>('installs')
const rows = ref<CatalogueAsset[]>([])
const loading = ref(false)
const done = ref(false)
const busy = ref<string | null>(null)

// Request sequence: switching kind resets the facets, which can fire a second query
// while the first is still out. Only the newest response may write to `rows` —
// otherwise a slow earlier page lands last and shows the previous kind's results.
let seq = 0

async function fetchPage(reset: boolean) {
  if (!isAssetTab.value) return
  const ticket = ++seq
  loading.value = true
  try {
    const page = await browse({
      kind: kind.value as AssetKind,
      query: query.value,
      category: category.value,
      connector: connector.value === 'all' ? null : connector.value,
      price: priceFilter.value === 'all' ? null : priceFilter.value,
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
    connector.value !== 'all' ||
    priceFilter.value !== 'all'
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
  if (connector.value !== 'all') {
    const found = connectorItems.value.find((c) => c.value === connector.value)
    chips.push({ id: 'connector', label: found?.label ?? connector.value, icon: 'i-lucide-plug' })
  }
  if (priceFilter.value !== 'all') {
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
  else if (id === 'connector') connector.value = 'all'
  else if (id === 'price') priceFilter.value = 'all'
}

function clearFilters() {
  query.value = ''
  category.value = null
  connector.value = 'all'
  priceFilter.value = 'all'
}

// ---- What the OTHER shelves hold ---------------------------------------------

// An empty shelf raises exactly one question, and which question depends on the
// filters: with none, "is the whole marketplace empty or just this corner of it?";
// with some, "does what I searched for exist on a different shelf?". The SAME probe
// answers both — run the current filters against every other kind — so searching
// "binance" on Widgets can say there are two on Screens instead of nothing at all.
//
// It only ever runs while the visible shelf is empty, which is the one moment where
// six capped queries cost nothing, and the answer is cached per filter combination.
const PROBE_CAP = 9
const probeCounts = ref<Partial<Record<AssetKind, number>>>({})
let probeKey: string | null = null

function filterKey(): string {
  return JSON.stringify([query.value.trim(), category.value, connector.value, priceFilter.value])
}

async function probeShelves() {
  const key = filterKey()
  if (probeKey === key) return
  probeKey = key
  const found = await Promise.all(
    ASSET_KINDS.map(
      async (k) =>
        [
          k,
          (
            await browse({
              kind: k,
              query: query.value,
              category: category.value,
              connector: connector.value === 'all' ? null : connector.value,
              price: priceFilter.value === 'all' ? null : priceFilter.value,
              limit: PROBE_CAP,
              sort: 'recent'
            })
          ).length
        ] as const
    )
  )
  // The filters moved on while this was out — that answer is about a search nobody
  // is looking at any more.
  if (probeKey !== key) return
  probeCounts.value = Object.fromEntries(found.filter(([, n]) => n > 0))
}

/** Shelves worth suggesting: everything with a hit that isn't the shelf in front
 *  of you. Counts are capped, so 9 means "9 or more". */
const suggestedKinds = computed(() =>
  ASSET_KINDS.filter((k) => k !== kind.value && (probeCounts.value[k] ?? 0) > 0).map((k) => ({
    kind: k,
    count: probeCounts.value[k] ?? 0,
    capped: (probeCounts.value[k] ?? 0) >= PROBE_CAP
  }))
)

watch([rows, loading], () => {
  if (loading.value || !isAssetTab.value || rows.value.length) return
  void probeShelves()
})

const connectorItems = ref<{ value: string; label: string }[]>([])
async function loadConnectors() {
  if (!isAssetTab.value) return
  const found = await browseConnectors(kind.value as AssetKind)
  connectorItems.value = [
    { value: 'all', label: t('marketplace.allConnectors') },
    ...found.map((c) => ({
      value: c.connector,
      label: `${(PROVIDERS as Record<string, { name?: string }>)[c.connector]?.name ?? c.connector} (${c.n})`
    }))
  ]
}

let timer: ReturnType<typeof setTimeout> | null = null
watch(query, () => {
  if (timer) clearTimeout(timer)
  timer = setTimeout(() => fetchPage(true), 300)
})
watch([category, sort, connector, priceFilter], () => fetchPage(true))
// Switching kind resets the facets: a connector that exists for widgets may not for
// workspaces, and a stale filter would show an empty catalogue for no visible reason.
watch(kind, () => {
  connector.value = 'all'
  category.value = null
  previewCache.clear()
  if (!isAssetTab.value) {
    rows.value = []
    connectorItems.value = []
    return
  }
  void fetchPage(true)
  void loadConnectors()
})
// Another surface can send someone straight to a shelf ("browse themes" from the
// Themes panel, "my sales" from a toast). The request is consumed once so it does
// not re-hijack the tab on every reopen.
const { marketplaceTab, marketplaceKind, marketplaceQuery, openMarketItem } = useMarketplacePanel()
watch(
  marketplaceTab,
  (requested) => {
    if (!requested) return
    if (([...ASSET_KINDS, 'mine'] as string[]).includes(requested)) {
      kind.value = requested as CatalogueTab
    }
    marketplaceTab.value = null
  },
  { immediate: true }
)

// Publish the visible shelf so the URL can mirror it (`/?marketplace=theme`).
watch(kind, (next) => {
  marketplaceKind.value = next
}, { immediate: true })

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
    if (event.kind !== 'published' || !isAssetTab.value) return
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

onMounted(() => {
  void fetchPage(true)
  void loadConnectors()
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

const kindItems = computed(() =>
  ([...ASSET_KINDS, 'mine'] as CatalogueTab[]).map((k) => ({
    value: k,
    label: t(`marketplace.kinds.${k}`),
    icon: k === 'mine' ? 'i-lucide-user-round-cog' : ASSET_ICONS[k as AssetKind]
  }))
)

const sortItems = computed(() => [
  { value: 'installs' as const, label: t('marketplace.sortInstalls') },
  { value: 'recent' as const, label: t('marketplace.sortRecent') }
])

const priceItems = computed(() => [
  { value: 'all', label: t('marketplace.priceAll') },
  { value: 'free', label: t('marketplace.free') },
  { value: 'paid', label: t('marketplace.priceOnlyPaid') }
])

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
function screenPreview(row: CatalogueAsset): ScreenAssetPreview | null {
  return row.kind === 'screen' ? ((previewOf(row) as ScreenAssetPreview | null) ?? null) : null
}
function workspacePreview(row: CatalogueAsset): WorkspaceAssetPreview | null {
  return row.kind === 'workspace' ? ((previewOf(row) as WorkspaceAssetPreview | null) ?? null) : null
}
function botPreview(row: CatalogueAsset): BotAssetPreview | null {
  return row.kind === 'bot' ? ((previewOf(row) as BotAssetPreview | null) ?? null) : null
}
function agentPreview(row: CatalogueAsset): AgentAssetPreview | null {
  return row.kind === 'agent' ? ((previewOf(row) as AgentAssetPreview | null) ?? null) : null
}
function themePreview(row: CatalogueAsset): ThemeAssetPreview | null {
  return row.kind === 'theme' ? ((previewOf(row) as ThemeAssetPreview | null) ?? null) : null
}

function categoryLabel(slug: string): string {
  return t(`widget.categories.${slug}`, slug)
}

const CATEGORY_ICONS: Record<string, string> = {
  trading: 'i-lucide-candlestick-chart',
  markets: 'i-lucide-chart-line',
  news: 'i-lucide-newspaper',
  analytics: 'i-lucide-chart-column',
  monitoring: 'i-lucide-activity',
  productivity: 'i-lucide-list-todo',
  data: 'i-lucide-database',
  social: 'i-lucide-users',
  utilities: 'i-lucide-wrench',
  fun: 'i-lucide-sparkles',
  other: 'i-lucide-circle-ellipsis'
}

function categoryIcon(slug: string): string {
  return CATEGORY_ICONS[slug] ?? 'i-lucide-tag'
}

const chipClass = (active: boolean) =>
  active
    ? 'bg-elevated text-highlighted ring-1 ring-inset ring-accented'
    : 'bg-elevated/50 text-muted ring-1 ring-inset ring-default hover:bg-elevated hover:text-highlighted'

function authorName(row: CatalogueAsset): string {
  return row.authorDisplayName || row.authorUsername || t('community.post.unnamed')
}

/** Bot/agent/theme install into exactly one place, so their card shows one button. */
function isSingleTarget(row: CatalogueAsset): boolean {
  return (SINGLE_TARGET_KINDS as readonly string[]).includes(row.kind)
}

// ---- The mosaic ---------------------------------------------------------------
//
// Columns follow the PANEL, not the viewport: this is a side panel whose width the
// user drags, so a media query would answer about the wrong element. A tile may
// never span more tracks than exist, which is why the count is needed in JS as well
// as in CSS.

const grid = ref<HTMLElement | null>(null)
const { columns } = useGridColumns(grid, { minCardPx: 176, gapPx: 6 })

const { spanFor: storedSpan, setSpan, resetSpans, hasCustomSpans } = useMarketplaceTileSpans()

/** Position in the current page, which is what gives the default layout its rhythm
 *  (see defaultAssetSpan) — recomputed per page rather than threaded through. */
const indexById = computed(() => new Map(rows.value.map((row, index) => [row.assetId, index])))

/** The size a listing opens at: whatever the reader last chose for it, else the
 *  default its content earns. Always clamped to the columns that exist right now —
 *  a 3-wide card remembered on a wide panel must not overflow a narrow one. */
function spanOf(assetId: string): TileSpan {
  const row = rows.value.find((r) => r.assetId === assetId)
  const fallback = row
    ? defaultAssetSpan({
        kind: row.kind,
        index: indexById.value.get(assetId) ?? 0,
        hasPreview: !!widgetPreview(row),
        hasCover: row.cover?.type === 'image'
      })
    : { x: 1 as const, y: 1 as const }
  const span = storedSpan(assetId, fallback)
  return { x: clampAxis(span.x, columns.value), y: span.y }
}

const resize = useTileResize({
  spanOf,
  commit: (id, span) => setSpan(id, span),
  tileSelector: '[data-marketplace-tile]',
  scrollerSelector: '[data-marketplace-scroller]',
  gapPx: 6,
  // Horizontally bounded by the grid; vertically always free, so a card in a
  // one-column panel can still be given room to breathe.
  max: () => columns.value,
  maxY: 3
})
const { resizing, justResized } = resize

const COL_SPAN: Record<number, string> = { 1: '', 2: 'col-span-2', 3: 'col-span-3' }
const ROW_SPAN: Record<number, string> = { 1: '', 2: 'row-span-2', 3: 'row-span-3' }

function tileClass(row: CatalogueAsset): string[] {
  const span = resize.spanFor(row.assetId)
  return [
    COL_SPAN[span.x] ?? '',
    ROW_SPAN[span.y] ?? '',
    resizing.value?.id === row.assetId ? 'tile-resizing' : '',
    justResized.value === row.assetId ? 'tile-settle' : ''
  ]
}

onBeforeUnmount(() => resize.dispose())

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
      openCheckout(row)
      return
    }
    if (!installed) throw new Error('unavailable')
    row.installCount += 1
    notify({ level: 'success', title: installedTitle(installed, target) })
  } catch {
    notify({ level: 'error', title: failedTitle(row.kind, target) })
  } finally {
    busy.value = null
  }
}

function installedTitle(installed: AssetKind, target: 'canvas' | 'library'): string {
  if (installed === 'bot') return t('marketplace.botAdded')
  if (installed === 'agent') return t('marketplace.agentAdded')
  if (installed === 'theme') return t('marketplace.themeAdded')
  return target === 'canvas' ? t('community.artifact.deployed') : t('community.artifact.added')
}

function failedTitle(rowKind: AssetKind, target: 'canvas' | 'library'): string {
  if (rowKind === 'bot') return t('marketplace.botAddFailed')
  if (rowKind === 'agent') return t('marketplace.agentAddFailed')
  if (rowKind === 'theme') return t('marketplace.themeAddFailed')
  return target === 'canvas' ? t('community.artifact.deployFailed') : t('community.artifact.addFailed')
}

const addToCanvas = (row: CatalogueAsset) => install(row, 'canvas')
const addToLibrary = (row: CatalogueAsset) => install(row, 'library')

// ---- Buying ------------------------------------------------------------------

const checkoutRow = ref<CatalogueAsset | null>(null)
const checkoutOpen = ref(false)

function openCheckout(row: CatalogueAsset) {
  if (!userId.value) {
    notify({ level: 'info', title: t('marketplace.buy.errors.notSignedIn') })
    return
  }
  checkoutRow.value = row
  checkoutOpen.value = true
}

/** Settled: the card becomes an ordinary owned one, and the thing is installed
 *  immediately — nobody pays 20 USDC to then hunt for an Add button. */
async function onPurchased(assetId: string) {
  const row = rows.value.find((r) => r.assetId === assetId)
  if (!row) return
  row.owned = true
  previewCache.delete(assetId)
  await install(row, isSingleTarget(row) ? 'library' : 'canvas')
}

// ---- Lineage + expanded preview ----------------------------------------------

const historyAsset = ref<CatalogueAsset | null>(null)
const historyOpen = ref(false)
function openHistory(row: CatalogueAsset) {
  historyAsset.value = row
  historyOpen.value = true
}

// Click-to-expand: widget cards only show the top of a widget, so clicking opens the
// full, INTERACTIVE live preview in an overlay.
const expanded = ref<CatalogueAsset | null>(null)
function openPreview(row: CatalogueAsset) {
  if (widgetPreview(row)) expanded.value = row
}
function onOverlayKey(e: KeyboardEvent) {
  if (e.key === 'Escape' && expanded.value) {
    e.stopPropagation()
    expanded.value = null
  }
}
watch(expanded, (open) => {
  if (!import.meta.client) return
  if (open) window.addEventListener('keydown', onOverlayKey, true)
  else window.removeEventListener('keydown', onOverlayKey, true)
})
onBeforeUnmount(() => {
  if (import.meta.client) window.removeEventListener('keydown', onOverlayKey, true)
})

const addLabel = computed<Record<AssetKind, string>>(() => ({
  widget: t('community.artifact.addToCanvas'),
  screen: t('marketplace.addScreen'),
  workspace: t('marketplace.addWorkspace'),
  bot: t('marketplace.addBot'),
  agent: t('marketplace.addAgent'),
  theme: t('marketplace.addTheme')
}))

/** How many card ghosts to draw while the first page is out: enough to fill the
 *  columns that exist, so the shelf keeps its shape instead of collapsing to one. */
const ghostCount = computed(() => Math.max(4, columns.value * 3))
</script>

<template>
  <div class="flex h-full min-h-0 flex-col p-2">
    <!-- Money that has moved but not landed. Above the tabs, because it outranks
         browsing: it is the one thing here the viewer has already paid for. -->
    <MarketplacePendingPayments />

    <!-- What kind of asset to browse. -->
    <UiSegmentedControl
      v-model="kind"
      variant="tabs"
      fill
      :items="kindItems"
      class="mb-2 shrink-0"
    />

    <!-- Mine: the seller/buyer ledger, not a catalogue query. -->
    <MarketplaceMyListings v-if="kind === 'mine'" class="min-h-0 flex-1" />

    <template v-else>
      <!-- Search + sort -->
      <div class="flex shrink-0 items-center gap-1 pb-1.5">
        <UInput
          v-model="query"
          icon="i-lucide-search"
          size="xs"
          class="min-w-0 flex-1"
          :placeholder="t('marketplace.searchPlaceholder')"
        />
        <USelect
          v-if="connectorItems.length > 1"
          v-model="connector"
          :items="connectorItems"
          value-key="value"
          size="xs"
          class="w-32 shrink-0"
          :aria-label="t('marketplace.connectorLabel')"
        />
        <USelect
          v-model="sort"
          :items="sortItems"
          value-key="value"
          size="xs"
          class="w-28 shrink-0"
          :aria-label="t('marketplace.sortLabel')"
        />
      </div>

      <!-- Price + category chips — wrap so every filter stays visible. -->
      <div class="flex shrink-0 flex-wrap items-center gap-1.5 pb-2">
        <button
          v-for="p in priceItems"
          :key="p.value"
          type="button"
          class="inline-flex h-7 items-center gap-1 rounded-full px-2.5 text-[11px] font-medium transition-colors"
          :class="chipClass(priceFilter === p.value)"
          @click="priceFilter = p.value as 'all' | 'free' | 'paid'"
        >
          <UIcon
            :name="p.value === 'paid' ? 'i-lucide-coins' : p.value === 'free' ? 'i-lucide-gift' : 'i-lucide-circle-dollar-sign'"
            class="size-3 shrink-0"
          />
          {{ p.label }}
        </button>
        <span class="h-4 w-px shrink-0 bg-default" />
        <button
          type="button"
          class="inline-flex h-7 items-center gap-1 rounded-full px-2.5 text-[11px] font-medium transition-colors"
          :class="chipClass(category === null)"
          @click="category = null"
        >
          <UIcon name="i-lucide-layout-grid" class="size-3 shrink-0" />
          {{ t('marketplace.allCategories') }}
        </button>
        <button
          v-for="c in WIDGET_CATEGORIES"
          :key="c"
          type="button"
          class="inline-flex h-7 items-center gap-1 rounded-full px-2.5 text-[11px] font-medium capitalize transition-colors"
          :class="chipClass(category === c)"
          @click="category = category === c ? null : c"
        >
          <UIcon :name="categoryIcon(c)" class="size-3 shrink-0" />
          {{ categoryLabel(c) }}
        </button>
      </div>

      <!-- Catalogue -->
      <div class="min-h-0 flex-1 overflow-y-auto">
        <!-- Loading: card-shaped ghosts rather than a spinner, so the shelf keeps
             its shape while it fills and nothing jumps when the real cards land. -->
        <div v-if="loading && !rows.length" class="flex flex-col gap-1.5 pb-2" role="status">
          <span class="sr-only">{{ t('marketplace.loadingShelf') }}</span>
          <div
            v-for="i in 3"
            :key="i"
            class="ghost overflow-hidden rounded-[min(var(--radius-lg),0.75rem)] border border-default"
            :style="{ '--i': i - 1 }"
            aria-hidden="true"
          >
            <div class="h-20 border-b border-default bg-elevated/40" />
            <div class="flex flex-col gap-1.5 p-2">
              <div class="h-3 w-1/2 rounded bg-elevated" />
              <div class="h-2 w-3/4 rounded bg-elevated/70" />
              <div class="flex items-center gap-1.5 pt-0.5">
                <div class="size-4 shrink-0 rounded-full bg-elevated" />
                <div class="h-2 w-20 rounded bg-elevated/70" />
              </div>
            </div>
          </div>
        </div>

        <!-- Empty: the animated shelf art, and whichever way out actually applies —
             lift a filter, or publish the first one of these. -->
        <MarketplaceEmptyShelf
          v-else-if="!rows.length"
          :key="kind"
          :kind="kind as AssetKind"
          :filtered="hasFilters"
          :chips="filterChips"
          :suggestions="suggestedKinds"
          @clear="clearFilters"
          @lift="liftFilter"
          @pick="(next: AssetKind) => (kind = next)"
        />

        <div v-else class="flex flex-col gap-1.5 pb-2">
          <div
            v-for="row in rows"
            :key="row.assetId"
            class="overflow-hidden rounded-[min(var(--radius-lg),0.75rem)] border transition-colors"
            :class="isLocked(row) ? 'border-primary/30 hover:border-primary/50' : 'border-default hover:border-accented'"
          >
            <!-- Locked: the pitch, with the price front and centre. Nothing that
                 could be reconstructed into the asset is on this card. -->
            <div
              v-if="isLocked(row)"
              class="flex items-center gap-2.5 border-b border-default bg-primary/5 p-2.5"
            >
              <!-- The author's own cover shot, when they gave one: the whole point
                   of a locked card is to show what you would be buying, and a
                   screenshot does that without shipping the product. -->
              <span
                v-if="row.cover?.type === 'image'"
                class="size-9 shrink-0 overflow-hidden rounded-full border border-default"
              >
                <img :src="row.cover.url" alt="" class="size-full object-cover" loading="lazy">
              </span>
              <!-- A theme still shows its swatch: four colours identify it without
                   giving away the look. -->
              <span
                v-else-if="themePreview(row)?.swatch?.length"
                class="flex size-9 shrink-0 overflow-hidden rounded-full border border-default"
                aria-hidden="true"
              >
                <span
                  v-for="(color, i) in themePreview(row)!.swatch.slice(0, 4)"
                  :key="i"
                  class="flex-1"
                  :style="{ background: color }"
                />
              </span>
              <span
                v-else
                class="flex size-9 shrink-0 items-center justify-center rounded-full bg-primary/10"
              >
                <UIcon name="i-lucide-lock" class="size-4 text-primary" />
              </span>
              <div class="min-w-0 flex-1">
                <p class="flex items-center gap-1 text-[12px] font-semibold text-highlighted">
                  <UiSolanaMark :size="12" />
                  {{ formatUsdc(row.priceUsdc) }}
                </p>
                <p class="truncate text-[10px] leading-4 text-muted">{{ t('marketplace.lockedHint') }}</p>
              </div>
              <UButton
                :label="t('marketplace.buyFor', { price: formatUsdc(row.priceUsdc) })"
                icon="i-lucide-coins"
                color="primary"
                size="xs"
                :disabled="!!busy"
                @click="openCheckout(row)"
              />
            </div>

            <!-- Widgets: the live sandbox preview. Click for the interactive version. -->
            <button
              v-else-if="widgetPreview(row)"
              type="button"
              class="group/preview relative block h-28 w-full cursor-zoom-in border-b border-default"
              :aria-label="t('marketplace.expandPreview')"
              @click="openPreview(row)"
            >
              <CommunityWidgetPreview
                :post-id="row.assetId"
                :artifact="widgetPreview(row)!"
                compact
                class="pointer-events-none h-full w-full"
              />
              <span
                class="absolute right-1.5 top-1.5 flex size-6 items-center justify-center rounded-full border border-default bg-default/90 opacity-0 shadow-sm backdrop-blur transition-opacity group-hover/preview:opacity-100"
              >
                <UIcon name="i-lucide-maximize-2" class="size-3 text-muted" />
              </span>
            </button>

            <!-- Screens: the layout wireframe. -->
            <div v-else-if="screenPreview(row)" class="border-b border-default p-1.5">
              <MarketplaceLayoutPreview :boxes="screenPreview(row)!.boxes" />
            </div>

            <!-- Workspaces: one wireframe per screen. -->
            <div v-else-if="workspacePreview(row)" class="flex gap-1 border-b border-default p-1.5">
              <MarketplaceLayoutPreview
                v-for="(screen, i) in workspacePreview(row)!.screens.slice(0, 4)"
                :key="i"
                :boxes="screen.boxes"
                dense
                class="min-w-0 flex-1"
              />
              <div
                v-if="workspacePreview(row)!.screens.length > 4"
                class="flex w-8 shrink-0 items-center justify-center rounded-md border border-dashed border-default text-[10px] font-medium text-dimmed"
              >
                +{{ workspacePreview(row)!.screens.length - 4 }}
              </div>
            </div>

            <!-- Bots: the spec read back — processor, keyless source, cadence. -->
            <div v-else-if="botPreview(row)" class="flex items-center gap-2 border-b border-default p-2">
              <span class="flex size-8 shrink-0 items-center justify-center rounded-full bg-primary/10">
                <UIcon :name="botIcon(botPreview(row)!)" class="size-4 text-primary" />
              </span>
              <div class="min-w-0 flex-1">
                <p class="truncate text-[11px] font-medium text-highlighted">{{ botProcessorLabel(botPreview(row)!) }}</p>
                <p class="truncate font-mono text-[10px] text-muted">{{ botSourceLine(botPreview(row)!) }}</p>
                <!-- Account/wallet bots travel without the author's private source —
                     the installer plugs in their own connection or address. -->
                <p v-if="botNeedsSetup(botPreview(row)!)" class="truncate text-[10px] text-warning">
                  {{ t('marketplace.botNeedsSetup') }}
                </p>
              </div>
              <span class="shrink-0 rounded-full bg-elevated px-2 py-0.5 text-[10px] font-medium tabular-nums text-muted">
                {{ t('bots.every') }} {{ botPreview(row)!.schedule }}
              </span>
            </div>

            <!-- Agents: the harness read back — model, tools, cadence. -->
            <div v-else-if="agentPreview(row)" class="flex items-center gap-2 border-b border-default p-2">
              <span
                class="flex size-8 shrink-0 items-center justify-center rounded-full"
                :style="{ backgroundColor: (agentPreview(row)!.accent ?? '#6366f1') + '1a' }"
              >
                <UIcon
                  :name="agentPreview(row)!.icon || 'i-lucide-brain-circuit'"
                  class="size-4"
                  :style="{ color: agentPreview(row)!.accent ?? undefined }"
                />
              </span>
              <div class="min-w-0 flex-1">
                <p class="truncate text-[11px] font-medium text-highlighted">
                  {{ (agentPreview(row)!.model || 'claude').replace(/^claude-/, '') }}
                </p>
                <p class="truncate text-[10px] text-muted">
                  {{ agentToolLabels(agentPreview(row)!).join(', ') || t('agents.deployCtl.noTools') }}
                </p>
                <p v-if="agentNeedsSetup(agentPreview(row)!)" class="truncate text-[10px] text-warning">
                  {{ t('marketplace.agentNeedsSetup') }}
                </p>
              </div>
              <span class="shrink-0 rounded-full bg-elevated px-2 py-0.5 text-[10px] font-medium tabular-nums text-muted">
                {{ agentPreview(row)!.cadence }}
              </span>
            </div>

            <!-- Themes: the swatch, big enough to judge. -->
            <div v-else-if="themePreview(row)" class="flex items-center gap-2 border-b border-default p-2">
              <span
                class="flex h-9 w-16 shrink-0 overflow-hidden rounded-md border border-default"
                aria-hidden="true"
              >
                <span
                  v-for="(color, i) in themePreview(row)!.swatch.slice(0, 4)"
                  :key="i"
                  class="flex-1"
                  :style="{ background: color }"
                />
              </span>
              <p class="min-w-0 flex-1 truncate text-[11px] text-muted">{{ t('marketplace.themeContents') }}</p>
            </div>

            <div class="p-2">
              <div class="flex items-start gap-2">
                <div class="min-w-0 flex-1">
                  <!-- The title is the way to the listing's own page — the same
                       thing a `?market=<id>` link opens, so a card and a shared
                       link never lead anywhere different. -->
                  <button
                    type="button"
                    class="block max-w-full truncate text-left text-xs font-semibold text-highlighted transition-colors hover:text-primary"
                    @click="openMarketItem(row.assetId)"
                  >
                    {{ row.title || t(`marketplace.kinds.${row.kind}`) }}
                  </button>
                  <p class="truncate text-[10px] text-dimmed">{{ contents(row) }}</p>
                  <p v-if="row.description" class="mt-0.5 line-clamp-2 text-[11px] leading-4 text-muted">
                    {{ row.description }}
                  </p>
                </div>
                <div class="flex shrink-0 flex-col items-end gap-1">
                  <!-- Price badge: on every priced card, including ones you own, so
                       "what does this cost" is never a question you have to click. -->
                  <span
                    v-if="row.priceUsdc > 0"
                    class="rounded-full px-2 py-0.5 text-[10px] font-semibold tabular-nums"
                    :class="row.owned ? 'bg-elevated text-muted' : 'bg-primary/10 text-primary'"
                  >
                    {{ row.owned ? t('marketplace.owned') : formatUsdc(row.priceUsdc) }}
                  </span>
                  <span
                    v-if="row.category"
                    class="rounded-full bg-primary/10 px-2 py-0.5 text-[10px] font-medium capitalize text-primary"
                  >
                    {{ categoryLabel(row.category) }}
                  </span>
                  <span
                    v-if="row.subcategory"
                    class="rounded-full bg-elevated px-2 py-0.5 text-[10px] font-medium text-muted"
                  >
                    {{ row.subcategory }}
                  </span>
                </div>
              </div>

              <div v-if="rowTags(row).length" class="mt-1 flex flex-wrap gap-1">
                <span
                  v-for="tag in rowTags(row)"
                  :key="tag"
                  class="rounded bg-elevated px-1.5 py-0.5 text-[10px] text-muted"
                >#{{ tag }}</span>
              </div>

              <!-- Provenance: version, remake credit, and the way into the full history. -->
              <div class="mt-1.5 flex items-center gap-1.5">
                <UAvatar :src="row.authorAvatarUrl ?? undefined" :alt="authorName(row)" size="3xs" />
                <div class="min-w-0 flex-1">
                  <p class="truncate text-[10px] text-dimmed">
                    {{ authorName(row) }}
                    <template v-if="row.isRemake">
                      · {{ t('marketplace.remakeOf', { name: row.originAuthorUsername }) }}
                    </template>
                  </p>
                </div>
                <button
                  type="button"
                  class="flex shrink-0 items-center gap-0.5 rounded-full bg-elevated px-1.5 py-px text-[10px] font-semibold tabular-nums text-muted transition-colors hover:text-highlighted"
                  :aria-label="t('marketplace.history.open')"
                  @click="openHistory(row)"
                >
                  <UIcon name="i-lucide-git-branch" class="size-3" />
                  v{{ row.version }}
                  <span v-if="row.lineageSize > 1" class="text-dimmed">/{{ row.lineageSize }}</span>
                </button>
                <span v-if="row.installCount" class="shrink-0 text-[10px] tabular-nums text-dimmed">
                  {{ t('community.artifact.installs', { n: row.installCount }) }}
                </span>

                <!-- Buy replaces the add actions until it is paid for. -->
                <UButton
                  v-if="isLocked(row)"
                  :label="t('marketplace.buyShort')"
                  icon="i-lucide-coins"
                  color="primary"
                  variant="soft"
                  size="3xs"
                  :disabled="!!busy"
                  @click="openCheckout(row)"
                />
                <template v-else>
                  <!-- Bots, agents and themes install into exactly one place, so
                       they get a single Add. -->
                  <UTooltip v-if="!isSingleTarget(row)" :text="t('community.artifact.add')">
                    <UButton
                      icon="i-lucide-library"
                      color="neutral"
                      variant="soft"
                      size="3xs"
                      square
                      :loading="busy === `library:${row.assetId}`"
                      :disabled="!!busy"
                      :aria-label="t('community.artifact.add')"
                      @click="addToLibrary(row)"
                    />
                  </UTooltip>
                  <UTooltip :text="addLabel[row.kind]">
                    <UButton
                      icon="i-lucide-plus"
                      color="primary"
                      variant="soft"
                      size="3xs"
                      square
                      :loading="busy === `canvas:${row.assetId}` || busy === `library:${row.assetId}`"
                      :disabled="!!busy"
                      :aria-label="addLabel[row.kind]"
                      @click="isSingleTarget(row) ? addToLibrary(row) : addToCanvas(row)"
                    />
                  </UTooltip>
                </template>
              </div>
            </div>
          </div>

          <div v-if="!done" class="flex justify-center py-2">
            <UButton
              :label="t('marketplace.loadMore')"
              color="neutral"
              variant="ghost"
              size="3xs"
              :loading="loading"
              @click="fetchPage(false)"
            />
          </div>
        </div>
      </div>
    </template>

    <!-- Expanded widget preview: the widget runs full-size and INTERACTIVE here.
         Fixed corner radius — themed radius must never clip the header. -->
    <Teleport to="body">
      <div
        v-if="expanded"
        class="fixed inset-0 z-[70] flex items-center justify-center bg-black/40 p-4"
        @click.self="expanded = null"
      >
        <div class="flex h-[min(80vh,34rem)] w-[min(46rem,100%)] flex-col overflow-hidden rounded-[0.75rem] border border-default bg-default shadow-2xl">
          <div class="flex shrink-0 items-center gap-2 border-b border-default px-3 py-2">
            <UIcon name="i-lucide-box" class="size-4 shrink-0 text-muted" />
            <p class="min-w-0 flex-1 truncate text-sm font-semibold text-highlighted">
              {{ expanded.title || t('community.artifact.widget') }}
            </p>
            <span
              v-if="expanded.category"
              class="shrink-0 rounded-full bg-primary/10 px-2 py-0.5 text-[10px] font-medium capitalize text-primary"
            >
              {{ categoryLabel(expanded.category) }}
            </span>
            <UButton
              icon="i-lucide-x"
              color="neutral"
              variant="ghost"
              size="xs"
              square
              :aria-label="t('marketplace.closePreview')"
              @click="expanded = null"
            />
          </div>

          <!-- Distinct id suffix: the card strip already runs this asset's preview,
               and two runtimes must not share a widget id. -->
          <CommunityWidgetPreview
            :post-id="`${expanded.assetId}:zoom`"
            :artifact="widgetPreview(expanded)!"
            class="min-h-0 flex-1"
          />

          <div class="flex shrink-0 items-center gap-2 border-t border-default px-3 py-2">
            <UAvatar :src="expanded.authorAvatarUrl ?? undefined" :alt="authorName(expanded)" size="3xs" />
            <p class="min-w-0 flex-1 truncate text-[11px] text-muted">
              <span class="text-dimmed">{{ authorName(expanded) }}</span>
              <template v-if="expanded.description"> — {{ expanded.description }}</template>
            </p>
            <UButton
              icon="i-lucide-library"
              color="neutral"
              variant="soft"
              size="xs"
              :label="t('community.artifact.add')"
              :loading="busy === `library:${expanded.assetId}`"
              :disabled="!!busy"
              @click="addToLibrary(expanded)"
            />
            <UButton
              icon="i-lucide-plus"
              color="primary"
              size="xs"
              :label="t('community.artifact.addToCanvas')"
              :loading="busy === `canvas:${expanded.assetId}`"
              :disabled="!!busy"
              @click="addToCanvas(expanded)"
            />
          </div>
        </div>
      </div>
    </Teleport>

    <MarketplaceAssetHistory
      v-model:open="historyOpen"
      :asset-id="historyAsset?.assetId ?? null"
      :kind="historyAsset?.kind ?? 'widget'"
      :current-asset-id="historyAsset?.assetId ?? null"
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
}
</style>

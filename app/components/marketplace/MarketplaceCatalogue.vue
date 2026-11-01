<script setup lang="ts">
// The body of the Marketplace panel: a browsable catalogue of everything the
// community publishes — WIDGETS, SCREENS (a complete dashboard configuration),
// WORKSPACES (several screens), BOTS (cloud automations, installed paused into the
// viewer's fleet), AGENTS (a described harness, installed undeployed) and THEMES
// (an appearance snapshot, installed but never auto-applied) — with category chips,
// text search, connector filter, a free/paid filter and install/recency sort.
// Seller/buyer ledgers live in the panel's Store view (MarketplaceMyListings).
//
// It is a UNIFORM GRID, not a list. A single column gave a four-colour theme swatch
// exactly as much room as a live trading widget somebody is deciding whether to buy,
// which is the wrong allocation in both directions — so every card is the same fixed
// size and always leads with a picture (the widget's own preview, an author's cover
// shot, a layout wireframe, a theme's swatch). Column count follows the panel's own
// width; see MarketplaceAssetCard for what each card shows.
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
import type { WidgetArtifact } from '~/types/profileFeed'
import type { CatalogueAsset } from '~/composables/marketplace/useMarketplaceAssets'

const { t } = useI18n({ useScope: 'global' })
const { browse, connectors: browseConnectors } = useMarketplaceAssets()
const { installOrPrice } = useAssetInstall()
const { userId } = useAuth()
const entitlements = useEntitlements()

// Bubbles the shelf scroller so the panel can fold the Live strip and give the
// grid its height back the moment someone starts browsing.
const emit = defineEmits<{ scroll: [event: Event] }>()

const PAGE = 24

const kind = ref<AssetKind>('widget')
const query = ref('')
const category = ref<string | null>(null)
// Price + category chips are a lot of chrome for a first open — collapsed
// behind one row until asked for. Persists like the live strip above: someone
// who never wants the facets should only have to fold them once.
const categoriesOpen = usePersistedBooleanState('nexow-marketplace-categories-open', false)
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
  const ticket = ++seq
  loading.value = true
  try {
    const page = await browse({
      kind: kind.value,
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
  if (loading.value || rows.value.length) return
  void probeShelves()
})

const connectorItems = ref<{ value: string; label: string }[]>([])
async function loadConnectors() {
  const found = await browseConnectors(kind.value)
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
  void fetchPage(true)
  void loadConnectors()
})
// Another surface can send someone straight to a shelf ("browse themes" from
// Settings → Themes). The request is consumed once so it does not re-hijack the tab on
// every reopen.
const { marketplaceTab, marketplaceKind, marketplaceQuery, openMarketItem } = useMarketplacePanel()
watch(
  marketplaceTab,
  (requested) => {
    if (!requested) return
    if ((ASSET_KINDS as readonly string[]).includes(requested)) {
      kind.value = requested as AssetKind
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
  ASSET_KINDS.map((k) => ({
    value: k,
    label: t(`marketplace.kinds.${k}`),
    icon: ASSET_ICONS[k]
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

const activePriceLabel = computed(() =>
  priceFilter.value === 'all'
    ? null
    : (priceItems.value.find((p) => p.value === priceFilter.value)?.label ?? null)
)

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

// ---- The grid -------------------------------------------------------------------
//
// Columns follow the PANEL, not the viewport: this is a side panel whose width the
// user drags, so a media query would answer about the wrong element.

const grid = ref<HTMLElement | null>(null)
// 240px is the narrowest a card can be and still fit its picture, its title, a
// readable description and its two actions without crowding.
const { columns } = useGridColumns(grid, { minCardPx: 240, gapPx: 6 })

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
  // A fresh list (filter, sort, kind) starts over from the first rows; more pages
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
  const target = pendingTarget.value ?? (isSingleTarget(row) ? 'library' : 'canvas')
  await install(row, target)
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
  <div class="flex h-full min-h-0 flex-col p-2">
    <!-- Money that has moved but not landed. Above the tabs, because it outranks
         browsing: it is the one thing here the viewer has already paid for. -->
    <MarketplacePendingPayments />

    <!-- What kind of asset to browse. Not a .chrome-panel-subheader (it sits mid-panel,
         below the pending-payments strip), so the row rule comes from
         .chrome-tab-rule-glow directly instead. -->
    <UiSegmentedControl
      v-model="kind"
      variant="tabs"
      fill
      :items="kindItems"
      class="chrome-tab-rule-glow mb-2 shrink-0"
    />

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
    </div>

    <!-- Price + category chips fold behind one summary so the shelf keeps its
         first screen for browsing rather than for facets. -->
    <details
      class="marketplace-category-group mb-2 shrink-0"
      :open="categoriesOpen"
      @toggle="categoriesOpen = ($event.currentTarget as HTMLDetailsElement).open"
    >
      <summary class="marketplace-category-summary">
        <span class="flex min-w-0 items-center gap-1.5">
          <UIcon name="i-lucide-sliders-horizontal" class="size-3 shrink-0" />
          <span class="truncate">{{ t('marketplace.filtersLabel') }}</span>
          <span
            v-if="activePriceLabel"
            class="truncate rounded bg-primary/10 px-1.5 py-px text-[10px] font-medium text-primary"
          >{{ activePriceLabel }}</span>
          <span
            v-if="category"
            class="truncate rounded bg-primary/10 px-1.5 py-px text-[10px] font-medium capitalize text-primary"
          >{{ categoryLabel(category) }}</span>
        </span>
        <UIcon name="i-lucide-chevron-down" class="marketplace-category-chevron size-3 shrink-0 text-dimmed" />
      </summary>
      <!-- Sort on its own line: only two options, so a full row of chips reads
           faster than a dropdown and keeps this fold to buttons throughout. -->
      <div class="flex flex-wrap items-center gap-1.5 border-b border-default px-1 pb-1.5 pt-1">
        <button
          v-for="s in sortItems"
          :key="s.value"
          type="button"
          class="inline-flex h-7 items-center gap-1 rounded-full px-2.5 text-[11px] font-medium transition-colors"
          :class="chipClass(sort === s.value)"
          @click="sort = s.value"
        >
          <UIcon :name="s.value === 'recent' ? 'i-lucide-clock' : 'i-lucide-flame'" class="size-3 shrink-0" />
          {{ s.label }}
        </button>
      </div>
      <div class="flex flex-wrap items-center gap-1.5 px-1 pb-1.5 pt-1">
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
    </details>

    <!-- Catalogue: a uniform grid whose column count follows the panel's own width. -->
    <div class="relative min-h-0 flex-1 overflow-y-auto" @scroll.passive="emit('scroll', $event)">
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

      <!-- Loading: card-shaped ghosts rather than a spinner, so the shelf keeps
           its shape while it fills and nothing jumps when the real cards land. -->
      <div
        v-if="loading && !rows.length"
        ref="grid"
        class="marketplace-grid grid gap-1.5 pb-2"
        :style="{ gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))` }"
        role="status"
      >
        <span class="sr-only">{{ t('marketplace.loadingShelf') }}</span>
        <div
          v-for="i in ghostCount"
          :key="i"
          class="ghost flex h-full flex-col overflow-hidden rounded-[min(var(--radius-lg),0.75rem)] border border-default"
          :style="{ '--i': i - 1 }"
          aria-hidden="true"
        >
          <div class="aspect-square w-full shrink-0 border-b border-default bg-elevated/40" />
          <div class="flex shrink-0 flex-col gap-1 p-2">
            <div class="h-3 w-1/2 rounded bg-elevated" />
            <div class="h-2 w-3/4 rounded bg-elevated/70" />
            <div class="h-2 w-full rounded bg-elevated/60" />
            <div class="flex items-center gap-1.5 pt-0.5">
              <div class="size-4 shrink-0 rounded-full bg-elevated" />
              <div class="h-2 w-16 rounded bg-elevated/70" />
            </div>
          </div>
        </div>
      </div>

      <!-- Empty: the animated shelf art, and whichever way out actually applies —
           lift a filter, or publish the first one of these. -->
      <MarketplaceEmptyShelf
        v-else-if="!rows.length"
        :key="kind"
        :kind="kind"
        :filtered="hasFilters"
        :chips="filterChips"
        :suggestions="suggestedKinds"
        @clear="clearFilters"
        @lift="liftFilter"
        @pick="(next: AssetKind) => (kind = next)"
      />

      <template v-else>
        <div
          ref="grid"
          class="marketplace-grid grid gap-1.5 pb-2"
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
              :screen-preview="screenPreview(row)"
              :workspace-preview="workspacePreview(row)"
              :bot-preview="botPreview(row)"
              :agent-preview="agentPreview(row)"
              :theme-preview="themePreview(row)"
              @open="openMarketItem(row.assetId)"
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
/* Same fold language as the connections catalog facets: a quiet summary row that
   opens into chips, so the category list doesn't own the first screen. */
.marketplace-category-group {
  border: 1px solid transparent;
  border-radius: 0.375rem;
  background-color: color-mix(in oklch, var(--ui-bg-elevated, var(--ui-bg)) 24%, transparent);
}

.marketplace-category-group[open] {
  border-color: color-mix(in oklch, var(--ui-border) 76%, transparent);
  background-color: color-mix(in oklch, var(--ui-bg-elevated, var(--ui-bg)) 40%, transparent);
}

.marketplace-category-summary {
  display: flex;
  min-height: 1.75rem;
  cursor: pointer;
  list-style: none;
  align-items: center;
  justify-content: space-between;
  gap: 0.5rem;
  padding: 0.25rem 0.375rem;
  font-size: 0.6875rem;
  font-weight: 500;
  color: var(--ui-text-muted);
}

.marketplace-category-summary::-webkit-details-marker {
  display: none;
}

.marketplace-category-summary:hover {
  color: var(--ui-text);
}

.marketplace-category-chevron {
  transition: transform 0.16s ease;
}

.marketplace-category-group[open] .marketplace-category-chevron {
  transform: rotate(180deg);
}

/* Rows size to the card: a square picture (aspect-square on the media band) plus
   a short text block. Auto tracks keep the description from inheriting a tall
   empty band when the pitch is only one or two lines. */
.marketplace-grid {
  grid-auto-rows: auto;
  align-items: start;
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

  .marketplace-category-chevron {
    transition: none;
  }
}
</style>

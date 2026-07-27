<script setup lang="ts">
// The body of the Marketplace panel: a browsable catalogue of everything the
// community publishes — WIDGETS, SCREENS (a complete dashboard configuration),
// WORKSPACES (several screens) and BOTS (cloud automations, installed paused into
// the viewer's fleet) — with category chips, text search, connector filter and
// install/recency sort. Two more tabs sit outside the asset lineage: AGENTS is a
// coming-soon placeholder until agents become publishable, and THEMES browses the
// community appearance themes (the older shared_themes registry, the same cards
// as the Themes panel's Discover tab).
//
// Cards act directly (add to the canvas / save to the library) and every card carries
// its provenance: the version number, whether it is a remake, and a History button
// that opens the whole lineage. Data comes from browse_marketplace_assets, which
// returns ONE card per creator per lineage (their latest version) — so an author's
// update replaces their card while somebody else's remake stands beside it.
//
// Widget cards run a live sandbox preview (their payload is small and it is the only
// honest way to show a widget). Screens and workspaces show a layout wireframe: the
// catalogue never downloads their code — installing does.
import { notify } from '~/utils/notify'
import { WIDGET_CATEGORIES } from '~/codegen/metaContract'
import { PROVIDERS } from '~/connections'
import {
  ASSET_KINDS,
  parseAssetPreview,
  type AssetKind,
  type BotAssetPreview,
  type ScreenAssetPreview,
  type WorkspaceAssetPreview
} from '~/marketplace/assetTypes'
import { PROCESSOR_ICON, sourceSummary } from '~/bots/builder'
import { botNeedsSetup } from '~/marketplace/botAssets'
import type { ProcessorKind } from '~/bots/contract'
import type { WidgetArtifact } from '~/types/profileFeed'
import type { CatalogueAsset } from '~/composables/marketplace/useMarketplaceAssets'

const { t } = useI18n({ useScope: 'global' })
const { browse, connectors: browseConnectors } = useMarketplaceAssets()
const { installFromMarketplace } = useAssetInstall()

// The Themes tab rides the shared_themes registry (not the asset lineage): same
// store and install interaction as the Themes panel's Discover tab.
const themesStore = useThemes()
const { sharedThemes, sharedLoaded } = themesStore
const { installing: themeInstalling, install: installTheme, uninstall: uninstallTheme } = useSharedThemeInstall()

const PAGE = 24

// The tab strip carries two non-asset entries: 'agent' renders a coming-soon
// state and never queries; 'theme' browses the shared_themes registry through
// useThemes instead of the asset catalogue.
type CatalogueTab = AssetKind | 'agent' | 'theme'

const kind = ref<CatalogueTab>('widget')
const isAssetTab = computed(() => kind.value !== 'agent' && kind.value !== 'theme')
const query = ref('')
const category = ref<string | null>(null)
// 'all' sentinel: Reka UI select items reject an empty-string value.
const connector = ref<string>('all')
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
  if (kind.value === 'agent' || kind.value === 'theme') return
  const ticket = ++seq
  loading.value = true
  try {
    const page = await browse({
      kind: kind.value,
      query: query.value,
      category: category.value,
      connector: connector.value === 'all' ? null : connector.value,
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

const connectorItems = ref<{ value: string; label: string }[]>([])
async function loadConnectors() {
  if (kind.value === 'agent' || kind.value === 'theme') return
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
watch([category, sort, connector], () => fetchPage(true))
// Switching kind resets the facets: a connector that exists for widgets may not for
// workspaces, and a stale filter would show an empty catalogue for no visible reason.
// The non-asset tabs clear the rows so returning to a real kind starts from a clean
// fetch: agents is a static placeholder, themes lazily loads its own registry.
watch(kind, () => {
  connector.value = 'all'
  category.value = null
  if (kind.value === 'agent' || kind.value === 'theme') {
    rows.value = []
    connectorItems.value = []
    if (kind.value === 'theme' && !themesStore.sharedLoaded.value) void themesStore.loadSharedThemes()
    return
  }
  void fetchPage(true)
  void loadConnectors()
})
onMounted(() => {
  void fetchPage(true)
  void loadConnectors()
})
onBeforeUnmount(() => {
  if (timer) clearTimeout(timer)
})

const TAB_ICON: Record<CatalogueTab, string> = {
  widget: 'i-lucide-box',
  screen: 'i-lucide-layout-dashboard',
  workspace: 'i-lucide-layers',
  bot: 'i-lucide-bot',
  agent: 'i-lucide-brain-circuit',
  theme: 'i-lucide-swatch-book'
}

const kindItems = computed(() =>
  ([...ASSET_KINDS, 'agent', 'theme'] as CatalogueTab[]).map((k) => ({
    value: k,
    label: t(`marketplace.kinds.${k}`),
    icon: TAB_ICON[k]
  }))
)

const sortItems = computed(() => [
  { value: 'installs' as const, label: t('marketplace.sortInstalls') },
  { value: 'recent' as const, label: t('marketplace.sortRecent') }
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
function widgetPreview(row: CatalogueAsset): WidgetArtifact | null {
  return row.kind === 'widget' ? ((previewOf(row) as WidgetArtifact | null) ?? null) : null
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

/** Bot card lines: processor label + icon (falling back for a processor this
 *  build doesn't know) and the keyless source summary. */
function botProcessorLabel(bot: BotAssetPreview): string {
  return t(`bots.proc.${bot.processor}`, bot.processor)
}
function botIcon(bot: BotAssetPreview): string {
  return PROCESSOR_ICON[bot.processor as ProcessorKind] ?? 'i-lucide-bot'
}
function botSourceLine(bot: BotAssetPreview): string {
  return sourceSummary(bot.source)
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

const categoryChipClass = (active: boolean) =>
  active
    ? 'bg-elevated text-highlighted ring-1 ring-inset ring-accented'
    : 'bg-elevated/50 text-muted ring-1 ring-inset ring-default hover:bg-elevated hover:text-highlighted'

function authorName(row: CatalogueAsset): string {
  return row.authorDisplayName || row.authorUsername || t('community.post.unnamed')
}

function rowTags(row: CatalogueAsset): string[] {
  return Array.isArray(row.tags)
    ? (row.tags as unknown[]).filter((x): x is string => typeof x === 'string').slice(0, 4)
    : []
}

/** What a card says it contains, under its title. */
function contents(row: CatalogueAsset): string {
  if (row.kind === 'bot') {
    const preview = botPreview(row)
    return preview
      ? `${t('marketplace.botContents')} · ${t('bots.every')} ${preview.schedule}`
      : t('marketplace.botContents')
  }
  if (row.kind === 'screen') {
    const preview = screenPreview(row)
    return t('library.screens.widgetCount', { n: preview?.widgetCount ?? 0 }, preview?.widgetCount ?? 0)
  }
  if (row.kind === 'workspace') {
    const preview = workspacePreview(row)
    const screens = preview?.screenCount ?? 0
    const widgets = (preview?.screens ?? []).reduce((n, s) => n + s.widgetCount, 0)
    return `${t('library.workspaces.screenCount', { n: screens }, screens)} · ${t('library.screens.widgetCount', { n: widgets }, widgets)}`
  }
  return t('community.artifact.widget')
}

// ---- Installing --------------------------------------------------------------

async function install(row: CatalogueAsset, target: 'canvas' | 'library') {
  if (busy.value) return
  busy.value = `${target}:${row.assetId}`
  try {
    const kind = await installFromMarketplace(row.assetId, target)
    if (!kind) throw new Error('unavailable')
    row.installCount += 1
    notify({
      level: 'success',
      title: kind === 'bot'
        ? t('marketplace.botAdded')
        : target === 'canvas' ? t('community.artifact.deployed') : t('community.artifact.added')
    })
  } catch {
    notify({
      level: 'error',
      title: row.kind === 'bot'
        ? t('marketplace.botAddFailed')
        : target === 'canvas' ? t('community.artifact.deployFailed') : t('community.artifact.addFailed')
    })
  } finally {
    busy.value = null
  }
}

const addToCanvas = (row: CatalogueAsset) => install(row, 'canvas')
const addToLibrary = (row: CatalogueAsset) => install(row, 'library')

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

const addLabel = computed(() => ({
  widget: t('community.artifact.addToCanvas'),
  screen: t('marketplace.addScreen'),
  workspace: t('marketplace.addWorkspace'),
  bot: t('marketplace.addBot')
}))
</script>

<template>
  <div class="flex h-full min-h-0 flex-col p-2">
    <!-- What kind of asset to browse. -->
    <UiSegmentedControl
      v-model="kind"
      variant="tabs"
      fill
      :items="kindItems"
      class="mb-2 shrink-0"
    />

    <!-- Agents: not publishable yet — this tab only announces they will be. No
         queries fire while it is selected. -->
    <div
      v-if="kind === 'agent'"
      class="flex min-h-0 flex-1 flex-col items-center justify-center gap-3 p-8 text-center"
    >
      <span class="flex size-14 items-center justify-center rounded-2xl border border-dashed border-accented bg-elevated/50">
        <UIcon name="i-lucide-brain-circuit" class="size-7 text-muted" />
      </span>
      <span class="rounded-full bg-primary/10 px-2.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-primary">
        {{ t('marketplace.agentsSoon.badge') }}
      </span>
      <p class="text-sm font-semibold text-highlighted">{{ t('marketplace.agentsSoon.title') }}</p>
      <p class="max-w-[26rem] text-[12px] leading-snug text-muted">{{ t('marketplace.agentsSoon.body') }}</p>
    </div>

    <!-- Themes: the community appearance themes, straight from shared_themes —
         the same cards as the Themes panel's Discover tab. -->
    <div v-else-if="kind === 'theme'" class="min-h-0 flex-1 overflow-y-auto">
      <div v-if="!sharedLoaded" class="flex justify-center py-8">
        <UIcon name="i-lucide-loader-circle" class="size-5 animate-spin text-dimmed" />
      </div>
      <div v-else-if="!sharedThemes.length" class="flex flex-col items-center gap-2 p-8 text-center">
        <UIcon name="i-lucide-swatch-book" class="size-8 text-dimmed" />
        <p class="text-sm text-muted">{{ t('themes.discoverEmpty') }}</p>
      </div>
      <div v-else class="flex flex-col gap-1.5 pb-2">
        <ThemesSharedThemeCard
          v-for="shared in sharedThemes"
          :key="shared.id"
          :shared="shared"
          :installing="themeInstalling === shared.id"
          @install="installTheme(shared.id)"
          @uninstall="uninstallTheme(shared.id)"
        />
      </div>
    </div>

    <!-- Search + sort -->
    <div v-if="isAssetTab" class="flex shrink-0 items-center gap-1 pb-1.5">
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

    <!-- Category chips — wrap so every filter stays visible (no horizontal scroll). -->
    <div v-if="isAssetTab" class="flex shrink-0 flex-wrap items-center gap-1.5 pb-2">
      <button
        type="button"
        class="inline-flex h-7 items-center gap-1 rounded-full px-2.5 text-[11px] font-medium transition-colors"
        :class="categoryChipClass(category === null)"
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
        :class="categoryChipClass(category === c)"
        @click="category = category === c ? null : c"
      >
        <UIcon :name="categoryIcon(c)" class="size-3 shrink-0" />
        {{ categoryLabel(c) }}
      </button>
    </div>

    <!-- Catalogue -->
    <div v-if="isAssetTab" class="min-h-0 flex-1 overflow-y-auto">
      <div v-if="loading && !rows.length" class="flex justify-center py-8">
        <UIcon name="i-lucide-loader-circle" class="size-5 animate-spin text-dimmed" />
      </div>

      <div v-else-if="!rows.length" class="flex flex-col items-center gap-2 p-8 text-center">
        <UIcon name="i-lucide-store" class="size-8 text-dimmed" />
        <p class="text-sm text-muted">{{ t(`marketplace.empty.${kind}`) }}</p>
      </div>

      <div v-else class="flex flex-col gap-1.5 pb-2">
        <div
          v-for="row in rows"
          :key="row.assetId"
          class="overflow-hidden rounded-[min(var(--radius-lg),0.75rem)] border border-default transition-colors hover:border-accented"
        >
          <!-- Widgets: the live sandbox preview. Click for the interactive version. -->
          <button
            v-if="widgetPreview(row)"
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

          <div class="p-2">
            <div class="flex items-start gap-2">
              <div class="min-w-0 flex-1">
                <p class="truncate text-xs font-semibold text-highlighted">
                  {{ row.title || t(`marketplace.kinds.${row.kind}`) }}
                </p>
                <p class="truncate text-[10px] text-dimmed">{{ contents(row) }}</p>
                <p v-if="row.description" class="mt-0.5 line-clamp-2 text-[11px] leading-4 text-muted">
                  {{ row.description }}
                </p>
              </div>
              <span
                v-if="row.category"
                class="shrink-0 rounded-full bg-primary/10 px-2 py-0.5 text-[10px] font-medium capitalize text-primary"
              >
                {{ categoryLabel(row.category) }}
              </span>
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
              <!-- A bot has no canvas/library split — a single Add recreates it
                   (paused) in the viewer's fleet. -->
              <UTooltip v-if="row.kind !== 'bot'" :text="t('community.artifact.add')">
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
                  :loading="busy === `canvas:${row.assetId}`"
                  :disabled="!!busy"
                  :aria-label="addLabel[row.kind]"
                  @click="addToCanvas(row)"
                />
              </UTooltip>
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
  </div>
</template>

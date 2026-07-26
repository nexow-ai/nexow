<script setup lang="ts">
// The body of the Marketplace panel: a browsable catalogue of everything the
// community publishes — WIDGETS, SCREENS (a complete dashboard configuration) and
// WORKSPACES (several screens) — with category chips, text search, connector filter
// and install/recency sort.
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
import { libraryInputFromArtifact } from '~/utils/community/widgetArtifact'
import { saveToLibrary } from '~/widgets/db'
import { PROVIDERS } from '~/connections'
import {
  ASSET_KINDS,
  originFromInstall,
  parseAssetPreview,
  parseScreenArtifact,
  parseWorkspaceArtifact,
  type AssetKind,
  type ScreenAssetPreview,
  type WorkspaceAssetPreview
} from '~/marketplace/assetTypes'
import type { WidgetArtifact } from '~/types/profileFeed'
import type { CatalogueAsset } from '~/composables/marketplace/useMarketplaceAssets'

const { t } = useI18n({ useScope: 'global' })
const { browse, connectors: browseConnectors, fetchForInstall } = useMarketplaceAssets()
const { deployWidgetArtifact } = useDashboards()
const { loadLibrary } = useWidgetLibrary()
const { addScreenEntry } = useScreenLibrary()
const { addWorkspaceEntry } = useWorkspaceLibrary()
const { installScreen, installWorkspace } = useAssetInstall()

const PAGE = 24

const kind = ref<AssetKind>('widget')
const query = ref('')
const category = ref<string | null>(null)
// 'all' sentinel: Reka UI select items reject an empty-string value.
const connector = ref<string>('all')
const sort = ref<'installs' | 'recent'>('installs')
const rows = ref<CatalogueAsset[]>([])
const loading = ref(false)
const done = ref(false)
const busy = ref<string | null>(null)

async function fetchPage(reset: boolean) {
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
    rows.value = reset ? page : [...rows.value, ...page]
    done.value = page.length < PAGE
  } catch {
    if (reset) rows.value = []
    done.value = true
  } finally {
    loading.value = false
  }
}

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
watch([category, sort, connector], () => fetchPage(true))
// Switching kind resets the facets: a connector that exists for widgets may not for
// workspaces, and a stale filter would show an empty catalogue for no visible reason.
watch(kind, () => {
  connector.value = 'all'
  category.value = null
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

const kindItems = computed(() =>
  ASSET_KINDS.map((k) => ({
    value: k,
    label: t(`marketplace.kinds.${k}`),
    icon: k === 'widget' ? 'i-lucide-box' : k === 'screen' ? 'i-lucide-layout-dashboard' : 'i-lucide-layers'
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

function categoryLabel(slug: string): string {
  return t(`widget.categories.${slug}`, slug)
}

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

/** Pull the runnable payload (and count the install). */
async function pull(row: CatalogueAsset) {
  const result = await fetchForInstall(row.assetId)
  if (result) row.installCount += 1
  return result
}

async function addToCanvas(row: CatalogueAsset) {
  if (busy.value) return
  busy.value = `canvas:${row.assetId}`
  try {
    const result = await pull(row)
    if (!result) throw new Error('unavailable')
    const origin = originFromInstall(result, Date.now())

    if (row.kind === 'widget') {
      const artifact = result.payload as WidgetArtifact
      await deployWidgetArtifact(artifact)
    } else if (row.kind === 'screen') {
      const artifact = parseScreenArtifact(result.payload)
      if (!artifact || !(await installScreen(artifact))) throw new Error('unusable')
      // A screen installed onto the canvas is also kept as a saved configuration, so
      // the provenance survives — the live canvas has nowhere to carry a stamp.
      await addScreenEntry({
        title: artifact.title || result.title,
        screen: artifact,
        meta: { description: result.description, category: result.category, tags: result.tags },
        origin
      })
    } else {
      const artifact = parseWorkspaceArtifact(result.payload)
      if (!artifact || !(await installWorkspace(artifact))) throw new Error('unusable')
      await addWorkspaceEntry({
        title: artifact.title || result.title,
        ...(artifact.icon ? { icon: artifact.icon } : {}),
        screens: artifact.screens,
        meta: { description: result.description, category: result.category, tags: result.tags },
        origin
      })
    }
    notify({ level: 'success', title: t('community.artifact.deployed') })
  } catch {
    notify({ level: 'error', title: t('community.artifact.deployFailed') })
  } finally {
    busy.value = null
  }
}

async function addToLibrary(row: CatalogueAsset) {
  if (busy.value) return
  busy.value = `library:${row.assetId}`
  try {
    const result = await pull(row)
    if (!result) throw new Error('unavailable')
    const origin = originFromInstall(result, Date.now())
    const meta = { description: result.description, category: result.category, tags: result.tags }

    if (row.kind === 'widget') {
      const artifact = result.payload as WidgetArtifact
      await saveToLibrary({ ...libraryInputFromArtifact(artifact), origin })
      await loadLibrary()
    } else if (row.kind === 'screen') {
      const artifact = parseScreenArtifact(result.payload)
      if (!artifact) throw new Error('unusable')
      await addScreenEntry({ title: artifact.title || result.title, screen: artifact, meta, origin })
    } else {
      const artifact = parseWorkspaceArtifact(result.payload)
      if (!artifact) throw new Error('unusable')
      await addWorkspaceEntry({
        title: artifact.title || result.title,
        ...(artifact.icon ? { icon: artifact.icon } : {}),
        screens: artifact.screens,
        meta,
        origin
      })
    }
    notify({ level: 'success', title: t('community.artifact.added') })
  } catch {
    notify({ level: 'error', title: t('community.artifact.addFailed') })
  } finally {
    busy.value = null
  }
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

const addLabel = computed(() => ({
  widget: t('community.artifact.addToCanvas'),
  screen: t('marketplace.addScreen'),
  workspace: t('marketplace.addWorkspace')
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

    <!-- Category chips -->
    <div class="flex shrink-0 items-center gap-1 overflow-x-auto pb-2">
      <button
        type="button"
        class="h-6 shrink-0 rounded-full px-2.5 text-[11px] font-medium transition-colors"
        :class="category === null
          ? 'bg-elevated text-highlighted ring-1 ring-inset ring-accented'
          : 'text-muted hover:bg-elevated/70 hover:text-highlighted'"
        @click="category = null"
      >
        {{ t('marketplace.allCategories') }}
      </button>
      <button
        v-for="c in WIDGET_CATEGORIES"
        :key="c"
        type="button"
        class="h-6 shrink-0 rounded-full px-2.5 text-[11px] font-medium capitalize transition-colors"
        :class="category === c
          ? 'bg-elevated text-highlighted ring-1 ring-inset ring-accented'
          : 'text-muted hover:bg-elevated/70 hover:text-highlighted'"
        @click="category = category === c ? null : c"
      >
        {{ categoryLabel(c) }}
      </button>
    </div>

    <!-- Catalogue -->
    <div class="min-h-0 flex-1 overflow-y-auto">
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
              <UTooltip :text="t('community.artifact.add')">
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

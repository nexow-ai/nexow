<script setup lang="ts">
// The Marketplace tab of the widgets panel: a browsable widget CATALOGUE —
// category chips, text search, install/recency sort — instead of the old raw
// post feed. Cards act directly: add a copy to the canvas or save to the
// library, riding the same import RPC as the feed's Add button so
// install_count keeps counting. Data comes from browse_widget_posts (public
// read, discover-feed visibility).
import { notify } from '~/utils/notify'
import { WIDGET_CATEGORIES } from '~/codegen/metaContract'
import { parseWidgetArtifact, libraryInputFromArtifact } from '~/utils/community/widgetArtifact'
import { saveToLibrary } from '~/widgets/db'
import { PROVIDERS } from '~/connections'
import type { Database, Json } from '~/types/database.types'
import type { WidgetArtifact } from '~/types/profileFeed'

const { t } = useI18n({ useScope: 'global' })
const supabase = useSupabaseClient<Database>()
const { deployWidgetArtifact } = useDashboards()
const { loadLibrary } = useWidgetLibrary()

/** Flat local row shape (deep Database index types blow up Vue's template
 *  inference — see ExistingMatches). */
interface CatalogueRow {
  post_id: string
  title: string | null
  description: string | null
  category: string | null
  tags: unknown
  connectors: unknown
  install_count: number
  created_at: string
  author_username: string | null
  author_display_name: string | null
  author_avatar_url: string | null
  artifact: unknown
}

const PAGE = 24

const query = ref('')
const category = ref<string | null>(null)
// 'all' sentinel: Reka UI select items reject an empty-string value.
const connector = ref<string>('all')
const sort = ref<'installs' | 'recent'>('installs')
const rows = ref<CatalogueRow[]>([])
const loading = ref(false)
const done = ref(false)
const busy = ref<string | null>(null)

async function fetchPage(reset: boolean) {
  loading.value = true
  try {
    const { data } = await supabase.rpc('browse_widget_posts', {
      p_query: query.value.trim() || null,
      p_category: category.value,
      p_connector: connector.value === 'all' ? null : connector.value,
      p_sort: sort.value,
      p_limit: PAGE,
      p_offset: reset ? 0 : rows.value.length
    })
    const page = ((data ?? []) as unknown) as CatalogueRow[]
    rows.value = reset ? page : [...rows.value, ...page]
    done.value = page.length < PAGE
  } catch {
    if (reset) rows.value = []
    done.value = true
  } finally {
    loading.value = false
  }
}

/** Connector filter options — distinct connector ids used by published widgets. */
const connectorItems = ref<{ value: string; label: string }[]>([])
async function loadConnectors() {
  try {
    const { data } = await supabase.rpc('browse_widget_connectors')
    const found = ((data ?? []) as { connector: string; n: number }[]).map((c) => ({
      value: c.connector,
      label: `${(PROVIDERS as Record<string, { name?: string }>)[c.connector]?.name ?? c.connector} (${c.n})`
    }))
    connectorItems.value = [{ value: 'all', label: t('library.catalogue.allConnectors') }, ...found]
  } catch {
    connectorItems.value = []
  }
}

let timer: ReturnType<typeof setTimeout> | null = null
watch(query, () => {
  if (timer) clearTimeout(timer)
  timer = setTimeout(() => fetchPage(true), 300)
})
watch([category, sort, connector], () => fetchPage(true))
onMounted(() => {
  void fetchPage(true)
  void loadConnectors()
})
onBeforeUnmount(() => {
  if (timer) clearTimeout(timer)
})

/** Parsed artifacts, cached per post so the live preview isn't re-parsed on
 *  every render. */
const artifactCache = new Map<string, WidgetArtifact | null>()
function artifactOf(row: CatalogueRow): WidgetArtifact | null {
  if (!artifactCache.has(row.post_id)) {
    artifactCache.set(row.post_id, parseWidgetArtifact(row.artifact as Json))
  }
  return artifactCache.get(row.post_id) ?? null
}

// Click-to-expand: the card strip only shows the top of a widget, so clicking
// it opens the full, INTERACTIVE live preview in an overlay.
const expanded = ref<CatalogueRow | null>(null)
function openPreview(row: CatalogueRow) {
  if (artifactOf(row)) expanded.value = row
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

const sortItems = computed(() => [
  { value: 'installs' as const, label: t('library.catalogue.sortInstalls') },
  { value: 'recent' as const, label: t('library.catalogue.sortRecent') }
])

function categoryLabel(slug: string): string {
  return t(`widget.categories.${slug}`, slug)
}

function authorName(row: CatalogueRow): string {
  return row.author_display_name || row.author_username || t('community.post.unnamed')
}

function rowTags(row: CatalogueRow): string[] {
  return Array.isArray(row.tags)
    ? (row.tags as unknown[]).filter((x): x is string => typeof x === 'string').slice(0, 4)
    : []
}

function installsLabel(count: number): string {
  return t('community.artifact.installs', { n: count })
}

/** Import (bumping install_count), falling back to the row's own artifact. */
async function importArtifact(row: CatalogueRow): Promise<WidgetArtifact | null> {
  try {
    const { data, error } = await supabase.rpc('community_widget_import', { p_post_id: row.post_id })
    if (!error) {
      row.install_count = (row.install_count ?? 0) + 1
      const parsed = parseWidgetArtifact(data)
      if (parsed) return parsed
    }
  } catch {
    /* fall through to the local copy */
  }
  return parseWidgetArtifact(row.artifact as Json)
}

async function addToCanvas(row: CatalogueRow) {
  if (busy.value) return
  busy.value = `canvas:${row.post_id}`
  try {
    const artifact = await importArtifact(row)
    if (!artifact) throw new Error('unparsable')
    await deployWidgetArtifact(artifact)
    notify({ level: 'success', title: t('community.artifact.deployed') })
  } catch {
    notify({ level: 'error', title: t('community.artifact.deployFailed') })
  } finally {
    busy.value = null
  }
}

async function addToLibrary(row: CatalogueRow) {
  if (busy.value) return
  busy.value = `library:${row.post_id}`
  try {
    const artifact = await importArtifact(row)
    if (!artifact) throw new Error('unparsable')
    await saveToLibrary(libraryInputFromArtifact(artifact))
    await loadLibrary()
    notify({ level: 'success', title: t('community.artifact.added') })
  } catch {
    notify({ level: 'error', title: t('community.artifact.addFailed') })
  } finally {
    busy.value = null
  }
}
</script>

<template>
  <div class="flex h-full min-h-0 flex-col p-2">
    <!-- Search + sort -->
    <div class="flex shrink-0 items-center gap-1 pb-1.5">
      <UInput
        v-model="query"
        icon="i-lucide-search"
        size="xs"
        class="min-w-0 flex-1"
        :placeholder="t('library.catalogue.searchPlaceholder')"
      />
      <USelect
        v-if="connectorItems.length > 1"
        v-model="connector"
        :items="connectorItems"
        value-key="value"
        size="xs"
        class="w-32 shrink-0"
        :aria-label="t('library.catalogue.connectorLabel')"
      />
      <USelect
        v-model="sort"
        :items="sortItems"
        value-key="value"
        size="xs"
        class="w-28 shrink-0"
        :aria-label="t('library.catalogue.sortLabel')"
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
        {{ t('library.catalogue.allCategories') }}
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
        <p class="text-sm text-muted">{{ t('library.catalogue.empty') }}</p>
      </div>

      <div v-else class="flex flex-col gap-1.5 pb-2">
        <div
          v-for="row in rows"
          :key="row.post_id"
          class="overflow-hidden rounded-[min(var(--radius-lg),0.75rem)] border border-default transition-colors hover:border-accented"
        >
          <!-- Live preview strip — same lazily-mounted sandbox as the feed
               tiles, so legacy posts without stored metadata still show
               something real. Click for the full interactive preview. -->
          <button
            v-if="artifactOf(row)"
            type="button"
            class="group/preview relative block h-28 w-full cursor-zoom-in border-b border-default"
            :aria-label="t('library.catalogue.expandPreview')"
            @click="openPreview(row)"
          >
            <CommunityWidgetPreview
              :post-id="row.post_id"
              :artifact="artifactOf(row)!"
              compact
              class="pointer-events-none h-full w-full"
            />
            <span
              class="absolute right-1.5 top-1.5 flex size-6 items-center justify-center rounded-full border border-default bg-default/90 opacity-0 shadow-sm backdrop-blur transition-opacity group-hover/preview:opacity-100"
            >
              <UIcon name="i-lucide-maximize-2" class="size-3 text-muted" />
            </span>
          </button>

          <div class="p-2">
            <div class="flex items-start gap-2">
              <div class="min-w-0 flex-1">
                <p class="truncate text-xs font-semibold text-highlighted">
                  {{ row.title || t('community.artifact.widget') }}
                </p>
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

            <div class="mt-1.5 flex items-center gap-1.5">
              <UAvatar :src="row.author_avatar_url ?? undefined" :alt="authorName(row)" size="3xs" />
              <span class="min-w-0 flex-1 truncate text-[10px] text-dimmed">{{ authorName(row) }}</span>
              <span v-if="row.install_count" class="shrink-0 text-[10px] tabular-nums text-dimmed">
                {{ installsLabel(row.install_count) }}
              </span>
              <UTooltip :text="t('community.artifact.add')">
                <UButton
                  icon="i-lucide-library"
                  color="neutral"
                  variant="soft"
                  size="3xs"
                  square
                  :loading="busy === `library:${row.post_id}`"
                  :disabled="!!busy"
                  :aria-label="t('community.artifact.add')"
                  @click="addToLibrary(row)"
                />
              </UTooltip>
              <UTooltip :text="t('community.artifact.addToCanvas')">
                <UButton
                  icon="i-lucide-plus"
                  color="primary"
                  variant="soft"
                  size="3xs"
                  square
                  :loading="busy === `canvas:${row.post_id}`"
                  :disabled="!!busy"
                  :aria-label="t('community.artifact.addToCanvas')"
                  @click="addToCanvas(row)"
                />
              </UTooltip>
            </div>
          </div>
        </div>

        <div v-if="!done" class="flex justify-center py-2">
          <UButton
            :label="t('library.catalogue.loadMore')"
            color="neutral"
            variant="ghost"
            size="3xs"
            :loading="loading"
            @click="fetchPage(false)"
          />
        </div>
      </div>
    </div>

    <!-- Expanded preview: the widget runs full-size and INTERACTIVE here.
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
              :aria-label="t('library.catalogue.closePreview')"
              @click="expanded = null"
            />
          </div>

          <!-- Distinct post-id suffix: the card strip already runs this post's
               preview under `community:<id>`, and two runtimes must not share
               a widget id. -->
          <CommunityWidgetPreview
            :post-id="`${expanded.post_id}:zoom`"
            :artifact="artifactOf(expanded)!"
            class="min-h-0 flex-1"
          />

          <div class="flex shrink-0 items-center gap-2 border-t border-default px-3 py-2">
            <UAvatar :src="expanded.author_avatar_url ?? undefined" :alt="authorName(expanded)" size="3xs" />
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
              :loading="busy === `library:${expanded.post_id}`"
              :disabled="!!busy"
              @click="addToLibrary(expanded)"
            />
            <UButton
              icon="i-lucide-plus"
              color="primary"
              size="xs"
              :label="t('community.artifact.addToCanvas')"
              :loading="busy === `canvas:${expanded.post_id}`"
              :disabled="!!busy"
              @click="addToCanvas(expanded)"
            />
          </div>
        </div>
      </div>
    </Teleport>
  </div>
</template>

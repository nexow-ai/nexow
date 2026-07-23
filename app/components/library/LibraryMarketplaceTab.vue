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

let timer: ReturnType<typeof setTimeout> | null = null
watch(query, () => {
  if (timer) clearTimeout(timer)
  timer = setTimeout(() => fetchPage(true), 300)
})
watch([category, sort], () => fetchPage(true))
onMounted(() => fetchPage(true))
onBeforeUnmount(() => {
  if (timer) clearTimeout(timer)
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
        v-model="sort"
        :items="sortItems"
        value-key="value"
        size="xs"
        class="w-32 shrink-0"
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
          class="rounded-lg border border-default p-2 transition-colors hover:border-accented"
        >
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
  </div>
</template>

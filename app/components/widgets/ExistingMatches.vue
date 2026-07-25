<script setup lang="ts">
// Search-before-create: while the user is describing a new widget, surface
// existing ones that already match — their own library first, then the
// community marketplace — so reuse is one click and the AI is the fallback,
// not the default. Adopting writes the existing active code as this widget's
// first version (title/metadata/thumbnail carried over) and flips to the UI
// view; marketplace adoptions ride the same import RPC as the feed's Add
// button, so install_count keeps counting.
import { addVersion, setWidgetMeta, type LibraryEntry, type WidgetMeta, type WidgetVersion } from '~/widgets/db'
import { parseWidgetArtifact, resolveActiveWidgetCode } from '~/utils/community/widgetArtifact'
import type { Database, Json } from '~/types/database.types'

const props = defineProps<{
  widgetId: string
  /** The prompt draft being typed — drives the debounced search. */
  query: string
}>()

const emit = defineEmits<{ adopted: [title: string] }>()

const { t } = useI18n({ useScope: 'global' })
const supabase = useSupabaseClient<Database>()
const { library, loadLibrary } = useWidgetLibrary()
const { thumbnailFor, copyThumbnailTo } = useWidgetThumbnails()

/** Flat local shape (not the deep Database index type — Vue's template
 *  inference over that blows TS2589). Mirrors search_widget_posts' row. */
interface MarketMatch {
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

const MIN_QUERY = 3
const DEBOUNCE_MS = 350

const marketMatches = ref<MarketMatch[]>([])
const searching = ref(false)
const adopting = ref<string | null>(null)

onMounted(() => { void loadLibrary() })

function activeCodeOf(versions: WidgetVersion[], activeVersionId: string | null): string {
  return (versions.find((v) => v.id === activeVersionId) ?? versions[versions.length - 1])?.code ?? ''
}

function normalize(s: string): string {
  return s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase()
}

/** Own-library matches on title / description / tags. */
const libraryMatches = computed<LibraryEntry[]>(() => {
  const q = normalize(props.query.trim())
  if (q.length < MIN_QUERY) return []
  const words = q.split(/\s+/).filter((w) => w.length >= 3)
  if (!words.length) return []
  return library.value
    .filter((e) => {
      const hay = normalize([e.title, e.meta?.description ?? '', ...(e.meta?.tags ?? [])].join(' '))
      return words.some((w) => hay.includes(w))
    })
    .slice(0, 4)
})

// Marketplace search, debounced on the draft.
let timer: ReturnType<typeof setTimeout> | null = null
watch(() => props.query, (q) => {
  if (timer) clearTimeout(timer)
  const trimmed = q.trim()
  if (trimmed.length < MIN_QUERY) {
    marketMatches.value = []
    return
  }
  timer = setTimeout(async () => {
    searching.value = true
    try {
      const { data } = await supabase.rpc('search_widget_posts', { p_query: trimmed, p_limit: 6 })
      marketMatches.value = ((data ?? []) as unknown) as MarketMatch[]
    } catch {
      marketMatches.value = []
    } finally {
      searching.value = false
    }
  }, DEBOUNCE_MS)
})
onBeforeUnmount(() => {
  if (timer) clearTimeout(timer)
})

const hasMatches = computed(() => libraryMatches.value.length > 0 || marketMatches.value.length > 0)

/** Seed THIS widget from existing code + carry title/meta/thumbnail over. */
async function adopt(code: string, title: string, meta: WidgetMeta | undefined, thumbFromId?: string) {
  await addVersion(props.widgetId, { prompt: `Adopted from: ${title}`, code })
  if (meta) await setWidgetMeta(props.widgetId, meta)
  if (thumbFromId) await copyThumbnailTo(thumbFromId, props.widgetId)
  emit('adopted', title)
}

async function adoptEntry(entry: LibraryEntry) {
  if (adopting.value) return
  adopting.value = entry.id
  try {
    const code = activeCodeOf(entry.versions, entry.activeVersionId)
    if (code) await adopt(code, entry.title, entry.meta, entry.id)
  } finally {
    adopting.value = null
  }
}

async function adoptMarket(match: MarketMatch) {
  if (adopting.value) return
  adopting.value = match.post_id
  try {
    // Same import path as the feed's Add button (bumps install_count).
    const { data, error } = await supabase.rpc('community_widget_import', { p_post_id: match.post_id })
    const artifact = parseWidgetArtifact(error ? (match.artifact as Json) : data)
    const code = artifact ? resolveActiveWidgetCode(artifact) : null
    if (!code || !artifact) return
    const tags = (artifact.tags ?? []).filter((x): x is string => typeof x === 'string')
    const meta: WidgetMeta | undefined = artifact.description || tags.length
      ? { description: artifact.description ?? '', category: artifact.category || 'other', tags }
      : undefined
    await adopt(code, artifact.title, meta)
  } finally {
    adopting.value = null
  }
}

function installsLabel(count: number): string {
  return t('community.artifact.installs', { n: count })
}

function marketAuthor(match: MarketMatch): string {
  return match.author_display_name || match.author_username || t('community.post.unnamed')
}

function marketSubtitle(match: MarketMatch): string {
  return match.description || t('widget.matches.fromMarketplace', { name: marketAuthor(match) })
}
</script>

<template>
  <div v-if="hasMatches || searching" class="shrink-0 rounded-[min(var(--radius-lg),0.75rem)] border border-default bg-elevated/30 p-2">
    <div class="mb-1.5 flex items-center gap-1.5">
      <UIcon name="i-lucide-sparkle" class="size-3.5 shrink-0 text-primary" />
      <span class="min-w-0 flex-1 truncate text-[11px] font-semibold text-highlighted">
        {{ t('widget.matches.title') }}
      </span>
      <UIcon v-if="searching" name="i-lucide-loader-circle" class="size-3 shrink-0 animate-spin text-dimmed" />
    </div>

    <div class="flex max-h-44 flex-col gap-1 overflow-y-auto">
      <button
        v-for="entry in libraryMatches"
        :key="entry.id"
        type="button"
        class="flex w-full items-center gap-2 rounded-md border border-default bg-default px-2 py-1.5 text-left transition-colors hover:border-primary/50 hover:bg-elevated/60"
        :disabled="!!adopting"
        @click="adoptEntry(entry)"
      >
        <span class="flex size-8 shrink-0 items-center justify-center overflow-hidden rounded border border-default bg-elevated">
          <img v-if="thumbnailFor(entry.id)" :src="thumbnailFor(entry.id)" :alt="entry.title" class="size-full object-cover">
          <UIcon v-else name="i-lucide-layout-dashboard" class="size-3.5 text-dimmed" />
        </span>
        <span class="min-w-0 flex-1">
          <span class="block truncate text-xs font-medium text-highlighted">{{ entry.title }}</span>
          <span class="block truncate text-[10px] text-dimmed">
            {{ entry.meta?.description || t('widget.matches.fromLibrary') }}
          </span>
        </span>
        <UIcon
          :name="adopting === entry.id ? 'i-lucide-loader-circle' : 'i-lucide-plus'"
          class="size-3.5 shrink-0 text-muted"
          :class="adopting === entry.id ? 'animate-spin' : ''"
        />
      </button>

      <button
        v-for="match in marketMatches"
        :key="match.post_id"
        type="button"
        class="flex w-full items-center gap-2 rounded-md border border-default bg-default px-2 py-1.5 text-left transition-colors hover:border-primary/50 hover:bg-elevated/60"
        :disabled="!!adopting"
        @click="adoptMarket(match)"
      >
        <span class="flex size-8 shrink-0 items-center justify-center overflow-hidden rounded border border-default bg-elevated">
          <UIcon name="i-lucide-store" class="size-3.5 text-dimmed" />
        </span>
        <span class="min-w-0 flex-1">
          <span class="block truncate text-xs font-medium text-highlighted">{{ match.title || t('community.artifact.widget') }}</span>
          <span class="block truncate text-[10px] text-dimmed">
            {{ marketSubtitle(match) }}
          </span>
        </span>
        <span v-if="match.install_count" class="shrink-0 text-[10px] tabular-nums text-dimmed">
          {{ installsLabel(match.install_count) }}
        </span>
        <UIcon
          :name="adopting === match.post_id ? 'i-lucide-loader-circle' : 'i-lucide-plus'"
          class="size-3.5 shrink-0 text-muted"
          :class="adopting === match.post_id ? 'animate-spin' : ''"
        />
      </button>
    </div>

    <p class="mt-1.5 text-[10px] text-dimmed">{{ t('widget.matches.hint') }}</p>
  </div>
</template>

<script setup lang="ts">
// Search-before-create: while the user is describing a new widget, surface
// existing ones that already match — their own library first, then the
// community marketplace — so reuse is one click and the AI is the fallback,
// not the default. Adopting writes the existing active code as this widget's
// first version (title/metadata/thumbnail carried over) and flips to the UI
// view; marketplace adoptions ride the same import RPC as the feed's Add
// button, so install_count keeps counting.
import { addVersion, setWidgetMeta, type LibraryEntry, type WidgetMeta, type WidgetVersion } from '~/widgets/db'
import { parseWidgetArtifact, resolveActiveWidgetVersion } from '~/utils/community/widgetArtifact'
import { entryCode, versionFiles } from '~/widgets/files'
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
const { pictureFor, copyThumbnailTo } = useWidgetThumbnails()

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
/** Opening is immediate, closing waits. A sentence-long prompt crosses in and out
 *  of matching several times while it is being typed, and a panel that followed
 *  that literally strobed above the composer. */
const CLOSE_GRACE_MS = 1200

const marketMatches = ref<MarketMatch[]>([])
const searching = ref(false)
const adopting = ref<string | null>(null)
/** The draft, settled. BOTH halves of the search read this rather than
 *  `props.query`: the library filter used to be a plain computed over the raw
 *  draft, so it re-matched on every keystroke while the marketplace half only
 *  ran after the debounce — the two halves opened and closed out of step. */
const settledQuery = ref('')

onMounted(() => { void loadLibrary() })

function activeVersionOf(versions: WidgetVersion[], activeVersionId: string | null): WidgetVersion | undefined {
  return versions.find((v) => v.id === activeVersionId) ?? versions[versions.length - 1]
}

function normalize(s: string): string {
  return s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase()
}

/** Own-library matches on title / description / tags. */
const libraryMatches = computed<LibraryEntry[]>(() => {
  const q = normalize(settledQuery.value)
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

const hasMatches = computed(() => libraryMatches.value.length > 0 || marketMatches.value.length > 0)

/**
 * What the panel actually renders on — deliberately NOT `hasMatches || searching`.
 * `searching` alone used to open it, so every debounce tick flashed an empty box
 * open and shut even when the search had never returned anything.
 */
const visible = ref(false)
let closeTimer: ReturnType<typeof setTimeout> | null = null

function cancelClose(): void {
  if (closeTimer) {
    clearTimeout(closeTimer)
    closeTimer = null
  }
}

function closeNow(): void {
  cancelClose()
  visible.value = false
}

watch(hasMatches, (has) => {
  cancelClose()
  if (has) {
    visible.value = true
    return
  }
  closeTimer = setTimeout(() => {
    visible.value = false
    closeTimer = null
  }, CLOSE_GRACE_MS)
})

// One debounce drives both halves, so they settle together.
let timer: ReturnType<typeof setTimeout> | null = null
watch(() => props.query, (q) => {
  if (timer) clearTimeout(timer)
  const trimmed = q.trim()
  if (trimmed.length < MIN_QUERY) {
    // Nothing to search for: settle now rather than after the debounce, so
    // clearing the box closes the panel at once instead of a beat later.
    settledQuery.value = ''
    marketMatches.value = []
    searching.value = false
    closeNow()
    return
  }
  timer = setTimeout(async () => {
    settledQuery.value = trimmed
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
  cancelClose()
})

/** Seed THIS widget from an existing version + carry title/meta/thumbnail over. The
 *  whole tree is adopted — copying the entry alone left a multi-file source's
 *  imports pointing at files that never came across. */
async function adopt(version: WidgetVersion, title: string, meta: WidgetMeta | undefined, thumbFromId?: string) {
  await addVersion(props.widgetId, {
    prompt: `Adopted from: ${title}`,
    code: entryCode(version),
    files: versionFiles(version)
  })
  if (meta) await setWidgetMeta(props.widgetId, meta)
  if (thumbFromId) await copyThumbnailTo(thumbFromId, props.widgetId)
  emit('adopted', title)
}

async function adoptEntry(entry: LibraryEntry) {
  if (adopting.value) return
  adopting.value = entry.id
  try {
    const version = activeVersionOf(entry.versions, entry.activeVersionId)
    if (version?.code) await adopt(version, entry.title, entry.meta, entry.id)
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
    const version = artifact ? resolveActiveWidgetVersion(artifact) : null
    if (!version || !artifact) return
    const tags = (artifact.tags ?? []).filter((x): x is string => typeof x === 'string')
    const meta: WidgetMeta | undefined = artifact.description || tags.length
      ? { description: artifact.description ?? '', category: artifact.category || 'other', tags }
      : undefined
    await adopt(version, artifact.title, meta)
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
  <!-- Fades rather than pops: this sits directly above the composer, so an
       instant swap reads as a flash in the corner of the eye. motion-safe only —
       a user who asked for reduced motion gets the plain swap. -->
  <Transition
    enter-active-class="motion-safe:transition-opacity motion-safe:duration-200"
    enter-from-class="motion-safe:opacity-0"
    leave-active-class="motion-safe:transition-opacity motion-safe:duration-150"
    leave-to-class="motion-safe:opacity-0"
  >
    <div v-if="visible" class="shrink-0 rounded-[min(var(--radius-lg),0.75rem)] border border-default bg-elevated/30 p-2">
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
          <!-- A little phone (9:16), like the widget's gallery card. -->
          <span class="flex aspect-[9/16] h-10 shrink-0 items-center justify-center overflow-hidden rounded-md border border-default bg-elevated">
            <img v-if="pictureFor(entry.id)" :src="pictureFor(entry.id)" :alt="entry.title" class="size-full object-cover">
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
          <span class="flex aspect-[9/16] h-10 shrink-0 items-center justify-center overflow-hidden rounded-md border border-default bg-elevated">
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
  </Transition>
</template>

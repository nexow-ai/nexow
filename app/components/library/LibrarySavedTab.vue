<script setup lang="ts">
import { widgetGlyph } from '~/widgets/widgetGlyph'
// The Library tab of the widgets panel: persisted, reusable widget entries.
// The list auto-fills (every closed non-empty widget archives here), so it
// ships the anti-clutter kit: title search, sort (recently edited by default),
// and a selection mode for bulk deletion.
//
// Shape follows the panel's width (see useLibraryLayout): a slim column is a
// dense list, a wide one is a grid of cards. A card without a capture is a short
// glyph strip, not an 80px empty frame — that is what keeps a wide library of
// uncaptured widgets a library. The category rides with the cards (same
// threshold) and drops off the slim line, where the title is what is scanned.
//
// Reads the shared stores directly; the parent only loads them when the panel
// opens.
import { isDraftEntry, setLibraryEntryCategory, stampLibraryEntryOrigin, type LibraryEntry, type WidgetMeta } from '~/widgets/db'
import { generateMeta, needsDiscoveryMeta } from '~/composables/widgets/useWidgetMeta'
import { scannableCode, versionFiles, type WidgetFile } from '~/widgets/files'
import { embedUrlFromCode } from '~/utils/dashboard/embedTarget'
import { readEmbedWidget } from '~/utils/dashboard/embedWidget'
import { usePersistedStringState } from '~/composables/ui-chrome/usePersistedState'
import { detectWidgetConnectors } from '~/composables/marketplace/useAssetPublish'
import type { ShareMeta } from '~/composables/marketplace/useShareDialog'
import { publishWidgetArtifact } from '~/utils/community/widgetArtifact'
import { smokeIssueKey, type SmokeVerdict } from '~/widgets/smokeTest'
import { notify } from '~/utils/notify'
import { COMMUNITY_ICON } from '~/composables/ui-chrome/useCommunity'
import type { VersionPicture } from '~/marketplace/versionPicture'

const { t } = useI18n({ useScope: 'global' })
const { activeDashboard, addWidget, deployFromLibrary } = useDashboards()
const widgetInstall = useWidgetInstall()
const { library, loadLibrary, renameLibrary, removeFromLibrary } = useWidgetLibrary()
const { pictureFor, thumbnailFor, isFresh, setThumbnail } = useWidgetThumbnails()
const { startDrag, endLibraryDrag } = useWidgetDnD()
// The category column is the first thing a narrow panel drops: the title is what
// the list is scanned by, and the chips above already say which filter is on.
const { showMeta: showCategory, layout, gridClass } = useLibraryLayout()

// --- Search + sort ----------------------------------------------------------
type LibrarySort = 'recent' | 'name' | 'versions'
const query = ref('')
const sort = usePersistedStringState<LibrarySort>('nexow-library-sort', 'recent')

const sortItems = computed(() => [
  { value: 'recent' as const, label: t('library.sortRecent') },
  { value: 'name' as const, label: t('library.sortName') },
  { value: 'versions' as const, label: t('library.sortVersions') }
])

function normalize(s: string): string {
  return s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase()
}

// Category chips: only categories actually present in the library (plus All).
const category = ref<string | null>(null)
const presentCategories = computed<string[]>(() => {
  const seen = new Set<string>()
  for (const e of library.value) {
    const c = e.meta?.category
    if (c) seen.add(c)
  }
  return [...seen].sort()
})

const entries = computed<LibraryEntry[]>(() => {
  const q = normalize(query.value.trim())
  let filtered = q
    ? library.value.filter((e) => {
        const hay = normalize([e.title, e.meta?.description ?? '', ...(e.meta?.tags ?? [])].join(' '))
        return hay.includes(q)
      })
    : [...library.value]
  if (category.value) filtered = filtered.filter((e) => e.meta?.category === category.value)
  switch (sort.value) {
    case 'name':
      return filtered.sort((a, b) => a.title.localeCompare(b.title))
    case 'versions':
      return filtered.sort((a, b) => b.versions.length - a.versions.length)
    default:
      return filtered.sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0))
  }
})

/** A widget archived mid-conversation, before its first build: it carries the chat
 *  thread rather than code, so it is RESUMED onto the canvas rather than copied. */
function isDraft(entry: LibraryEntry): boolean {
  return isDraftEntry(entry)
}

/**
 * The site an entry embeds, if it embeds one.
 *
 * An embed widget's capture is a white rectangle by construction — the host lays
 * the real page over the sandbox, and the capture is of the sandbox (see
 * ~/utils/dashboard/embedTarget). So these rows ignore their stored thumbnail,
 * wear the site's mark and open the site itself instead.
 */
function embedUrlOf(entry: LibraryEntry): string | null {
  const active = entry.versions.find((v) => v.id === entry.activeVersionId) ?? entry.versions.at(-1)
  return embedUrlFromCode(active?.code)
}

// --- Families ---------------------------------------------------------------
//
// This list AUTO-FILLS: every build snapshots the widget here, and snapshots only
// dedupe on identical active code — so iterating on one widget leaves a trail of
// entries with the same name, one per build. The panel showed them as unrelated
// cards distinguished by a 9px "v2" in a corner, which reads as "you have two
// weather widgets" rather than "this is the same widget, twice".
//
// `lineage.id` is what actually answers "is this the same widget": the identity a
// widget is minted with and keeps across copies, archives, installs and redeploys
// (see ~/widgets/lineage — a FORK deliberately gets a new one, and so is a
// different family, correctly). Entries predating lineage, or created signed-out,
// have none and stand alone under their own id rather than being lumped together.

interface LibraryFamily {
  key: string
  /** The snapshot the card shows: the most recently edited of the family. */
  head: LibraryEntry
  /** Earlier snapshots of the same widget, newest first. */
  rest: LibraryEntry[]
}

function familyKey(entry: LibraryEntry): string {
  return entry.lineage?.id ?? `entry:${entry.id}`
}

const families = computed<LibraryFamily[]>(() => {
  const byKey = new Map<string, LibraryEntry[]>()
  for (const e of entries.value) {
    const members = byKey.get(familyKey(e))
    if (members) members.push(e)
    else byKey.set(familyKey(e), [e])
  }
  const grouped = [...byKey].map(([key, members]) => {
    // Newest first WITHIN a family regardless of the list's sort: "which of these is
    // the current one" has one right answer, and it is not "whichever sorts first".
    const sorted = [...members].sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0))
    return { key, head: sorted[0]!, rest: sorted.slice(1) }
  })
  // Order the families by the same rule the flat list used, applied to the card the
  // user actually sees.
  switch (sort.value) {
    case 'name':
      return grouped.sort((a, b) => a.head.title.localeCompare(b.head.title))
    case 'versions':
      return grouped.sort((a, b) => b.head.versions.length - a.head.versions.length)
    default:
      return grouped.sort((a, b) => (b.head.updatedAt ?? 0) - (a.head.updatedAt ?? 0))
  }
})

/** Site per listed widget, resolved once per list change rather than once per
 *  render: reading it means scanning the entry's code. */
const embedUrls = computed(() => {
  const byEntryId = new Map<string, string>()
  for (const { head } of families.value) {
    const url = embedUrlOf(head)
    if (url) byEntryId.set(head.id, url)
  }
  return byEntryId
})

/** Families whose earlier snapshots are on screen. Collapsed by default: the point
 *  is to shorten the list, and the older snapshots are a detail of one widget. */
const expandedFamilies = ref(new Set<string>())

function toggleFamily(key: string) {
  const next = new Set(expandedFamilies.value)
  if (!next.delete(key)) next.add(key)
  expandedFamilies.value = next
}

/** Bare relative age — "5m", "2h", "3d", then a date past a week. */
function ageStamp(then: number): string {
  const mins = Math.floor((Date.now() - then) / 60000)
  if (mins < 60) return `${mins}m`
  if (mins < 1440) return `${Math.floor(mins / 60)}h`
  if (mins < 10080) return `${Math.floor(mins / 1440)}d`
  return new Date(then).toLocaleDateString()
}

/** The line's right-hand column. Bare ("6m"), because the column IS the sentence:
 *  twenty rows each spelling out "edited 6m ago" is the noise a list is meant to
 *  remove. `editedAgo` still supplies the full phrase as the column's tooltip. */
function editedStamp(entry: LibraryEntry): string {
  const then = entry.updatedAt ?? entry.createdAt
  if (!then) return ''
  const mins = Math.floor((Date.now() - then) / 60000)
  return mins < 1 ? t('library.editedNowShort') : ageStamp(then)
}

/** Compact relative "edited …" stamp ("5m", "2h", "3d", then a date). */
function editedAgo(entry: LibraryEntry): string {
  const then = entry.updatedAt ?? entry.createdAt
  if (!then) return ''
  const mins = Math.floor((Date.now() - then) / 60000)
  if (mins < 1) return t('library.editedNow')
  return t('library.editedAgo', { time: ageStamp(then) })
}

// --- Selection mode + bulk delete ------------------------------------------
const selecting = ref(false)
const selected = ref(new Set<string>())
const bulkDeleteOpen = ref(false)

function toggleSelecting() {
  selecting.value = !selecting.value
  selected.value = new Set()
}

function toggleSelected(id: string) {
  const next = new Set(selected.value)
  if (!next.delete(id)) next.add(id)
  selected.value = next
}

const allVisibleSelected = computed(() =>
  entries.value.length > 0 && entries.value.every((e) => selected.value.has(e.id))
)

function toggleSelectAll() {
  selected.value = allVisibleSelected.value
    ? new Set()
    : new Set(entries.value.map((e) => e.id))
}

async function confirmBulkDelete() {
  for (const id of selected.value) await removeFromLibrary(id)
  selected.value = new Set()
  selecting.value = false
}

// Single-entry delete (kept from the pre-revamp row action).
const pendingDelete = ref<LibraryEntry | null>(null)
async function confirmDelete() {
  if (pendingDelete.value) await removeFromLibrary(pendingDelete.value.id)
}

// --- Publish to marketplace --------------------------------------------------
// Listing a widget in the marketplace catalogue is a separate act from sharing
// it on the community feed (the composer): this publishes the asset; the feed
// post is the modal's opt-in switch. Drafts have no code, so no publish button.
const { publish, publishing, originFromPublish } = useAssetPublish()
const { savedWallet, requireAccount, originIsMine: isMine, username } = useShareDialog()
const { openAuth } = useAuthModal()
const shareHost = useShareHost()

const publishTarget = ref<LibraryEntry | null>(null)
const publishOpen = ref(false)
const thumbnailStage = ref<{
  captureCode: (source: string | readonly WidgetFile[]) => Promise<string | null>
  stage: (source: string | readonly WidgetFile[]) => Promise<{ thumbnail: string | null; verdict: SmokeVerdict }>
} | null>(null)

type StageRun = { thumbnail: string | null; verdict: SmokeVerdict }

/**
 * The latest off-screen run of an entry. A run started for its picture (it had none, or
 * Retake) also answers the publish's smoke test, so publishing doesn't mount it twice.
 */
let stageRun: { entryId: string; run: Promise<StageRun | null> } | null = null

function stageEntry(entry: LibraryEntry): Promise<StageRun | null> {
  const active = entry.versions.find((v) => v.id === entry.activeVersionId) ?? entry.versions.at(-1)
  const stage = thumbnailStage.value?.stage
  // The TREE for the mount — a joined string is not a module the sandbox can run.
  const run = active && stage ? stage(versionFiles(active)).catch(() => null) : Promise.resolve(null)
  stageRun = { entryId: entry.id, run }
  return run
}

/** A fresh off-screen picture of the entry's version, kept as its row picture too, so a
 *  Retake fixes the row as well as the post or listing. */
function captureEntry(entry: LibraryEntry): Promise<string | null> {
  return stageEntry(entry).then((result) => {
    const shot = result?.thumbnail ?? null
    if (shot) void setThumbnail(entry.id, shot).catch(() => {})
    return shot
  })
}

/** What the version being sold looks like: shown on the dialog, shipped on the listing. */
const publishPicture = shallowRef<VersionPicture | null>(null)
/** The publish is waiting for its picture and smoke test, before the publish call itself. */
const preparingPublish = ref(false)
/** Discovery metadata generated for an entry that had none, so the Sell dialog's
 *  category picker opens on a real suggestion rather than a silent 'other'. */
const publishMeta = ref<WidgetMeta | null>(null)
const publishMetaPending = ref(false)

async function suggestPublishMeta(entry: LibraryEntry) {
  publishMeta.value = null
  publishMetaPending.value = false
  if (!needsDiscoveryMeta(entry.meta)) return
  const active = entry.versions.find((v) => v.id === entry.activeVersionId) ?? entry.versions[entry.versions.length - 1]
  if (!active) return
  publishMetaPending.value = true
  try {
    const meta = await generateMeta({ title: entry.title, prompt: active.prompt, code: scannableCode(active) })
    if (publishTarget.value?.id === entry.id) publishMeta.value = meta
  }
  finally {
    if (publishTarget.value?.id === entry.id) publishMetaPending.value = false
  }
}

/** What the dialog opens on: the entry's own metadata, else the generated suggestion. */
const publishTargetMeta = computed(() => publishMeta.value ?? publishTarget.value?.meta)

/** The marketplace icon: the Sell dialog. Starters, compiled copies and phones are
 *  refused out loud (there is nothing of the author's own to sell). */
function openPublish(entry: LibraryEntry) {
  if (!requireAccount()) return
  if (!shareHost.canSellLibraryWidget(entry)) return
  stageRun = null
  publishPicture.value = shareHost.versionPictureFor(entry, {
    stored: thumbnailFor(entry.id) ?? null,
    capture: () => captureEntry(entry),
    autoCapture: 'when-missing'
  })
  publishTarget.value = entry
  publishOpen.value = true
  void suggestPublishMeta(entry)
}

/** The community icon: post it to the feed, free. */
function postEntry(entry: LibraryEntry) {
  shareHost.postLibraryWidget(entry, () => captureEntry(entry))
}

/** True when the parent version is the viewer's own — an update, not a remake. */
const originIsMine = computed(() => isMine(publishTarget.value?.origin))

/** The "Insert website" starter is a wrapper around a URL, not something to sell. */
const publishIsWebsite = computed(() => {
  const entry = publishTarget.value
  if (!entry) return false
  const active = entry.versions.find((v) => v.id === entry.activeVersionId) ?? entry.versions.at(-1)
  return !!readEmbedWidget(active?.code)
})

/** Say what the pre-publish run found. A warning, never a refusal: the author may
 *  be publishing a widget that needs a venue this check has no connection to, and
 *  only they can tell that apart from a real defect. */
function warnSmokeIssues(verdict: SmokeVerdict) {
  const first = verdict.issues[0]
  if (!first) return
  notify({
    level: 'warn',
    kind: 'alert',
    source: 'marketplace',
    title: t('widget.smoke.title'),
    description: [t(smokeIssueKey(first.code)), first.detail].filter(Boolean).join(' — '),
    // The author is about to hand this to other people; give them time to read it.
    duration: 12000
  })
}

async function onPublish(meta: ShareMeta) {
  const entry = publishTarget.value
  if (!entry || preparingPublish.value) return
  const active = entry.versions.find((v) => v.id === entry.activeVersionId)
  // Every file joined, for the SCAN — the venues a widget names live anywhere in it.
  const code = scannableCode(active)
  const connectors = detectWidgetConnectors(code)
  // The catalogue picture is the one the dialog showed (publishPicture): the row's own
  // thumbnail, the version's uploaded one, or an off-screen capture when it had neither
  // (or on Retake). Best-effort; a miss just leaves the listing on its placeholder card.
  // One off-screen run answers both questions: what the catalogue picture looks
  // like, and whether the widget actually works. The run happens even when the
  // library row already has a thumbnail — a publish is deliberate and rare, and a
  // few seconds of verification is cheaper than shipping a widget that freezes
  // every reader's app (which is exactly what shipped before this existed). A run the
  // picture already made for this entry is that run.
  preparingPublish.value = true
  let shown: string | null = null
  let staged: StageRun | null = null
  try {
    shown = (await publishPicture.value?.settled()) ?? null
    const made = stageRun?.entryId === entry.id ? stageRun.run : null
    staged = code ? await (made ?? stageEntry(entry)) : null
  }
  finally {
    preparingPublish.value = false
  }
  // The captured still, never the icon: the icon now travels as itself (`icon`), and a
  // listing's picture is what the widget looks like.
  const thumbnail = shown ?? staged?.thumbnail ?? undefined
  if (staged?.verdict && !staged.verdict.ok) warnSmokeIssues(staged.verdict)
  // Projected to exactly what the author chose to publish — the head alone or the
  // whole rail, with or without the conversation. What isn't ticked never leaves.
  const payload = publishWidgetArtifact(
    {
      kind: 'widget',
      title: entry.title,
      versions: entry.versions,
      activeVersionId: entry.activeVersionId,
      connectors,
      description: meta.description,
      category: meta.category,
      tags: meta.tags,
      ...(thumbnail ? { thumbnail } : {}),
      // The icon travels as itself, so a copy still looks like this widget.
      ...(entry.icon ? { icon: entry.icon } : {}),
      ...(entry.lineage ? { lineage: entry.lineage } : {}),
      ...(entry.ancestry?.length ? { history: entry.ancestry } : {}),
      ...(entry.chat?.length ? { chat: entry.chat } : {})
    },
    meta.scope
  )
  if (!payload) {
    notify({ level: 'error', title: t('marketplace.publish.failed') })
    return
  }
  const { result, error } = await publish({
    kind: 'widget',
    payload,
    description: meta.description,
    category: meta.category,
    subcategory: meta.subcategory,
    tags: meta.tags,
    connectors,
    parentAssetId: entry.origin?.assetId ?? null,
    sourcePostId: entry.origin?.sourcePostId ?? null,
    body: meta.body,
    listInMarketplace: meta.listInMarketplace,
    shareToFeed: meta.shareToFeed,
    feedVisibility: meta.feedVisibility,
    priceUsdc: meta.priceUsdc,
    sellerWallet: meta.sellerWallet,
    media: meta.media,
    royaltyBps: meta.royaltyBps
  })
  if (error || !result) {
    if (error === 'notSignedIn') openAuth('email')
    else notify({ level: 'error', title: t(`marketplace.publish.error.${error ?? 'failed'}`, t('marketplace.publish.failed')) })
    return
  }
  // Stamp what we just published so the NEXT publish of this entry continues the
  // chain instead of starting a second lineage, then refresh the reactive list.
  await stampLibraryEntryOrigin(
    entry.id,
    originFromPublish('widget', result, username.value, entry.origin)
  ).catch(() => {})
  // The category the author confirmed is theirs now (see WidgetMeta.categoryByAuthor).
  await setLibraryEntryCategory(entry.id, meta.category).catch(() => {})
  await loadLibrary()
  publishOpen.value = false
  notify({ level: 'success', title: t('marketplace.publish.published', { version: result.version }) })
  // The listing is a release; the widget's public repo is its live history (~/widgets/repo).
  if (entry.lineage) {
    const { publishWidgetRepo, repoForPublish } = await import('~/widgets/repo/sync')
    void publishWidgetRepo({
      lineage: entry.lineage,
      versions: entry.versions,
      activeVersionId: entry.activeVersionId,
      ...(meta.scope?.chat && entry.chat ? { chat: entry.chat } : {}),
      ...repoForPublish(meta.scope, (meta.priceUsdc ?? 0) > 0),
      allVersions: meta.scope?.versions === 'all',
      title: entry.title,
      ...(entry.icon ? { icon: entry.icon } : {})
    }).catch((err) => console.warn('[repo] publish sync skipped', err))
  }
}

function createWidget() {
  addWidget(activeDashboard.value?.id)
}
</script>

<template>
  <WidgetsThumbnailStage ref="thumbnailStage" />
  <LibraryWelcomePanel
    v-if="!library.length"
    icon="i-lucide-library"
    title-key="library.welcome.library.title"
    body-key="library.welcome.library.body"
    action-label-key="library.welcome.library.action"
    hint-key="library.welcome.library.hint"
    @action="createWidget"
  />
  <div v-else class="flex h-full min-h-0 flex-col">
    <!-- Toolbar: search, sort, selection mode. The list/grid switch is the
         panel's width, not a button (see useLibraryLayout). -->
    <div class="flex shrink-0 items-center gap-1 pb-2 pt-1">
      <UInput
        v-model="query"
        icon="i-lucide-search"
        size="xs"
        class="min-w-0 flex-1"
        :placeholder="$t('library.searchPlaceholder')"
      />
      <USelect
        v-model="sort"
        :items="sortItems"
        value-key="value"
        size="xs"
        class="w-28 shrink-0"
        :aria-label="$t('library.sortLabel')"
      />
      <UTooltip :text="$t('library.selectMode')">
        <UButton
          icon="i-lucide-copy-check"
          :color="selecting ? 'primary' : 'neutral'"
          :variant="selecting ? 'soft' : 'ghost'"
          size="xs"
          square
          :aria-label="$t('library.selectMode')"
          @click="toggleSelecting"
        />
      </UTooltip>
    </div>

    <!-- Category chips (only when the library actually has categorised entries) -->
    <div v-if="presentCategories.length" class="flex shrink-0 flex-wrap items-center gap-1 pb-2">
      <button
        type="button"
        class="h-6 shrink-0 rounded-full px-2.5 text-[11px] font-medium transition-colors"
        :class="category === null
          ? 'bg-elevated text-highlighted ring-1 ring-inset ring-accented'
          : 'text-muted hover:bg-elevated/70 hover:text-highlighted'"
        @click="category = null"
      >
        {{ $t('library.allCategories') }}
      </button>
      <button
        v-for="c in presentCategories"
        :key="c"
        type="button"
        class="h-6 shrink-0 rounded-full px-2.5 text-[11px] font-medium capitalize transition-colors"
        :class="category === c
          ? 'bg-elevated text-highlighted ring-1 ring-inset ring-accented'
          : 'text-muted hover:bg-elevated/70 hover:text-highlighted'"
        @click="category = category === c ? null : c"
      >
        {{ $t(`widget.categories.${c}`, c) }}
      </button>
    </div>

    <!-- Selection bar -->
    <div
      v-if="selecting"
      class="mb-2 flex shrink-0 items-center gap-2 rounded-md bg-elevated/60 px-2 py-1.5"
    >
      <span class="min-w-0 flex-1 truncate text-xs text-muted">
        {{ $t('library.selectedCount', { n: selected.size }, selected.size) }}
      </span>
      <UButton
        :label="allVisibleSelected ? $t('library.selectNone') : $t('library.selectAll')"
        color="neutral"
        variant="ghost"
        size="3xs"
        @click="toggleSelectAll"
      />
      <UButton
        :label="$t('library.deleteSelected')"
        icon="i-lucide-trash-2"
        color="error"
        variant="soft"
        size="3xs"
        :disabled="!selected.size"
        @click="bulkDeleteOpen = true"
      />
    </div>

    <p v-if="!entries.length" class="px-2 py-6 text-center text-xs text-muted">
      {{ $t('library.searchEmpty') }}
    </p>

    <div v-else class="min-h-0 flex-1 overflow-y-auto">
      <!-- One shape per item, chosen by the panel's width: strips in a narrow
           column, cards once there is room for two. Each family owns a wrapper
           so its expanded snapshots stay in THIS cell of the grid rather than
           landing in the next one. -->
      <div :class="gridClass" class="pb-2">
        <div v-for="{ key, head: entry, rest } in families" :key="key">
          <LibraryRow
            :title="entry.title"
            :subtitle="editedStamp(entry)"
            :subtitle-hint="editedAgo(entry)"
            :layout="layout"
            :draggable="!selecting"
            :editable="!selecting"
            :icon="isDraft(entry) ? 'i-lucide-message-square-dashed' : widgetGlyph(entry.title) ?? 'i-lucide-layout-dashboard'"
            :thumbnail="embedUrls.has(entry.id) ? undefined : pictureFor(entry.id)"
            :version="entry.versions.length"
            :badge="isDraft(entry) ? t('library.draftBadge') : undefined"
            badge-class="text-warning"
            :fresh="isFresh(entry.id)"
            :selected="selecting && selected.has(entry.id)"
            @rename="renameLibrary(entry.id, $event)"
            @dragstart="startDrag($event, 'library', entry.id, entry.title)"
            @dragend="endLibraryDrag"
            @click="selecting && toggleSelected(entry.id)"
          >
            <!-- The disclosure. It is a chevron and nothing else: the line already
                 carries a vN chip, and "3 versions" next to "v3" reads as two
                 competing counts of the same thing. The count lives in its label,
                 where a screen reader gets it and the eye is not taxed by it.
                 Hidden while selecting, where a click on the line means "select". -->
            <template #lead>
              <button
                v-if="rest.length && !selecting"
                type="button"
                class="family-toggle"
                :aria-expanded="expandedFamilies.has(key)"
                :aria-label="$t('library.familyVersions', { n: rest.length + 1 }, rest.length + 1)"
                @click.stop="toggleFamily(key)"
              >
                <UIcon
                  :name="expandedFamilies.has(key) ? 'i-lucide-chevron-down' : 'i-lucide-chevron-right'"
                  class="size-3.5"
                />
              </button>
              <!-- Keeps the thumbnails of chevron-less lines on the same axis.
                   A tile has no leading column, so an empty spacer there would
                   just sit on the banner. -->
              <span v-else-if="layout === 'row'" class="size-4 shrink-0" />
            </template>

            <!-- An embed widget wears the site's own mark and opens the site
                 itself: its capture is a blank sandbox (see embedUrlOf). -->
            <template v-if="embedUrls.has(entry.id)" #thumb>
              <LibrarySiteIcon :url="embedUrls.get(entry.id)!" />
            </template>
            <template v-if="embedUrls.has(entry.id)" #preview>
              <LibrarySitePreview :url="embedUrls.get(entry.id)!" :title="entry.title" />
            </template>

            <template v-if="showCategory && entry.meta?.category" #meta>
              <span class="shrink-0 truncate text-[11px] capitalize text-dimmed">
                {{ $t(`widget.categories.${entry.meta.category}`, entry.meta.category) }}
              </span>
            </template>

            <template #actions>
              <template v-if="selecting">
                <span class="flex size-5 items-center justify-center rounded-full border border-default bg-default">
                  <UIcon v-if="selected.has(entry.id)" name="i-lucide-check" class="size-3.5 text-primary" />
                </span>
              </template>
              <template v-else>
                <!-- Destructive and one-way actions stay faded until the pointer is
                     on the line, but keep their box: revealing them by reflow would
                     shift the buttons out from under the cursor on approach. -->
                <UButton
                  icon="i-lucide-trash-2"
                  color="error"
                  variant="ghost"
                  size="3xs"
                  square
                  class="opacity-0 transition-opacity focus-visible:opacity-100 group-hover:opacity-100 pointer-coarse:opacity-100"
                  :aria-label="$t('library.deleteSavedWidget')"
                  @click.stop="pendingDelete = entry"
                />
                <UButton
                  v-if="!isDraft(entry)"
                  icon="i-lucide-monitor-smartphone"
                  color="neutral"
                  variant="ghost"
                  size="3xs"
                  square
                  class="opacity-0 transition-opacity focus-visible:opacity-100 group-hover:opacity-100 pointer-coarse:opacity-100"
                  :aria-label="t('widget.install.menu')"
                  @click.stop="widgetInstall.start({ entry, title: entry.title })"
                />
                <!-- The two publish doors, as in the widget header: post it to the
                     community for free, or sell it on the Marketplace. -->
                <template v-if="!isDraft(entry)">
                  <UTooltip :text="t('widget.publishDoors.post')">
                    <UButton
                      :icon="COMMUNITY_ICON"
                      color="neutral"
                      variant="ghost"
                      size="3xs"
                      square
                      class="opacity-0 transition-opacity focus-visible:opacity-100 group-hover:opacity-100 pointer-coarse:opacity-100"
                      :aria-label="t('widget.publishDoors.post')"
                      @click.stop="postEntry(entry)"
                    />
                  </UTooltip>
                  <UTooltip :text="t('widget.publishDoors.sell')">
                    <UButton
                      icon="i-lucide-store"
                      color="neutral"
                      variant="ghost"
                      size="3xs"
                      square
                      class="opacity-0 transition-opacity focus-visible:opacity-100 group-hover:opacity-100 pointer-coarse:opacity-100"
                      :aria-label="t('widget.publishDoors.sell')"
                      @click.stop="openPublish(entry)"
                    />
                  </UTooltip>
                </template>
                <UButton
                  :icon="isDraft(entry) ? 'i-lucide-play' : 'i-lucide-plus'"
                  color="neutral"
                  variant="soft"
                  size="3xs"
                  square
                  :aria-label="isDraft(entry) ? t('library.resumeDraft') : t('library.addCopyToCanvas')"
                  @click.stop="deployFromLibrary(entry)"
                />
              </template>
            </template>
          </LibraryRow>

          <!-- Earlier snapshots of this same widget, folded away by default: the
               point is to shorten the list, and they are a detail of one widget.
               Indented under their head rather than nested inside it, so an open
               family reads as a branch of the list it belongs to. -->
          <ul
            v-if="rest.length && !selecting && expandedFamilies.has(key)"
            :class="layout === 'tile'
              ? 'mt-1 flex flex-col rounded-md border border-default px-2 py-1'
              : 'mb-1 ml-[1.4rem] flex flex-col border-l border-default pl-2'"
          >
            <li
              v-for="member in [entry, ...rest]"
              :key="member.id"
              class="flex items-center gap-1.5 rounded-md py-0.5 pr-1 hover:bg-elevated/60"
            >
              <span class="family-version">v{{ member.versions.length }}</span>
              <span class="min-w-0 flex-1 truncate text-[11px] text-dimmed">
                {{ editedAgo(member) }}
                <template v-if="member.id === entry.id"> · {{ $t('library.familyCurrent') }}</template>
              </span>
              <UButton
                v-if="member.id !== entry.id"
                icon="i-lucide-trash-2"
                color="error"
                variant="ghost"
                size="3xs"
                square
                :aria-label="$t('library.deleteSavedWidget')"
                @click.stop="pendingDelete = member"
              />
              <UButton
                :icon="isDraft(member) ? 'i-lucide-play' : 'i-lucide-plus'"
                color="neutral"
                variant="ghost"
                size="3xs"
                square
                :aria-label="isDraft(member) ? t('library.resumeDraft') : t('library.addCopyToCanvas')"
                @click.stop="deployFromLibrary(member)"
              />
            </li>
          </ul>
        </div>
      </div>
    </div>
  </div>

  <UiConfirmModal
    :open="!!pendingDelete"
    :title="$t('library.deleteSavedWidgetTitle')"
    :description="pendingDelete
      ? $t('library.deleteSavedWidgetDesc', { title: pendingDelete.title })
      : ''"
    :confirm-label="$t('library.delete')"
    @update:open="(v) => { if (!v) pendingDelete = null }"
    @confirm="confirmDelete"
  />

  <UiConfirmModal
    :open="bulkDeleteOpen"
    :title="$t('library.deleteSelectedTitle')"
    :description="$t('library.deleteSelectedDesc', { n: selected.size }, selected.size)"
    :confirm-label="$t('library.delete')"
    @update:open="(v) => { if (!v) bulkDeleteOpen = false }"
    @confirm="confirmBulkDelete"
  />

  <MarketplaceShareAssetModal
    v-model:open="publishOpen"
    kind="widget"
    :title="publishTarget?.title ?? ''"
    :widget-count="1"
    :summary="t('marketplace.publish.summaryWidget')"
    :description="publishTargetMeta?.description"
    :category="publishTargetMeta?.category"
    :category-by-author="publishTarget?.meta?.categoryByAuthor === true"
    :category-pending="publishMetaPending"
    :tags="publishTargetMeta?.tags"
    :origin="publishTarget?.origin ?? null"
    :origin-is-mine="originIsMine"
    :saved-wallet="savedWallet"
    :publishing="publishing || preparingPublish"
    :version-count="publishTarget?.versions.length ?? 0"
    :chat-count="publishTarget?.chat?.length ?? 0"
    :is-website="publishIsWebsite"
    :thumbnail="publishPicture?.src.value ?? null"
    :thumbnail-pending="publishPicture?.pending.value ?? false"
    :version-number="publishPicture?.version ?? null"
    :can-retake-thumbnail="publishPicture?.canRetake ?? false"
    @retake-thumbnail="publishPicture?.retake()"
    @publish="onPublish"
  />
</template>

<style scoped>
/* The disclosure that says these lines are one widget. It occupies the same 1rem
   the spacer holds for chevron-less lines, so every thumbnail in the list sits on
   one axis whether or not its widget has a history. */
.family-toggle {
  display: inline-flex;
  height: 1rem;
  width: 1rem;
  flex-shrink: 0;
  align-items: center;
  justify-content: center;
  border-radius: 0.25rem;
  /* A wash so the chevron survives sitting on a captured banner, and still
     reads as a quiet control on the line. */
  background: color-mix(in oklch, var(--ui-bg) 70%, transparent);
  color: var(--ui-text-dimmed);
  cursor: pointer;
  transition: color 0.12s, background 0.12s;
}

.family-toggle:hover {
  background: var(--ui-bg-accented);
  color: var(--ui-text-highlighted);
}

/* The version each earlier snapshot is, as a chip rather than prose: the number is
   the thing being compared down this list, so it gets a fixed width to line up.
   Deliberately the same chip as the line's own vN — an expanded family is the same
   column continued one level down. */
.family-version {
  display: inline-flex;
  min-width: 1.6rem;
  flex-shrink: 0;
  align-items: center;
  justify-content: center;
  border-radius: 0.25rem;
  background: color-mix(in oklch, var(--ui-primary) 12%, transparent);
  padding: 0 0.25rem;
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  font-size: 9.5px;
  font-weight: 650;
  color: var(--ui-primary);
}
</style>


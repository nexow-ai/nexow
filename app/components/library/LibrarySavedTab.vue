<script setup lang="ts">
// The Library tab of the widgets panel: persisted, reusable widget entries.
// The list auto-fills (every closed non-empty widget archives here), so it
// ships the anti-clutter kit: title search, sort (recently edited by default),
// and a selection mode for bulk deletion. List ⇄ card grid is not a control
// here — like every other tab it follows the panel's width (useLibraryLayout).
// Reads the shared stores directly; the parent only loads them when the panel
// opens.
import { isDraftEntry, stampLibraryEntryOrigin, type LibraryEntry } from '~/widgets/db'
import { usePersistedStringState } from '~/composables/ui-chrome/usePersistedState'
import { detectWidgetConnectors } from '~/composables/marketplace/useAssetPublish'
import type { ShareMeta } from '~/composables/marketplace/useShareDialog'
import { publishWidgetArtifact } from '~/utils/community/widgetArtifact'
import { notify } from '~/utils/notify'

const { t } = useI18n({ useScope: 'global' })
const { activeDashboard, addWidget, deployFromLibrary } = useDashboards()
const { library, loadLibrary, renameLibrary, removeFromLibrary } = useWidgetLibrary()
const { thumbnailFor, isFresh } = useWidgetThumbnails()
const { startDrag, endLibraryDrag } = useWidgetDnD()
const { layout, gridClass } = useLibraryLayout()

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

/** Families whose earlier snapshots are on screen. Collapsed by default: the point
 *  is to shorten the list, and the older snapshots are a detail of one widget. */
const expandedFamilies = ref(new Set<string>())

function toggleFamily(key: string) {
  const next = new Set(expandedFamilies.value)
  if (!next.delete(key)) next.add(key)
  expandedFamilies.value = next
}

/** Compact relative "edited …" stamp ("5m", "2h", "3d", then a date). */
function editedAgo(entry: LibraryEntry): string {
  const then = entry.updatedAt ?? entry.createdAt
  if (!then) return ''
  const mins = Math.floor((Date.now() - then) / 60000)
  if (mins < 1) return t('library.editedNow')
  const stamp = mins < 60
    ? `${mins}m`
    : mins < 1440
      ? `${Math.floor(mins / 60)}h`
      : mins < 10080
        ? `${Math.floor(mins / 1440)}d`
        : new Date(then).toLocaleDateString()
  return t('library.editedAgo', { time: stamp })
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

const publishTarget = ref<LibraryEntry | null>(null)
const publishOpen = ref(false)

function openPublish(entry: LibraryEntry) {
  if (!requireAccount()) return
  publishTarget.value = entry
  publishOpen.value = true
}

/** True when the parent version is the viewer's own — an update, not a remake. */
const originIsMine = computed(() => isMine(publishTarget.value?.origin))

async function onPublish(meta: ShareMeta) {
  const entry = publishTarget.value
  if (!entry) return
  const code = entry.versions.find((v) => v.id === entry.activeVersionId)?.code ?? ''
  const connectors = detectWidgetConnectors(code)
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
    shareToFeed: meta.shareToFeed,
    priceUsdc: meta.priceUsdc,
    sellerWallet: meta.sellerWallet,
    media: meta.media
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
  await loadLibrary()
  publishOpen.value = false
  notify({ level: 'success', title: t('marketplace.publish.published', { version: result.version }) })
}

function createWidget() {
  addWidget(activeDashboard.value?.id)
}
</script>

<template>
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
    <!-- Toolbar: search, sort, view toggle, selection mode. -->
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
    <div v-if="presentCategories.length" class="flex shrink-0 items-center gap-1 overflow-x-auto pb-2">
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
           column, cards once there is room for the thumbnail to carry recall. -->
      <div class="pb-2" :class="gridClass">
        <LibraryRow
          v-for="{ key, head: entry, rest } in families"
          :key="key"
          :title="entry.title"
          :subtitle="editedAgo(entry)"
          preview
          :layout="layout"
          :draggable="!selecting"
          :editable="!selecting"
          :icon="isDraft(entry) ? 'i-lucide-message-square-dashed' : 'i-lucide-layout-dashboard'"
          :thumbnail="thumbnailFor(entry.id)"
          :version="entry.versions.length"
          :badge="isDraft(entry) ? t('library.draftBadge') : undefined"
          badge-class="text-warning"
          :fresh="isFresh(entry.id)"
          :class="selecting && selected.has(entry.id) ? 'ring-2 ring-inset ring-primary' : ''"
          @rename="renameLibrary(entry.id, $event)"
          @dragstart="startDrag($event, 'library', entry.id, entry.title)"
          @dragend="endLibraryDrag"
          @click="selecting && toggleSelected(entry.id)"
        >
          <!-- Earlier snapshots of this same widget, folded away. Rendered INSIDE the
               card rather than as siblings: the container is a CSS grid, so anything
               emitted between two cards lands in the next cell instead of under this
               one. Hidden during selection mode, where a card is a checkbox. -->
          <template v-if="rest.length && !selecting" #footer>
            <div class="mt-1">
              <button
                type="button"
                class="family-toggle"
                :aria-expanded="expandedFamilies.has(key)"
                @click.stop="toggleFamily(key)"
              >
                <UIcon
                  :name="expandedFamilies.has(key) ? 'i-lucide-chevron-down' : 'i-lucide-chevron-right'"
                  class="size-3 shrink-0"
                />
                {{ $t('library.familyVersions', { n: rest.length + 1 }, rest.length + 1) }}
              </button>
              <ul
                v-if="expandedFamilies.has(key)"
                class="mt-1 flex flex-col gap-0.5 border-t border-default pt-1"
              >
                <li
                  v-for="member in [entry, ...rest]"
                  :key="member.id"
                  class="flex items-center gap-1.5"
                >
                  <span class="family-version">v{{ member.versions.length }}</span>
                  <span class="min-w-0 flex-1 truncate text-[10px] text-dimmed">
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
          </template>

          <template #actions>
            <template v-if="selecting">
              <span class="flex size-5 items-center justify-center rounded-full border border-default bg-default">
                <UIcon v-if="selected.has(entry.id)" name="i-lucide-check" class="size-3.5 text-primary" />
              </span>
            </template>
            <template v-else>
              <UButton
                icon="i-lucide-trash-2"
                color="error"
                variant="ghost"
                size="xs"
                square
                class="opacity-0 transition-opacity group-hover:opacity-100 pointer-coarse:opacity-100"
                :aria-label="$t('library.deleteSavedWidget')"
                @click.stop="pendingDelete = entry"
              />
              <UTooltip v-if="!isDraft(entry)" :text="t('library.publish')">
                <UButton
                  icon="i-lucide-upload"
                  color="neutral"
                  variant="soft"
                  size="xs"
                  square
                  :aria-label="t('library.publish')"
                  @click.stop="openPublish(entry)"
                />
              </UTooltip>
              <UButton
                :icon="isDraft(entry) ? 'i-lucide-play' : 'i-lucide-plus'"
                color="neutral"
                variant="soft"
                size="xs"
                square
                :aria-label="isDraft(entry) ? t('library.resumeDraft') : t('library.addCopyToCanvas')"
                @click.stop="deployFromLibrary(entry)"
              />
            </template>
          </template>
        </LibraryRow>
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
    :description="publishTarget?.meta?.description"
    :category="publishTarget?.meta?.category"
    :tags="publishTarget?.meta?.tags"
    :origin="publishTarget?.origin ?? null"
    :origin-is-mine="originIsMine"
    :saved-wallet="savedWallet"
    :publishing="publishing"
    :version-count="publishTarget?.versions.length ?? 0"
    :chat-count="publishTarget?.chat?.length ?? 0"
    @publish="onPublish"
  />
</template>

<style scoped>
/* "3 versions" — the affordance that says these cards are one widget. Quiet at rest
   (it sits under a title it must not compete with), legible on approach. */
.family-toggle {
  display: inline-flex;
  align-items: center;
  gap: 0.2rem;
  border-radius: 0.25rem;
  padding: 0.05rem 0.15rem;
  margin-left: -0.15rem;
  font-size: 10px;
  font-weight: 600;
  color: var(--ui-text-dimmed);
  cursor: pointer;
  transition: color 0.12s, background 0.12s;
}

.family-toggle:hover {
  background: var(--ui-bg-elevated);
  color: var(--ui-text-highlighted);
}

/* The version each earlier snapshot is, as a chip rather than prose: the number is
   the thing being compared down this list, so it gets a fixed width to line up. */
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


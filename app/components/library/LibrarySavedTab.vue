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
import {
  libraryAgeStamp, libraryCards, savedVersionKeys,
  type LibraryCard, type LibraryFolder, type LibraryView
} from '~/widgets/libraryOrganisation'

const { t } = useI18n({ useScope: 'global' })
const { activeDashboard, addWidget, deployFromLibrary, workspaces, activeWorkspaceId, setActiveWorkspace, focusWidget, toggleWidgetHidden } = useDashboards()
const { isPanelExpanded, collapsePanel, expandPanel } = usePanelExpand()
const editorTab = useWidgetEditorTab()

// ---- Where each card's widget is on the canvas ----------------------------------
// A card follows one canvas instance (entry.sourceWidgetId). When that instance is
// on a screen, the card's main action is "See on screen" — it used to be Add, which
// placed a second widget and, with it, a second card for the same thing.
interface Placement { workspaceId: string; dashboardId: string; screenName: string; hidden: boolean }
const placements = computed(() => {
  const map = new Map<string, Placement>()
  for (const ws of workspaces.value) {
    for (const d of ws.dashboards) {
      for (const w of d.widgets) map.set(w.id, { workspaceId: ws.id, dashboardId: d.id, screenName: d.name, hidden: !!w.hidden })
    }
  }
  return map
})
function placementOf(entry: LibraryEntry): Placement | null {
  return entry.sourceWidgetId && !entry.pinned ? placements.value.get(entry.sourceWidgetId) ?? null : null
}

/** Show the canvas behind a maximized panel (a "See on screen", a drag). */
function revealCanvas() {
  if (isPanelExpanded('library')) collapsePanel()
}

function showOnScreen(entry: LibraryEntry, edit = false) {
  const where = placementOf(entry)
  if (!where || !entry.sourceWidgetId) return
  revealCanvas()
  if (where.hidden) toggleWidgetHidden(where.dashboardId, entry.sourceWidgetId)
  if (where.workspaceId !== activeWorkspaceId.value) setActiveWorkspace(where.workspaceId)
  focusWidget(where.dashboardId, entry.sourceWidgetId)
  if (edit) editorTab.open(entry.sourceWidgetId, 'prompt')
}

/** The card's main action: see it where it is, or put it back (the same widget). */
async function primaryAction(entry: LibraryEntry) {
  if (placementOf(entry)) {
    showOnScreen(entry)
    return
  }
  await deployFromLibrary(entry)
}

async function duplicateEntry(entry: LibraryEntry) {
  await deployFromLibrary(entry, undefined, { duplicate: true })
}

/** Edit: open the widget's editor on the canvas, putting it back first if needed. */
async function editEntry(entry: LibraryEntry) {
  tryEntry.value = null
  if (placementOf(entry)) {
    showOnScreen(entry, true)
    return
  }
  const id = await deployFromLibrary(entry)
  if (!id || !activeDashboard.value) return
  revealCanvas()
  focusWidget(activeDashboard.value.id, id)
  editorTab.open(id, 'prompt')
}

// ---- Try it: a card opens on the full-window stage --------------------------------
const tryEntry = ref<LibraryEntry | null>(null)
const tryOpen = computed({
  get: () => !!tryEntry.value,
  set: (open: boolean) => { if (!open) tryEntry.value = null }
})
const tryArtifact = computed(() => {
  const entry = tryEntry.value
  if (!entry || !entry.versions.length) return null
  return { kind: 'widget', title: entry.title, versions: entry.versions, activeVersionId: entry.activeVersionId, meta: entry.meta } as unknown as import('~/types/profileFeed').WidgetArtifact
})

function onCardClick(event: MouseEvent, entry: LibraryEntry) {
  if (selecting.value) {
    toggleSelected(entry.id)
    return
  }
  // The name renames on double-click; a single click there is not "open".
  if ((event.target as HTMLElement | null)?.closest('[data-library-label]')) return
  if (isDraft(entry)) {
    void deployFromLibrary(entry)
    return
  }
  tryEntry.value = entry
}

// ---- Dragging out of a maximized panel ----------------------------------------------
// The canvas is under the panel, so there was nowhere to drop. A drag folds the panel
// to its column (the canvas shows) and the panel comes back when the drag ends.
let restoreExpandAfterDrag = false
function onCardDragStart(event: DragEvent, entry: LibraryEntry) {
  startDrag(event, 'library', entry.id, entry.title)
  restoreExpandAfterDrag = isPanelExpanded('library')
  // After the browser has taken its drag image: folding first would snapshot nothing.
  if (restoreExpandAfterDrag) requestAnimationFrame(() => collapsePanel())
}
function onCardDragEnd() {
  endLibraryDrag()
  if (restoreExpandAfterDrag) expandPanel('library')
  restoreExpandAfterDrag = false
}
const widgetInstall = useWidgetInstall()
const {
  library, loadLibrary, renameLibrary, removeFromLibrary,
  setFavorite, keepEntry, setInFolder, pinVersion, redundantCopies, cleanUpRedundantCopies
} = useWidgetLibrary()
const { pictureFor, thumbnailFor, isFresh, setThumbnail } = useWidgetThumbnails()
const { startDrag, endLibraryDrag } = useWidgetDnD()
// The category column is the first thing a narrow panel drops: the title is what
// the list is scanned by, and the chips above already say which filter is on.
// Widgets are phone cards at every panel width (the 9:16 card of Discover and the Store).
const { showMeta: showCategory, phoneGridClass } = useLibraryLayout()

// --- Search + sort + filter ---------------------------------------------------
type LibrarySort = 'recent' | 'name' | 'versions'
const query = ref('')
const sort = usePersistedStringState<LibrarySort>('nexow-library-sort', 'recent')
/** Grid (the 9:16 cards) or a list — name, category, date, where it is — which is
 *  what finds one widget among two hundred. */
const display = usePersistedStringState<'grid' | 'list'>('nexow-library-display', 'grid')

const sortLabels = computed<Record<LibrarySort, string>>(() => ({
  recent: t('library.sortRecent'),
  name: t('library.sortName'),
  versions: t('library.sortVersions')
}))

function normalize(s: string): string {
  return s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase()
}

// Categories live in the filter menu: the chip row belongs to the owner's own folders.
const category = ref<string | null>(null)
const presentCategories = computed<string[]>(() => {
  const seen = new Set<string>()
  for (const e of library.value) {
    const c = e.meta?.category
    if (c) seen.add(c)
  }
  return [...seen].sort()
})

const filterItems = computed(() => [
  [{ type: 'label' as const, label: t('library.sortLabel') }],
  (['recent', 'name', 'versions'] as const).map((value) => ({
    label: sortLabels.value[value],
    type: 'checkbox' as const,
    checked: sort.value === value,
    onSelect: () => { sort.value = value }
  })),
  ...(presentCategories.value.length
    ? [
        [{ type: 'label' as const, label: t('library.org.category') }],
        [null, ...presentCategories.value].map((c) => ({
          label: c ? t(`widget.categories.${c}`, c) : t('library.org.allCategories'),
          type: 'checkbox' as const,
          checked: category.value === c,
          onSelect: () => { category.value = c }
        }))
      ]
    : [])
])

// --- Mailboxes: all, favorites, saved versions, folders ------------------------
const { folders, colorClass, createFolder } = useLibraryFolders()
const view = usePersistedStringState<LibraryView>('nexow-library-view', 'all')
// A folder deleted on another device leaves this one pointing at nothing.
watchEffect(() => {
  if (view.value.startsWith('folder:') && !folders.value.some((f) => `folder:${f.id}` === view.value)) view.value = 'all'
})

function inView(e: LibraryEntry): boolean {
  if (view.value === 'favorites') return !!e.favorite
  if (view.value === 'saved') return !!e.pinned
  if (view.value.startsWith('folder:')) return !!e.folderIds?.includes(view.value.slice(7))
  return true
}

const counts = computed(() => {
  const perFolder: Record<string, number> = {}
  let favorites = 0
  let saved = 0
  for (const e of library.value) {
    if (e.favorite) favorites++
    if (e.pinned) saved++
    for (const f of e.folderIds ?? []) perFolder[f] = (perFolder[f] ?? 0) + 1
  }
  return { all: libraryCards(library.value).length, favorites, saved, folders: perFolder }
})

const entries = computed<LibraryEntry[]>(() => {
  const q = normalize(query.value.trim())
  let filtered = library.value.filter(inView)
  if (q) {
    filtered = filtered.filter((e) => {
      const hay = normalize([e.title, e.meta?.description ?? '', ...(e.meta?.tags ?? [])].join(' '))
      return hay.includes(q)
    })
  }
  if (category.value) filtered = filtered.filter((e) => e.meta?.category === category.value)
  return filtered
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

// --- Cards --------------------------------------------------------------------
//
// One card per widget (see ~/widgets/libraryOrganisation). A live widget's card is
// refreshed in place by every build, so its history lives INSIDE it (the History
// dialog), not as a trail of look-alike cards. Older automatic copies, filed before
// that, fold under the card unless the owner starred, filed or saved them.
const cards = computed<LibraryCard[]>(() => {
  const list = libraryCards(entries.value)
  switch (sort.value) {
    case 'name':
      return list.sort((a, b) => a.entry.title.localeCompare(b.entry.title))
    case 'versions':
      return list.sort((a, b) => b.entry.versions.length - a.entry.versions.length)
    default:
      return list.sort((a, b) => (b.entry.updatedAt ?? 0) - (a.entry.updatedAt ?? 0))
  }
})

// Sections, on the plain "All" view only (no search, filter, folder or selection):
// drafts waiting to be finished, the six most recent, then everything else. A flat
// grid of 200 cards had no starting point.
const RECENT_COUNT = 6
type GridItem = { kind: 'header'; key: string; label: string; icon: string } | { kind: 'card'; key: string; card: LibraryCard }
const gridItems = computed<GridItem[]>(() => {
  const all = cards.value
  const plain = view.value === 'all' && !query.value.trim() && !category.value && !selecting.value && sort.value === 'recent'
  if (!plain || all.length <= RECENT_COUNT) return all.map((card) => ({ kind: 'card' as const, key: card.key, card }))
  const drafts = all.filter((c) => isDraft(c.entry))
  const built = all.filter((c) => !isDraft(c.entry))
  const items: GridItem[] = []
  const section = (key: string, label: string, icon: string, list: LibraryCard[]) => {
    if (!list.length) return
    items.push({ kind: 'header', key: `h:${key}`, label, icon })
    for (const card of list) items.push({ kind: 'card', key: card.key, card })
  }
  section('drafts', t('library.sections.drafts'), 'i-lucide-message-square-dashed', drafts)
  section('recent', t('library.sections.recent'), 'i-lucide-clock', built.slice(0, RECENT_COUNT))
  section('rest', t('library.sections.all'), 'i-lucide-library', built.slice(RECENT_COUNT))
  return items
})

/** Site per listed widget, resolved once per list change rather than once per
 *  render: reading it means scanning the entry's code. */
const embedUrls = computed(() => {
  const byEntryId = new Map<string, string>()
  for (const { entry } of cards.value) {
    const url = embedUrlOf(entry)
    if (url) byEntryId.set(entry.id, url)
  }
  return byEntryId
})

function folderNamesOf(entry: LibraryEntry): LibraryFolder[] {
  if (!entry.folderIds?.length) return []
  return folders.value.filter((f) => entry.folderIds!.includes(f.id))
}

/** The card's ⋯ menu: install, the two publish doors, then delete — last and red. */
function cardMenu(entry: LibraryEntry) {
  const draft = isDraft(entry)
  return [
    draft
      ? []
      : [
          { label: t('library.duplicate'), icon: 'i-lucide-copy', onSelect: () => { void duplicateEntry(entry) } },
          { label: t('widget.install.menu'), icon: 'i-lucide-monitor-smartphone', onSelect: () => widgetInstall.start({ entry, title: entry.title }) },
          { label: t('widget.publishDoors.post'), icon: COMMUNITY_ICON, onSelect: () => postEntry(entry) },
          { label: t('widget.publishDoors.sell'), icon: 'i-lucide-store', onSelect: () => openPublish(entry) }
        ],
    [{ label: t('library.deleteSavedWidget'), icon: 'i-lucide-trash-2', color: 'error' as const, onSelect: () => { pendingDelete.value = entry } }]
  ].filter((group) => group.length)
}

function folderMenu(entry: LibraryEntry) {
  return [
    folders.value.map((f) => ({
      label: f.name,
      icon: 'i-lucide-folder',
      type: 'checkbox' as const,
      checked: !!entry.folderIds?.includes(f.id),
      onUpdateChecked: (checked: boolean) => { void setInFolder(entry.id, f.id, checked) },
      onSelect: (e: Event) => e.preventDefault()
    })),
    [{ label: t('library.org.newFolder'), icon: 'i-lucide-folder-plus', onSelect: () => openNewFolderFor([entry.id]) }]
  ].filter((group) => group.length)
}

// "Nueva carpeta…" from a card or the selection bar: create it and file the cards in it.
const newFolderFor = ref<string[] | null>(null)
const newFolderName = ref('')
function openNewFolderFor(ids: string[]) {
  newFolderFor.value = ids
  newFolderName.value = ''
}
async function submitNewFolder() {
  const ids = newFolderFor.value ?? []
  const folder = createFolder(newFolderName.value)
  newFolderFor.value = null
  if (!folder) return
  for (const id of ids) await setInFolder(id, folder.id, true)
}

async function onFolderDrop(folderId: string, entryId: string) {
  await setInFolder(entryId, folderId, true)
  const folder = folders.value.find((f) => f.id === folderId)
  if (folder) notify({ level: 'success', title: t('library.org.addedToFolder', { name: folder.name }) })
}

/** The line's right-hand column. Bare ("6m"), because the column IS the sentence:
 *  twenty rows each spelling out "edited 6m ago" is the noise a list is meant to
 *  remove. `editedAgo` still supplies the full phrase as the column's tooltip. */
function editedStamp(entry: LibraryEntry): string {
  const then = entry.updatedAt ?? entry.createdAt
  if (!then) return ''
  const mins = Math.floor((Date.now() - then) / 60000)
  return mins < 1 ? t('library.editedNowShort') : libraryAgeStamp(then)
}

/** Compact relative "edited …" stamp ("5m", "2h", "3d", then a date). */
function editedAgo(entry: LibraryEntry): string {
  const then = entry.updatedAt ?? entry.createdAt
  if (!then) return ''
  const mins = Math.floor((Date.now() - then) / 60000)
  if (mins < 1) return t('library.editedNow')
  return t('library.editedAgo', { time: libraryAgeStamp(then) })
}

// --- History ------------------------------------------------------------------
const historyKey = ref<string | null>(null)
const historyCard = computed(() => cards.value.find((c) => c.key === historyKey.value) ?? null)
const historyOpen = computed({
  get: () => !!historyCard.value,
  set: (v: boolean) => { if (!v) historyKey.value = null }
})
const redundantIds = computed(() => new Set(redundantCopies.value.map((e) => e.id)))
const savedKeys = computed(() => savedVersionKeys(library.value))

function hasHistory(card: LibraryCard): boolean {
  return card.entry.versions.length > 1 || card.olderCopies.length > 0
}

async function onPinVersion(versionId: string, n: number) {
  const entry = historyCard.value?.entry
  if (!entry) return
  const title = t('library.org.savedVersionTitle', { title: entry.title, n })
  const saved = await pinVersion(entry, versionId, title)
  if (saved) notify({ level: 'success', title: t('library.org.versionSaved', { title }) })
}

async function onKeepCopy(copy: LibraryEntry) {
  await keepEntry(copy.id)
  notify({ level: 'success', title: t('library.org.copyKept') })
}

// --- Cleanup of old automatic copies ------------------------------------------
const cleanupOpen = ref(false)
const pendingRedundant = ref<LibraryEntry[] | null>(null)

async function confirmCleanup() {
  const n = await cleanUpRedundantCopies()
  if (n) notify({ level: 'success', title: t('library.org.cleanupDone', { n }, n) })
}

async function confirmFamilyCleanup() {
  const list = pendingRedundant.value ?? []
  for (const e of list) await removeFromLibrary(e.id)
  pendingRedundant.value = null
  if (list.length) notify({ level: 'success', title: t('library.org.cleanupDone', { n: list.length }, list.length) })
}

// --- Selection mode + bulk actions --------------------------------------------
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

const visibleEntries = computed(() => cards.value.map((c) => c.entry))

const allVisibleSelected = computed(() =>
  visibleEntries.value.length > 0 && visibleEntries.value.every((e) => selected.value.has(e.id))
)

function toggleSelectAll() {
  selected.value = allVisibleSelected.value
    ? new Set()
    : new Set(visibleEntries.value.map((e) => e.id))
}

const selectedAllFavorite = computed(() =>
  selected.value.size > 0 && [...selected.value].every((id) => library.value.find((e) => e.id === id)?.favorite)
)

async function bulkFavorite() {
  const favorite = !selectedAllFavorite.value
  for (const id of selected.value) await setFavorite(id, favorite)
}

const bulkFolderItems = computed(() => [
  folders.value.map((f) => ({
    label: f.name,
    icon: 'i-lucide-folder',
    onSelect: async () => {
      for (const id of selected.value) await setInFolder(id, f.id, true)
      notify({ level: 'success', title: t('library.org.addedToFolder', { name: f.name }) })
    }
  })),
  [{ label: t('library.org.newFolder'), icon: 'i-lucide-folder-plus', onSelect: () => openNewFolderFor([...selected.value]) }]
].filter((group) => group.length))

async function confirmBulkDelete() {
  for (const id of selected.value) await removeFromLibrary(id)
  selected.value = new Set()
  selecting.value = false
}

const emptyViewMessage = computed(() => {
  if (query.value.trim() || category.value) return t('library.searchEmpty')
  if (view.value === 'favorites') return t('library.org.emptyFavorites')
  if (view.value === 'saved') return t('library.org.emptySaved')
  if (view.value.startsWith('folder:')) return t('library.org.emptyFolder')
  return t('library.searchEmpty')
})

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
    <!-- Toolbar: search, sort + category, selection mode. The list/grid switch is
         the panel's width, not a button (see useLibraryLayout). -->
    <div class="flex shrink-0 items-center gap-1 pb-2 pt-1">
      <UInput
        v-model="query"
        icon="i-lucide-search"
        size="xs"
        class="min-w-0 flex-1"
        :placeholder="$t('library.searchPlaceholder')"
      />
      <UDropdownMenu :items="filterItems" size="xs" :content="{ align: 'end' }">
        <UButton
          icon="i-lucide-sliders-horizontal"
          :label="sortLabels[sort]"
          :color="category ? 'primary' : 'neutral'"
          :variant="category ? 'soft' : 'ghost'"
          size="xs"
          class="shrink-0"
          :aria-label="$t('library.org.filter')"
          data-testid="library-filter"
        />
      </UDropdownMenu>
      <!-- Old automatic copies a newer card already holds: a quiet count on a button,
           not a yellow banner at the head of the library. -->
      <UTooltip
        v-if="redundantCopies.length && view === 'all' && !selecting"
        :text="$t('library.org.cleanupBanner', { n: redundantCopies.length }, redundantCopies.length)"
      >
        <span data-testid="library-cleanup-banner" class="inline-flex shrink-0">
          <span class="sr-only">{{ $t('library.org.cleanupBanner', { n: redundantCopies.length }, redundantCopies.length) }}</span>
          <UButton
            icon="i-lucide-eraser"
            :label="String(redundantCopies.length)"
            color="neutral"
            variant="ghost"
            size="xs"
            class="tabular-nums"
            :aria-label="$t('library.org.cleanupAction')"
            data-testid="library-cleanup"
            @click="cleanupOpen = true"
          />
        </span>
      </UTooltip>
      <div class="flex shrink-0 rounded-full bg-elevated/60 p-0.5 ring-1 ring-inset ring-default" role="group" :aria-label="t('library.display.label')">
        <UTooltip v-for="d in (['grid', 'list'] as const)" :key="d" :text="t(`library.display.${d}`)">
          <button
            type="button"
            class="flex size-6 items-center justify-center rounded-full transition-colors"
            :class="display === d ? 'bg-default text-highlighted shadow-xs ring-1 ring-default' : 'text-muted hover:text-highlighted'"
            :aria-label="t(`library.display.${d}`)"
            :aria-pressed="display === d"
            :data-testid="`library-display-${d}`"
            @click="display = d"
          >
            <UIcon :name="d === 'grid' ? 'i-lucide-layout-grid' : 'i-lucide-list'" class="size-3.5" />
          </button>
        </UTooltip>
      </div>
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

    <!-- The owner's mailboxes: all, favorites, saved versions, their folders. -->
    <LibraryFolderRail v-model:view="view" :counts="counts" @drop="onFolderDrop" />

    <!-- Selection bar -->
    <div
      v-if="selecting"
      class="mb-2 flex shrink-0 flex-wrap items-center gap-1.5 rounded-md bg-elevated/60 px-2 py-1.5"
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
      <UTooltip :text="selectedAllFavorite ? $t('library.org.unfavorite') : $t('library.org.favorite')">
        <UButton
          icon="i-lucide-star"
          color="neutral"
          variant="soft"
          size="3xs"
          square
          :class="selectedAllFavorite ? 'text-amber-400' : ''"
          :disabled="!selected.size"
          :aria-label="selectedAllFavorite ? $t('library.org.unfavorite') : $t('library.org.favorite')"
          data-testid="bulk-favorite"
          @click="bulkFavorite"
        />
      </UTooltip>
      <UDropdownMenu :items="bulkFolderItems" size="xs" :disabled="!selected.size">
        <UButton
          icon="i-lucide-folder-input"
          :label="$t('library.org.folders')"
          color="neutral"
          variant="soft"
          size="3xs"
          :disabled="!selected.size"
          data-testid="bulk-folder"
        />
      </UDropdownMenu>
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

    <p v-if="!cards.length" class="px-2 py-6 text-center text-xs text-muted" data-testid="library-empty-view">
      {{ emptyViewMessage }}
    </p>

    <div v-else class="min-h-0 flex-1 overflow-y-auto">
      <!-- Phone cards, as many columns as the panel's width fits (two at least). -->
      <div :class="display === 'list' ? 'flex flex-col gap-0.5' : phoneGridClass" class="pb-2">
        <template v-for="item in gridItems" :key="item.key">
        <h3
          v-if="item.kind === 'header'"
          class="col-span-full flex items-center gap-1.5 px-0.5 pt-2 text-xs font-semibold text-highlighted first:pt-0"
          data-testid="library-section"
        >
          <UIcon :name="item.icon" class="size-3.5 text-muted" />
          {{ item.label }}
        </h3>
        <div v-else v-for="card in [item.card]" :key="card.key">
          <LibraryRow
            :title="card.entry.title"
            :subtitle="editedStamp(card.entry)"
            :subtitle-hint="editedAgo(card.entry)"
            :layout="display === 'list' ? 'row' : 'phone'"
            :draggable="!selecting"
            :editable="!selecting"
            :icon="isDraft(card.entry) ? 'i-lucide-message-square-dashed' : widgetGlyph(card.entry.title) ?? 'i-lucide-layout-dashboard'"
            :thumbnail="embedUrls.has(card.entry.id) ? undefined : pictureFor(card.entry.id)"
            :badge="isDraft(card.entry) ? t('library.draftBadge') : card.entry.pinned ? t('library.org.pinnedBadge') : undefined"
            :badge-class="isDraft(card.entry) ? 'text-warning' : 'text-primary'"
            :fresh="isFresh(card.entry.id)"
            :selected="selecting && selected.has(card.entry.id)"
            @rename="renameLibrary(card.entry.id, $event)"
            @dragstart="onCardDragStart($event, card.entry)"
            @dragend="onCardDragEnd"
            @click="onCardClick($event, card.entry)"
          >
            <!-- Top-left: the star (always shown once set, so favorites read at a
                 glance) and the history, which holds every version of the card. -->
            <template #lead>
              <LibraryCardChips
                v-if="!selecting"
                :favorite="!!card.entry.favorite"
                :has-history="hasHistory(card)"
                :older-copies="card.olderCopies.length"
                @toggle-favorite="setFavorite(card.entry.id, !card.entry.favorite)"
                @open-history="historyKey = card.key"
              />
            </template>

            <!-- An embed widget wears the site's own mark and opens the site
                 itself: its capture is a blank sandbox (see embedUrlOf). -->
            <template v-if="embedUrls.has(card.entry.id)" #thumb>
              <LibrarySiteIcon :url="embedUrls.get(card.entry.id)!" />
            </template>
            <template v-if="embedUrls.has(card.entry.id)" #preview>
              <LibrarySitePreview :url="embedUrls.get(card.entry.id)!" :title="card.entry.title" />
            </template>

            <template v-if="(showCategory && card.entry.meta?.category) || card.entry.folderIds?.length || placementOf(card.entry)" #meta>
              <span class="flex min-w-0 items-center gap-1.5 overflow-hidden text-[11px] text-muted">
                <span v-if="placementOf(card.entry)" class="flex min-w-0 items-center gap-0.5 truncate" data-testid="card-placement">
                  <UIcon name="i-lucide-monitor" class="size-3 shrink-0" />
                  <span class="truncate">{{ placementOf(card.entry)!.screenName }}</span>
                </span>
                <span v-if="showCategory && card.entry.meta?.category" class="shrink-0 truncate capitalize">
                  {{ $t(`widget.categories.${card.entry.meta.category}`, card.entry.meta.category) }}
                </span>
                <span
                  v-for="folder in folderNamesOf(card.entry)"
                  :key="folder.id"
                  class="flex min-w-0 items-center gap-0.5 truncate"
                  data-testid="card-folder"
                >
                  <UIcon name="i-lucide-folder" class="size-3 shrink-0" :class="colorClass(folder)" />
                  <span class="truncate">{{ folder.name }}</span>
                </span>
              </span>
            </template>

            <template #actions>
              <template v-if="selecting">
                <span class="flex size-5 items-center justify-center rounded-full border border-default bg-default">
                  <UIcon v-if="selected.has(card.entry.id)" name="i-lucide-check" class="size-3.5 text-primary" />
                </span>
              </template>
              <template v-else>
                <!-- One clear action, the rest in a menu. Six bare 12px icons in a row
                     (delete, folders, install, post, sell, add) read as noise and were
                     hard to hit. Add / Resume is the labelled main action; filing has
                     its own button; everything else — delete last — is under ⋯. -->
                <div class="flex w-full items-center gap-0.5">
                  <UDropdownMenu :items="folderMenu(card.entry)" size="xs">
                    <UButton
                      icon="i-lucide-folder-input"
                      color="neutral"
                      variant="ghost"
                      size="xs"
                      square
                      class="lib-card-secondary"
                      :aria-label="$t('library.org.folders')"
                      data-testid="card-folders"
                      @click.stop
                    />
                  </UDropdownMenu>
                  <UDropdownMenu :items="cardMenu(card.entry)" size="xs" :content="{ align: 'start' }">
                    <UButton
                      icon="i-lucide-ellipsis"
                      color="neutral"
                      variant="ghost"
                      size="xs"
                      square
                      class="lib-card-secondary"
                      :aria-label="t('library.cardMore')"
                      data-testid="card-more"
                      @click.stop
                    />
                  </UDropdownMenu>
                  <UButton
                    v-if="placementOf(card.entry)"
                    icon="i-lucide-locate-fixed"
                    :label="t('library.seeOnScreen')"
                    color="primary"
                    variant="solid"
                    size="xs"
                    class="ml-auto rounded-full px-2.5"
                    :aria-label="t('library.seeOnScreenOf', { screen: placementOf(card.entry)!.screenName })"
                    data-testid="card-see-on-screen"
                    @click.stop="showOnScreen(card.entry)"
                  />
                  <UButton
                    v-else
                    :icon="isDraft(card.entry) ? 'i-lucide-play' : 'i-lucide-plus'"
                    :label="isDraft(card.entry) ? t('library.resumeShort') : t('library.addShort')"
                    color="primary"
                    variant="solid"
                    size="xs"
                    class="ml-auto rounded-full px-2.5"
                    :aria-label="isDraft(card.entry) ? t('library.resumeDraft') : t('library.addCopyToCanvas')"
                    @click.stop="primaryAction(card.entry)"
                  />
                </div>
              </template>
            </template>
          </LibraryRow>
        </div>
        </template>
      </div>
    </div>
  </div>

  <LibraryHistoryModal
    v-model:open="historyOpen"
    :entry="historyCard?.entry ?? null"
    :older-copies="historyCard?.olderCopies ?? []"
    :redundant-ids="redundantIds"
    :saved-keys="savedKeys"
    @pin="onPinVersion"
    @keep="onKeepCopy"
    @deploy="deployFromLibrary"
    @delete="(e: LibraryEntry) => { pendingDelete = e }"
    @delete-redundant="(list: LibraryEntry[]) => { pendingRedundant = list }"
  />

  <UiConfirmModal
    :open="cleanupOpen"
    :title="$t('library.org.cleanupTitle')"
    :description="$t('library.org.cleanupDesc', { n: redundantCopies.length }, redundantCopies.length)"
    :confirm-label="$t('library.org.cleanupAction')"
    @update:open="(v: boolean) => { if (!v) cleanupOpen = false }"
    @confirm="confirmCleanup"
  />

  <UiConfirmModal
    :open="!!pendingRedundant"
    :title="$t('library.org.cleanupTitle')"
    :description="$t('library.org.cleanupDesc', { n: pendingRedundant?.length ?? 0 }, pendingRedundant?.length ?? 0)"
    :confirm-label="$t('library.org.cleanupAction')"
    @update:open="(v: boolean) => { if (!v) pendingRedundant = null }"
    @confirm="confirmFamilyCleanup"
  />

  <UiModal
    :open="!!newFolderFor"
    :title="$t('library.org.newFolder')"
    @update:open="(v: boolean) => { if (!v) newFolderFor = null }"
  >
    <template #body>
      <form class="flex items-center gap-2" @submit.prevent="submitNewFolder">
        <UInput v-model="newFolderName" autofocus class="min-w-0 flex-1" maxlength="40" :placeholder="$t('library.org.folderName')" />
        <UButton type="submit" :label="$t('library.org.create')" :disabled="!newFolderName.trim()" />
      </form>
    </template>
  </UiModal>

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
  <!-- A card, opened: the widget running full window, with the card's actions. -->
  <CommunityWidgetTryStage
    v-if="tryEntry && tryArtifact"
    v-model:open="tryOpen"
    :title="tryEntry.title"
    :artifact="tryArtifact"
    :preview-id="`${tryEntry.id}:library`"
  >
    <template #actions>
      <UButton
        icon="i-lucide-pencil"
        :label="t('library.edit')"
        color="neutral"
        variant="outline"
        size="sm"
        class="hidden sm:inline-flex"
        data-testid="try-edit"
        @click="editEntry(tryEntry)"
      />
      <UDropdownMenu :items="cardMenu(tryEntry)" size="sm" :content="{ align: 'end' }">
        <UButton icon="i-lucide-ellipsis" color="neutral" variant="ghost" size="sm" square :aria-label="t('library.cardMore')" />
      </UDropdownMenu>
      <UButton
        v-if="placementOf(tryEntry)"
        icon="i-lucide-locate-fixed"
        :label="t('library.seeOnScreenOf', { screen: placementOf(tryEntry)!.screenName })"
        color="primary"
        size="sm"
        data-testid="try-see-on-screen"
        @click="() => { const e = tryEntry!; tryEntry = null; showOnScreen(e) }"
      />
      <UButton
        v-else
        icon="i-lucide-plus"
        :label="t('community.tryStage.addToScreen')"
        color="primary"
        size="sm"
        data-testid="try-add-to-screen"
        @click="() => { const e = tryEntry!; tryEntry = null; void primaryAction(e) }"
      />
    </template>
  </CommunityWidgetTryStage>
</template>

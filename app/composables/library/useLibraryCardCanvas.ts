// The Library card's way to the canvas: where its widget is (a card follows one
// canvas instance, entry.sourceWidgetId), See on screen, Add (the same widget, never
// a second card), an explicit Duplicate, Edit, the try stage a click opens, and the
// drag that folds a maximized panel so the canvas is there to drop on.
import type { LibraryEntry } from '~/widgets/db'
import type { WidgetArtifact } from '~/types/profileFeed'

interface Placement { workspaceId: string; dashboardId: string; screenName: string; hidden: boolean }

export function useLibraryCardCanvas(opts: {
  isDraft: (entry: LibraryEntry) => boolean
  selecting: Ref<boolean>
  toggleSelected: (id: string) => void
}) {
  const { activeDashboard, deployFromLibrary, workspaces, activeWorkspaceId, setActiveWorkspace, focusWidget, toggleWidgetHidden } = useDashboards()
  const { isPanelExpanded, collapsePanel, expandPanel } = usePanelExpand()
  const editorTab = useWidgetEditorTab()
  const { startDrag, endLibraryDrag } = useWidgetDnD()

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

  /** Show the canvas behind a maximized panel. */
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

  /** See it where it is, or put it back — the same widget. */
  async function primaryAction(entry: LibraryEntry) {
    if (placementOf(entry)) showOnScreen(entry)
    else await deployFromLibrary(entry)
  }

  async function duplicateEntry(entry: LibraryEntry) {
    await deployFromLibrary(entry, undefined, { duplicate: true })
  }

  const tryEntry = ref<LibraryEntry | null>(null)
  const tryOpen = computed({
    get: () => !!tryEntry.value,
    set: (open: boolean) => { if (!open) tryEntry.value = null }
  })
  const tryArtifact = computed(() => {
    const entry = tryEntry.value
    if (!entry || !entry.versions.length) return null
    return { kind: 'widget', title: entry.title, versions: entry.versions, activeVersionId: entry.activeVersionId, meta: entry.meta } as unknown as WidgetArtifact
  })

  /** Edit: the widget's editor on the canvas, putting it back first if needed. */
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

  function onCardClick(event: MouseEvent, entry: LibraryEntry) {
    if (opts.selecting.value) {
      opts.toggleSelected(entry.id)
      return
    }
    // The name renames on double-click; a single click there is not "open".
    if ((event.target as HTMLElement | null)?.closest('[data-library-label]')) return
    if (opts.isDraft(entry)) void deployFromLibrary(entry)
    else tryEntry.value = entry
  }

  // The canvas is under a maximized panel: a drag folds the panel to its column and
  // brings it back when the drag ends.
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

  return { placementOf, showOnScreen, primaryAction, duplicateEntry, editEntry, tryEntry, tryOpen, tryArtifact, onCardClick, onCardDragStart, onCardDragEnd }
}

/** The six most recent built cards head the plain view, after the drafts. */
const RECENT_COUNT = 6
export type LibraryGridItem<C> = { kind: 'header'; key: string; label: string; icon: string } | { kind: 'card'; key: string; card: C }

/**
 * The Library grid with its section headers: drafts waiting to be finished, the six
 * most recent, then everything else — on the plain view only (no search, filter,
 * folder or selection). A flat grid of 200 cards had no starting point.
 */
export function sectionLibraryCards<C extends { key: string; entry: LibraryEntry }>(
  cards: C[],
  opts: { plain: boolean; isDraft: (entry: LibraryEntry) => boolean; labels: { drafts: string; recent: string; all: string; closed: string } }
): LibraryGridItem<C>[] {
  if (!opts.plain || cards.length <= RECENT_COUNT) return cards.map((card) => ({ kind: 'card' as const, key: card.key, card }))
  const drafts = cards.filter((c) => opts.isDraft(c.entry))
  // Widgets closed off a screen are archived here (resumeSource), not deleted. They
  // used to fill "Recent" right after a clean-up; they get a section of their own,
  // last, so Recent is what was saved or built.
  const closed = cards.filter((c) => !opts.isDraft(c.entry) && c.entry.resumeSource)
  const built = cards.filter((c) => !opts.isDraft(c.entry) && !c.entry.resumeSource)
  const items: LibraryGridItem<C>[] = []
  const section = (key: string, label: string, icon: string, list: C[]) => {
    if (!list.length) return
    items.push({ kind: 'header', key: `h:${key}`, label, icon })
    for (const card of list) items.push({ kind: 'card', key: card.key, card })
  }
  section('drafts', opts.labels.drafts, 'i-lucide-message-square-dashed', drafts)
  section('recent', opts.labels.recent, 'i-lucide-clock', built.slice(0, RECENT_COUNT))
  section('rest', opts.labels.all, 'i-lucide-library', built.slice(RECENT_COUNT))
  section('closed', opts.labels.closed, 'i-lucide-archive', closed)
  return items
}

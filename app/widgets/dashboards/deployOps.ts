// Widget lifecycle across screens for the useDashboards facade: removing a widget,
// deploying copies (library entry, community artifact, an open widget), moving one
// to another screen/workspace, rescuing orphaned records, and placing one of the
// account's own records by id. Built by createDeployOps(ctx) inside useDashboards().
import { titleFromPrompt } from '~/codegen/titleContract'
import type { ComputedRef, Ref } from 'vue'
import {
  bindLibraryEntrySource,
  getLibrary,
  getWidgetRecord,
  createWidgetRecord,
  deleteWidgetRecord,
  setWidgetChat,
  setWidgetState,
  putWidgetDataItem,
  type LibraryEntry,
  type WidgetChatMessage,
  type WidgetMeta,
  type WidgetVersion,
  type WidgetRuntimeData
} from '~/widgets/db'
import { dropGeometry, nextSlotGeometry } from '~/utils/dashboard/layout'
import { copiedLineage, type LineageInstall, type WidgetLineage } from '~/widgets/lineage'
import { remapChatVersions } from '~/widgets/commit'
import type { PublicCommit } from '~/widgets/history'
import type { WidgetApiSpec } from '~/widgets/apiSpec'
import type { AssetOrigin } from '~/marketplace/assetTypes'
import type { WidgetIconSpec } from '~/widgets/widgetIcon'
import { useWidgetLibrary } from '~/composables/library/useWidgetLibrary'
import { useCustomPanels } from '~/composables/ui-chrome/useCustomPanels'
import type { useRecycleBin } from '~/composables/widgets/useRecycleBin'
import type { useWidgetThumbnails } from '~/composables/widgets/useWidgetThumbnails'
import { cloudHydrated } from '~/sync/replicator'
import { collabProjectedWidgetIds } from '~/sync/collabRouting'
import { isCloudMode } from '~/sync/mode'
import { releaseGroup, retileGroup, uid } from '~/utils/dashboard/tree'
import { COLLAB_WORKSPACE_ID, type Dashboard, type PlaceOnScreen, type Workspace } from '~/widgets/dashboards/types'
import { beginWidgetDataOperation } from '~/widgets/db/operationScope'
import { versionFiles } from '~/widgets/files'
import { notify } from '~/utils/notify'
import { resolveOwnedArchiveSource } from '~/widgets/db/archiveSource'
import { commitOutboxJournal } from '~/sync/outbox'
import { uid as persistenceOwner } from '~/sync/session'

export interface DeployOpsCtx {
  getDashboard: (id?: string) => Dashboard | undefined
  snapshot: () => void
  placeOnScreen: PlaceOnScreen
  avoidTinySlot: () => boolean
  workspaces: Ref<Workspace[]>
  dashboards: Ref<Dashboard[]>
  activeWorkspace: ComputedRef<Workspace>
  activeWorkspaceId: Ref<string>
  activeDashboard: ComputedRef<Dashboard | undefined>
  activeScreenIdFor: (workspaceId: string) => string
  setActiveWorkspace: (id: string) => void
  focusWidget: (dashboardId: string, widgetId: string) => void
  isGesturing: () => boolean
  recycleAndArchive: ReturnType<typeof useRecycleBin>['recycleAndArchive']
  copyThumbnailTo: ReturnType<typeof useWidgetThumbnails>['copyThumbnailTo']
}

export function createDeployOps(ctx: DeployOpsCtx) {
  const {
    getDashboard,
    snapshot,
    placeOnScreen,
    avoidTinySlot,
    workspaces,
    dashboards,
    activeWorkspace,
    activeWorkspaceId,
    activeDashboard,
    activeScreenIdFor,
    setActiveWorkspace,
    focusWidget,
    isGesturing,
    recycleAndArchive,
    copyThumbnailTo
  } = ctx
  const rerender = useWidgetRerender()

  /** The screen a widget sits on, or null when no screen holds it. */
  function dashboardIdOf(widgetId: string): string | null {
    for (const d of dashboards.value) {
      if (d.widgets.some((w) => w.id === widgetId)) return d.id
    }
    return null
  }

  /**
   * Remove a widget from its screen. By default its record is archived to the
   * Library (closing useful work is non-destructive); `archive: false` deletes
   * the record instead — for a starter module whose resource is gone (a deleted
   * phone), which has nothing to come back to.
   */
  async function removeWidget(dashboardId: string, widgetId: string, opts: { archive?: boolean; assertCurrent?: () => void } = {}): Promise<boolean> {
    const d = getDashboard(dashboardId)
    if (!d || d.locked) return false
    const idx = d.widgets.findIndex((w) => w.id === widgetId)
    if (idx === -1) return false
    const operation = beginWidgetDataOperation()
    try {
      opts.assertCurrent?.()
      const widget = d.widgets[idx]!
      if (import.meta.client) {
        if (opts.archive === false) await deleteUnlessInstalled(widgetId)
        else await recycleAndArchive(widget)
      }
      operation.assert()
      opts.assertCurrent?.()
      if (getDashboard(dashboardId) !== d || d.locked) return false
      const currentIndex = d.widgets.findIndex(w => w.id === widgetId)
      if (currentIndex === -1) return false
      snapshot()
      const [removed] = d.widgets.splice(currentIndex, 1)
      // If it was a group member, drop it from the group and auto-ungroup a group
      // left with a single member (a group of one is just a widget).
      if (removed?.groupId) {
        const group = (d.groups ?? []).find((g) => g.id === removed.groupId)
        if (group) {
          group.memberIds = group.memberIds.filter((id) => id !== widgetId)
          if (group.activeWidgetId === widgetId) group.activeWidgetId = group.memberIds[0]
          if (group.memberIds.length <= 1) releaseGroup(d, group)
          else retileGroup(d, group)
        }
      }
      return true
    } catch (error) {
      notify({ level: 'error', title: 'Widget could not be closed', description: error instanceof Error ? error.message : 'Your widget has been kept. Try again.' })
      return false
    } finally { operation.dispose() }
  }

  /** An installed app points at its record, so even a delete that skips the archive spares it. */
  async function deleteUnlessInstalled(widgetId: string): Promise<void> {
    const operation = beginWidgetDataOperation()
    try {
      const record = await getWidgetRecord(widgetId)
      operation.assert()
      if (!record?.pwa) await deleteWidgetRecord(widgetId)
      operation.assert()
    } finally { operation.dispose() }
  }

  /**
   * The conversation THIS user already has for a widget lineage, if any.
   *
   * The library is per-account and local, so everything in it is the holder's own
   * work — which is what makes this safe: it can only ever return a thread the user
   * typed themselves. Matching is by lineage id, the one identity that survives the
   * publish → install round trip (widget ids and version ids are both re-minted).
   *
   * Returns undefined for a widget with no lineage, and for one whose archive holds
   * no thread — the common case for someone else's widget, which never had one here.
   */
  async function ownChatForLineage(lineage?: WidgetLineage): Promise<WidgetChatMessage[] | undefined> {
    if (!import.meta.client || !lineage?.id) return undefined
    try {
      const entries = await getLibrary()
      // Newest archive wins: it is the furthest the conversation got.
      const match = entries
        .filter((e) => e.lineage?.id === lineage.id && e.chat?.length)
        .sort((a, b) => b.updatedAt - a.updatedAt)[0]
      return match?.chat
    } catch {
      // A library read failing must never block an install — the widget still works,
      // it just arrives without the thread.
      return undefined
    }
  }

  /**
   * Place a fresh copy on the active screen. Writes the cloned record FIRST
   * (WidgetBox reads its code on mount), then drops it at `at` or the next slot.
   */
  async function placeCopy(
    title: string,
    versions: WidgetVersion[],
    activeVersionId: string | null,
    at?: { x: number; y: number },
    fromThumbId?: string,
    /** Restore this conversation onto the new widget. For the owner's own archive
     *  coming back (a resumed draft, or a library entry redeployed), and for the one
     *  case where someone else's thread may travel: a widget whose author explicitly
     *  chose to publish the conversation with it. Never inferred — createWidgetRecord
     *  still drops chat, and a payload without `scope.chat` carries none. */
    resumeChat?: WidgetChatMessage[],
    /** Discovery metadata describing the copied code (carried, unlike the chat). */
    meta?: WidgetMeta,
    /** The source's identity — a copy is the same widget somewhere else, so it keeps
     *  the lineage even though this instance's id is freshly minted. */
    lineage?: WidgetLineage,
    /** Commits that predate this copy (metadata only — see ~/widgets/history). */
    ancestry?: PublicCommit[],
    /** Provenance of the copied code (marketplace install / feed import) — carried on
     *  the live record so a later archive + republish keeps the lineage. */
    origin?: AssetOrigin,
    /** The source's declared API, carried onto the copy as a DRAFT (see
     *  WidgetRecord.api). A copy is the same widget somewhere else, so it arrives
     *  with the spec its author wrote — publishing it is the holder's own act. */
    api?: WidgetApiSpec,
    /** The picture its owner chose. A copy still looks like the widget it came from. */
    icon?: WidgetIconSpec,
    /** Private owner-only archive data; never inferred for public artifacts. */
    runtimeData?: WidgetRuntimeData
  ): Promise<string | undefined> {
    const d = activeDashboard.value
    if (!d || d.locked) return undefined
    const operation = beginWidgetDataOperation()
    const ownerId = persistenceOwner()
    try {
      snapshot()
      const newId = uid()
      if (versions.length) await createWidgetRecord(newId, versions, activeVersionId, meta, lineage, ancestry, origin, api, icon)
      operation.assert()
      if (runtimeData) {
        // Hydrate before placement mounts the runtime. Re-key items to this fresh
        // instance and retain source timestamps; reading never makes data newer.
        await setWidgetState(newId, JSON.parse(JSON.stringify(runtimeData.state)))
        operation.assert()
        for (const item of runtimeData.items) {
          await putWidgetDataItem({ ...JSON.parse(JSON.stringify(item)), widgetId: newId })
          operation.assert()
        }
      }
      // Resuming a draft: the conversation IS the payload, so write it explicitly.
      // View.vue then finds a chat with no code and opens the thread rather than the
      // welcome hero, so the user picks the build up where they left off.
      //
      // Reinstalling a widget you built: the thread is not in the payload — it never
      // travels — but it may still be in YOUR OWN archive, and the lineage id is what
      // finds it. Without this, installing your own published widget on a new device
      // handed you the code with the conversation that produced it apparently gone.
      const chat = resumeChat?.length ? resumeChat : await ownChatForLineage(lineage)
      operation.assert()
      if (chat?.length) {
        // The copy's version ids are freshly minted, so a turn's "Widget updated" link is
        // re-pointed through its commit id — without this every link in a copied thread
        // named a version this widget does not have.
        const copied = versions.length ? (await getWidgetRecord(newId))?.versions ?? [] : []
        operation.assert()
        await setWidgetChat(newId, remapChatVersions(chat, versions, copied))
        operation.assert()
      }
      // Clone the source's rendered preview onto the copy so its panel row shows an
      // image right away (until its own next codegen re-captures one).
      if (fromThumbId) await copyThumbnailTo(fromThumbId, newId)
      operation.assert()
      if (runtimeData && isCloudMode()) commitOutboxJournal(ownerId)
      operation.assert()
      const geom = placeOnScreen(d, (items, b) =>
        at ? dropGeometry(at, b) : nextSlotGeometry(items, b, { avoidTiny: avoidTinySlot() }))
      d.widgets.push({ id: newId, title, ...geom })
      return newId
    } finally { operation.dispose() }
  }

  /** Reopen a closed source with its current data. Manually saved templates and
   * recovery from a deleted private source create independent copies. */
  async function deployFromLibrary(
    entry: LibraryEntry,
    at?: { x: number; y: number },
    /** `duplicate`: an explicit "Duplicate" — a second, independent widget with its
     *  own card. Otherwise the entry IS the widget being put back, so the new
     *  instance takes over the entry instead of growing a second card. */
    opts?: { duplicate?: boolean }
  ): Promise<string | undefined> {
    const operation = beginWidgetDataOperation()
    try {
      const sourceWidgetId = entry.dataSession?.sourceWidgetId ?? entry.sourceWidgetId
      if ((entry.dataSession || entry.resumeSource) && sourceWidgetId) {
        const version = entry.versions.find(item => item.id === entry.activeVersionId) ?? entry.versions.at(-1)
        const original = await resolveOwnedArchiveSource({ sourceWidgetId, dataSession: entry.dataSession }, version ? versionFiles(version) : undefined)
        operation.assert()
        if (original) {
          const result = await placeOwnWidget(original.widgetId)
          operation.assert()
          if (result === 'blocked' || result === 'missing') throw new Error('The original widget could not be placed. Its archive has been kept.')
          if (original.shared) rerender.rerender(original.widgetId)
          return original.widgetId
        }
        notify({ level: 'info', title: 'Restoring an archived copy', description: 'The original widget was deleted. This recovery copy uses the data saved in its archive.' })
      }
      // A library entry is THIS user's own archived widget, so redeploying it brings
      // back the conversation as well as the code — not only for a draft, which is all
      // it used to restore. Closing a widget and putting it back handed you the code
      // with the thread that produced it silently dropped: the owner lost their own
      // history to an ordinary round trip.
      //
      // The trade-off is deliberate: deploying one entry twice yields two widgets that
      // start from the same thread and then diverge. That is the owner's own text in
      // both copies, which is a far smaller harm than destroying it. It stays limited
      // to the LIBRARY path — an installed or community-added widget carries no chat to
      // inherit, because publishing never puts one on the wire.
      const resumeChat = entry.chat?.length ? entry.chat : undefined
      const placedId = await placeCopy(
        entry.title,
        entry.versions,
        entry.activeVersionId,
        at,
        entry.id,
        resumeChat,
        entry.meta,
        entry.lineage,
        entry.ancestry,
        entry.origin,
        entry.api,
        entry.icon,
        entry.runtimeData
      )
      // A pinned entry is a version frozen on purpose: it stays a template. Any other
      // entry follows the instance it was just put back as.
      if (placedId && !opts?.duplicate && !entry.pinned) await bindLibraryEntrySource(entry.id, placedId)
      return placedId
    } catch (error) {
      notify({ level: 'error', title: 'Widget could not be restored', description: error instanceof Error ? error.message : 'Its archive has been kept. Try again.' })
      throw error
    } finally { operation.dispose() }
  }

  /**
   * Deploy a shared community-marketplace widget artifact straight onto the canvas
   * as a fresh copy. No thumbnail source (the code came from another user, not the
   * local library), so its panel row re-captures a preview on first codegen.
   */
  async function deployWidgetArtifact(
    artifact: {
      title: string
      versions: WidgetVersion[]
      activeVersionId: string | null
      meta?: WidgetMeta
      /** The published widget's identity + the commits that predate this copy. Both
       *  are carried onto the record so the added widget shows the whole history it
       *  came with, and stays traceable to the lineage it belongs to. */
      lineage?: WidgetLineage
      ancestry?: PublicCommit[]
      /** The build conversation, when the author published one with it. */
      chat?: WidgetChatMessage[]
      /** The author's declared API, arriving as this copy's DRAFT (see
       *  LibraryEntry.api): visible in its Public API, live for nobody until the new
       *  holder publishes it under their own username. */
      api?: WidgetApiSpec
      /** The widget's icon, so the copy still looks like the widget it came from. */
      icon?: WidgetIconSpec
    },
    at?: { x: number; y: number },
    /** How this copy arrived, stamped onto the carried lineage. */
    install?: LineageInstall,
    origin?: AssetOrigin
  ): Promise<string | undefined> {
    return placeCopy(
      artifact.title,
      artifact.versions,
      artifact.activeVersionId,
      at,
      undefined,
      artifact.chat,
      artifact.meta,
      artifact.lineage && install ? copiedLineage(artifact.lineage, install) : artifact.lineage,
      artifact.ancestry,
      origin,
      artifact.api,
      artifact.icon
    )
  }

  /**
   * MOVE a free widget to another screen — possibly in another workspace. The
   * widget keeps its id, so its record (code/versions/links/state/thumbnail)
   * travels untouched; only the geometry entry changes owner, re-slotted into
   * the target's next free spot. Group members don't move (their group owns
   * their layout), and locked screens refuse on either end.
   *
   * Returns where it landed (so the caller can name the destination in a toast),
   * or null when the move was refused.
   */
  function moveWidgetToScreen(
    widgetId: string,
    targetDashboardId: string
  ): { screenName: string; workspaceName: string } | null {
    let source: Dashboard | null = null
    let target: Dashboard | null = null
    let targetWorkspace: Workspace | null = null
    for (const ws of workspaces.value) {
      for (const d of ws.dashboards) {
        if (d.widgets.some((w) => w.id === widgetId)) source = d
        if (d.id === targetDashboardId) {
          target = d
          targetWorkspace = ws
        }
      }
    }
    if (!source || !target || source.id === target.id) return null
    if (source.locked || target.locked) return null
    const idx = source.widgets.findIndex((w) => w.id === widgetId)
    const w = source.widgets[idx]
    if (!w || w.groupId) return null
    snapshot()
    source.widgets.splice(idx, 1)
    // Drop it from the source's phone stack order too — that array is a list of
    // ids, so a departed widget would otherwise sit in it forever and silently
    // re-claim its old slot if it ever came back.
    if (source.mobileOrder?.includes(widgetId)) {
      source.mobileOrder = source.mobileOrder.filter((id) => id !== widgetId)
    }
    Object.assign(w, placeOnScreen(target, (items, b) => nextSlotGeometry(items, b, { avoidTiny: avoidTinySlot() })))
    target.widgets.push(w)
    return { screenName: target.name, workspaceName: targetWorkspace?.name ?? '' }
  }

  /**
   * MOVE a free widget to another WORKSPACE, landing on whichever of its screens
   * this window last had open (its first, on a window that has never opened it).
   * Thin wrapper over moveWidgetToScreen — the drag-onto-the-rail gesture names a
   * workspace, not a screen, and picking the one the user will actually see when
   * they switch is what makes the widget "still there" on arrival.
   */
  function moveWidgetToWorkspace(
    widgetId: string,
    targetWorkspaceId: string
  ): { screenName: string; workspaceName: string } | null {
    const screenId = activeScreenIdFor(targetWorkspaceId)
    if (!screenId) return null
    return moveWidgetToScreen(widgetId, screenId)
  }

  /**
   * Rescue widget records that no screen references, archiving them into the library.
   *
   * A widget's presence on the canvas lives ONLY in the layout tree, so a lost layout push
   * (tab closed inside its debounce, a failed upsert, a lost concurrent write) — or the
   * server-side build sweep creating a record for a widget whose box never landed — leaves a
   * record nothing renders and no UI can reach. This is the only place that can spot it,
   * because it needs BOTH the full set of placed ids (here) and the record store (the library).
   *
   * Enumerates across EVERY workspace, not just the active one: a widget on another
   * workspace's screen is placed, and treating it as an orphan would archive a live widget.
   */
  async function recoverOrphanWidgets(): Promise<number> {
    // A widget is an "orphan" only relative to the ACCOUNT's layout — and recovery
    // DELETES the record it rescues. On a second device the two halves of a new
    // widget arrive over different channels: the docs (chat, versions) can land
    // seconds before the layout blob that places them. Sweeping in that window
    // classifies a widget another device just built as an orphan, archives it, and
    // tombstones its head + versions + chat + state + thumbnail + links — which
    // replicates back and empties the widget on the device that made it. That is the
    // "I built it on my phone and the desktop ate it" failure.
    //
    // So the layout must be provably current before anything is judged unplaced:
    //  * the doc cache must hold a complete hydration (a partial one hides records
    //    AND placements alike);
    //  * no gesture may be in flight, since an adoption parked behind one leaves
    //    `workspaces` deliberately stale;
    //  * and the authoritative row is re-read here, not assumed. If that read fails
    //    we do nothing: a missed orphan is a stray record, a wrong sweep is lost work.
    if (isCloudMode()) {
      if (!cloudHydrated().value) return 0
      if (isGesturing()) return 0
      const { ensureLayoutFresh } = await import('~/sync/layoutSync')
      if (!(await ensureLayoutFresh())) return 0
      // A LIVE SHARED SCREEN'S geometry lives in screen_collab_layout, and the
      // pointer node in the tree above carries `widgets: []`. Without the two
      // steps below, every widget on every shared screen looks unplaced —
      // opening the Library would archive and tombstone the lot, and replicate
      // that back to everyone in the session. Same rule as the account layout:
      // a read we could not complete means DO NOTHING.
      const { ensureCollabLayoutFresh } = await import('~/sync/collabLayoutSync')
      const live = new Set<string>()
      for (const ws of workspaces.value) {
        for (const d of ws.dashboards) if (d.collabId) live.add(d.collabId)
      }
      for (const sessionId of live) {
        if (!(await ensureCollabLayoutFresh(sessionId))) return 0
      }
    }
    const placed = new Set<string>()
    for (const ws of workspaces.value) {
      for (const d of ws.dashboards) {
        for (const w of d.widgets) placed.add(w.id)
      }
    }
    // Anything a live session is projecting is PLACED — it is just placed on a
    // screen whose geometry this tree deliberately does not carry.
    for (const id of collabProjectedWidgetIds()) placed.add(id)
    // A custom panel's forked widget lives on NO screen by design — the panel
    // registry is its placement. Sweeping it would delete the panel's content.
    for (const p of useCustomPanels().panels.value) placed.add(p.widgetId)
    return useWidgetLibrary().recoverOrphans(placed)
  }

  /**
   * Put one of this account's OWN widget records on the canvas, by id — the record
   * itself, not a copy — and focus it. Used by `/?widget=<id>` when that id is on no
   * screen yet: a widget accepted from a private share (/ws/<id>, 0156) is filed
   * server-side as a `widget` head + version with no box anywhere, and a box whose id
   * matches is exactly what makes it a placed widget rather than an orphan.
   *
   *   'focused' — it was already on a screen; that screen is now showing.
   *   'placed'  — a box for it now sits on the active screen.
   *   'missing' — no record with that id (yet): replication may still be bringing it.
   *   'blocked' — the layout is not provably current, or there is no screen that can
   *               take a box (locked, or a live shared screen, which is not ours to
   *               add private widgets to).
   *
   * The layout must be CURRENT before "on no screen" is believed — the same bar
   * recoverOrphanWidgets sets: a box pushed into a pre-hydration tree is overwritten
   * by the adopted row, and one pushed next to a stale copy of a screen that already
   * holds this id would place it twice.
   */
  async function placeOwnWidget(widgetId: string): Promise<'focused' | 'placed' | 'missing' | 'blocked'> {
    const locate = () => {
      for (const ws of workspaces.value) {
        if (ws.id === COLLAB_WORKSPACE_ID) continue
        const board = ws.dashboards.find((d) => d.widgets.some((w) => w.id === widgetId))
        if (board) return { ws, board }
      }
      return null
    }
    const focusFound = (found: NonNullable<ReturnType<typeof locate>>) => {
      if (found.ws.id !== activeWorkspaceId.value) setActiveWorkspace(found.ws.id)
      focusWidget(found.board.id, widgetId)
      return 'focused' as const
    }

    const early = locate()
    if (early) return focusFound(early)

    if (isCloudMode()) {
      if (!cloudHydrated().value || isGesturing()) return 'blocked'
      const { ensureLayoutFresh } = await import('~/sync/layoutSync')
      if (!(await ensureLayoutFresh())) return 'blocked'
    }
    const rec = await getWidgetRecord(widgetId)
    if (!rec) return 'missing'

    // Everything above awaited: the tree may have moved under us.
    const found = locate()
    if (found) return focusFound(found)

    const d = activeDashboard.value
    if (!d || d.locked || d.collabId || activeWorkspace.value?.id === COLLAB_WORKSPACE_ID) return 'blocked'
    // The server files the share's title on the head (0156 accept_widget_share);
    // WidgetMeta does not declare it, so it is read loosely.
    const headTitle = (rec as { meta?: { title?: unknown } }).meta?.title
    const title = (typeof headTitle === 'string' && headTitle.trim())
      // The original request, as a title — the active version's prompt is the latest
      // chat message, not a name.
      || titleFromPrompt(rec.versions[0]?.prompt ?? '')
      || 'Widget'
    snapshot()
    const geom = placeOnScreen(d, (items, b) => nextSlotGeometry(items, b, { avoidTiny: avoidTinySlot() }))
    d.widgets.push({ id: widgetId, title, ...geom })
    focusWidget(d.id, widgetId)
    return 'placed'
  }

  /** Deploy a copy of an already-open widget (dragged from the panel). */
  async function deployFromWidget(widgetId: string, at?: { x: number; y: number }) {
    const src = dashboards.value.flatMap((d) => d.widgets).find((w) => w.id === widgetId)
    if (!src) return
    const rec = await getWidgetRecord(widgetId)
    await placeCopy(src.title, rec?.versions ?? [], rec?.activeVersionId ?? null, at, widgetId, undefined, undefined, undefined, undefined, undefined, undefined, rec?.icon)
  }

  return {
    dashboardIdOf,
    removeWidget,
    deployFromLibrary,
    deployWidgetArtifact,
    moveWidgetToScreen,
    moveWidgetToWorkspace,
    recoverOrphanWidgets,
    placeOwnWidget,
    deployFromWidget
  }
}

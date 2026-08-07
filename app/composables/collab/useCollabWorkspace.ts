// "Shared" — the workspace holding screens other people invited you to.
//
// The app's model is workspaces (vertical) × screens (horizontal). A shared
// screen IS a screen, so it belongs on the horizontal axis; and screens you do
// not own belong in a workspace you do not own either. One synthetic workspace,
// pinned last in the rail, one tab per accepted session.
//
// It is a REAL entry in `useDashboards`' tree — so the rail, the pane and the
// header responsive logic need no special case — and never persisted:
// `contentBlob` drops it by id, and drops joined screens individually as well.
// Two independent guarantees for the same property, because the cost of getting
// it wrong is a foreign screen stuck in someone's own layout row forever.

import { computed, getCurrentInstance } from 'vue'
import { useI18n } from '#imports'
import { COLLAB_WORKSPACE_ID, type Dashboard, type Workspace } from '~/composables/widgets/useDashboards'
import { getWidgetRecord } from '~/widgets/db'
import { notify } from '~/utils/notify'

export function useCollabWorkspace() {
  // Instance-safe translator, the useWebEmbedAccess pattern: this is reached from
  // the collab client plugin's watcher and from the deep-link engine, neither of
  // which is a component setup — and there vue-i18n's useI18n() throws "Must be
  // called at the top of a `setup` function". The app has no component-local
  // messages, so the global scope is identical either way.
  const t = getCurrentInstance()
    ? useI18n({ useScope: 'global' }).t
    : (useNuxtApp().$i18n as { t: (key: string, named?: Record<string, unknown>) => string }).t
  const { workspaces, setActiveWorkspace } = useDashboards()
  const collab = useScreenCollab()
  const screens = useCollabScreens()

  const shared = computed<Workspace | undefined>(() =>
    workspaces.value.find((w) => w.id === COLLAB_WORKSPACE_ID)
  )

  const joinedScreens = computed<Dashboard[]>(() => shared.value?.dashboards ?? [])

  /** Create the workspace on first need. Pushed LAST so it sits at the bottom of
   *  the rail, after everything the user actually owns. */
  function ensure(): Workspace {
    const existing = shared.value
    if (existing) return existing
    const ws: Workspace = {
      id: COLLAB_WORKSPACE_ID,
      name: t('collab.guest.workspaceName'),
      icon: '',
      dashboards: [],
      activeDashboardId: ''
    }
    workspaces.value.push(ws)
    return ws
  }

  /** Put (or replace) one joined screen in Shared. */
  function place(node: Dashboard): void {
    const ws = ensure()
    const i = ws.dashboards.findIndex((d) => d.collabId === node.collabId)
    const named = { ...node, name: node.name || t('collab.guest.workspaceTitle') }
    if (i >= 0) ws.dashboards[i] = named
    else ws.dashboards.push(named)
    if (!ws.activeDashboardId) ws.activeDashboardId = named.id
  }

  /** Open a session, creating the screen if we are not already in it. */
  async function open(sessionId: string): Promise<boolean> {
    const ws = ensure()
    const existing = ws.dashboards.find((d) => d.collabId === sessionId)
    if (!existing) {
      const ok = await screens.join(sessionId, place)
      if (!ok) return false
    }
    const target = ws.dashboards.find((d) => d.collabId === sessionId)
    if (!target) return false
    ws.activeDashboardId = target.id
    setActiveWorkspace(COLLAB_WORKSPACE_ID)
    return true
  }

  /** Leave a session and take its screen with it. */
  async function close(sessionId: string): Promise<void> {
    const name = joinedScreens.value.find((d) => d.collabId === sessionId)?.name ?? ''
    await screens.leave(sessionId)
    await collab.leaveSession(sessionId)
    const ws = shared.value
    if (ws) {
      ws.dashboards = ws.dashboards.filter((d) => d.collabId !== sessionId)
      if (!ws.dashboards.some((d) => d.id === ws.activeDashboardId)) {
        ws.activeDashboardId = ws.dashboards[0]?.id ?? ''
      }
      // An empty Shared workspace is clutter, not a place. Remove it; it comes
      // back the moment someone invites you again.
      if (!ws.dashboards.length) remove()
    }
    if (name) {
      notify({
        level: 'info',
        kind: 'system',
        source: 'collab',
        title: t('collab.guest.leaveTitle', { name })
      })
    }
  }

  function remove(): void {
    const i = workspaces.value.findIndex((w) => w.id === COLLAB_WORKSPACE_ID)
    if (i >= 0) workspaces.value.splice(i, 1)
  }

  /**
   * Copy a shared screen into the guest's OWN workspace.
   *
   * The generous move, and the growth loop: someone who just spent an hour
   * building something with a friend gets to keep it. It costs nothing — the
   * widgets are theirs to run — and it is the best possible moment to meet
   * someone who might want to host a screen of their own.
   *
   * A copy, not a move: the session keeps running, and the new screen is an
   * ordinary one with freshly-minted widget ids and no session tag.
   */
  async function saveCopy(sessionId: string): Promise<void> {
    const source = joinedScreens.value.find((d) => d.collabId === sessionId)
    if (!source) return
    const { addDashboard, renameDashboard, deployWidgetArtifact, setActiveWorkspace: activate } = useDashboards()

    // Leave the synthetic workspace FIRST: addDashboard appends to whichever
    // workspace is active, and appending an owned screen to "Shared" would put it
    // somewhere that is never persisted.
    const home = workspaces.value.find((w) => w.id !== COLLAB_WORKSPACE_ID)
    if (!home) return
    activate(home.id)

    const screen = addDashboard()
    renameDashboard(screen.id, source.name || t('collab.guest.workspaceTitle'))
    for (const box of source.widgets) {
      // Read while the widget is still ROUTED to the session — this resolves
      // through the projection, which is the only place its code exists for a
      // guest. deployWidgetArtifact then mints fresh ids into their own store, so
      // the copy is an ordinary widget with no tie to the session.
      const rec = await getWidgetRecord(box.id)
      if (!rec) continue
      await deployWidgetArtifact({
        title: box.title,
        versions: rec.versions,
        activeVersionId: rec.activeVersionId,
        ...(rec.meta ? { meta: rec.meta } : {}),
        // Lineage travels; the CONVERSATION does not. A build chat is the
        // collaborators' talk, not an artifact the copier is entitled to keep.
        ...(rec.lineage ? { lineage: rec.lineage } : {})
      })
    }
    notify({
      level: 'success',
      kind: 'system',
      source: 'collab',
      title: t('collab.guest.copySaved', { name: source.name, workspace: home.name })
    })
  }

  /**
   * Restore every accepted session after a reload.
   *
   * SERVER-DRIVEN, necessarily: a joined screen is in none of this account's
   * persisted state, so the only way back is to ask. That absence is the feature
   * — it is what makes a phantom screen structurally impossible — and this is its
   * cost.
   */
  async function restore(): Promise<void> {
    await collab.refresh(true)
    const live = collab.joined.value.filter((s) => s.status !== 'ended')
    if (!live.length) return
    for (const session of live) {
      await screens.join(session.id, (node) =>
        place({ ...node, name: node.name || session.title || session.ownerName || '' })
      )
    }
  }

  return { shared, joinedScreens, ensure, place, open, close, restore, remove, saveCopy }
}

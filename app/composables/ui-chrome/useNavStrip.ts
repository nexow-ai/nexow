import type { ComputedRef, Ref } from 'vue'
import type { ContextMenuItem } from '@nuxt/ui'
import { COLLAB_WORKSPACE_ID, type Dashboard, type Workspace } from '~/composables/widgets/useDashboards'
import { waitForCloseMotion } from '~/composables/widgets/useScreenClose'
import type { CollabSession } from '~/composables/collab/useScreenCollab'
import { stackShape } from '~/collab/tabAvatars'
import { collabRosterSizes } from '~/composables/collab/useCollabSession'

// The two lists the chrome carries — the active workspace's screens and the
// workspaces themselves — behind one shape, so the header strip and the rail can
// each show either one (Themes → Layout → Header tabs). Each bar keeps its own
// layout (the header's width fit, the rail's height fit and auto-hide); what is
// listed, and what its menu and close do, comes from here.

export type NavKind = 'screen' | 'workspace'
export type NavItem = Dashboard | Workspace

export interface NavStrip {
  kind: NavKind
  /** i18n namespace for the strip's own words (rename, icon box, close…). */
  ns: 'screens' | 'workspaces'
  /** The two strings whose keys differ between the namespaces. */
  keys: { add: string; more: string }
  items: ComputedRef<NavItem[]>
  activeId: ComputedRef<string>
  setActive: (id: string) => void
  add: () => NavItem
  update: (id: string, patch: { name?: string; icon?: string }) => void
  move: (fromId: string, toId: string) => void
  /** Locked screens can't be renamed or take a dropped widget. */
  locked: (item: NavItem) => boolean
  /** Inline X — empty, closable screens only. */
  canFastClose: (item: NavItem) => boolean
  requestRemove: (item: NavItem) => void
  isClosing: (id: string) => boolean
  pendingRemove: Ref<NavItem | null>
  confirmRemove: () => Promise<void>
  closeDescription: (item: NavItem) => string
  /** The item's own actions; the bar appends its tab-labels group. */
  menu: (item: NavItem, rename: (item: NavItem) => void) => ContextMenuItem[][]
  isShared: (id: string) => boolean
  collabSession: (id: string) => CollabSession | undefined
  /** Changes whenever a badge that widens a tab appears or goes (globe, roster). */
  badgeShape: ComputedRef<unknown>
  shareTarget: Ref<Dashboard | null>
  collabTarget: Ref<Dashboard | null>
}

export function useNavStrip(kind: NavKind): NavStrip {
  return kind === 'workspace' ? useWorkspaceStrip() : useScreenStrip()
}

function isEmptyScreen(d: Dashboard): boolean {
  return !d.widgets.length && !(d.boardElements?.length)
}

function useScreenStrip(): NavStrip {
  const {
    dashboards,
    activeId,
    activeWorkspaceIndex,
    setActive,
    addDashboard,
    updateDashboard,
    moveDashboard,
    toggleLock
  } = useDashboards()
  const { t } = useI18n({ useScope: 'global' })
  const { kbdsFor } = useShortcutConfig()
  const shareHost = useShareHost()
  const { copyCanvasLink } = useCanvasLink()
  const { closeScreen, isScreenClosing } = useScreenClose()

  // Public-profile links (shared_screens): "Manage" only once a copy exists. New
  // shares always open THE share dialog (ShareAssetModal) — the same one widgets
  // and workspaces use.
  const sharing = useSharedScreens()
  // Live collaboration (screen_collab_sessions) — a different thing from the public
  // snapshot above, and the menu keeps them apart by name.
  const collab = useScreenCollab()
  const collabWorkspace = useCollabWorkspace()
  onMounted(() => {
    void sharing.loadOwn()
    void collab.refresh()
  })

  const shareTarget = ref<Dashboard | null>(null)
  const collabTarget = ref<Dashboard | null>(null)
  const pendingRemove = ref<NavItem | null>(null)

  const collabSession = (id: string) => collab.sessionForScreen(id)

  // A join or a leave changes the avatar stack's width. Deliberately the COARSE
  // signature (screen:count) and not the rosters: presence churns at cursor cadence.
  const collabStackShape = computed(() => {
    const sizes = collabRosterSizes().value
    return stackShape(
      collab.liveOwned.value
        .filter((s) => s.dashboardId)
        .map((s) => ({ screenId: s.dashboardId!, count: sizes[s.id] ?? 0 }))
    )
  })

  function canFastClose(item: NavItem): boolean {
    const d = item as Dashboard
    if (!isEmptyScreen(d)) return false
    if (dashboards.value.length <= 1) return false
    // A screen someone else shared with us is not ours to close.
    if (d.collabId && !d.collabOwned) return false
    return true
  }

  // Non-empty screens are saved to the Library before they close, behind a
  // confirmation. Empty ones skip both.
  function requestRemove(item: NavItem) {
    const d = item as Dashboard
    if (!isEmptyScreen(d)) pendingRemove.value = d
    else void closeScreen(d)
  }

  async function confirmRemove() {
    const d = pendingRemove.value as Dashboard | null
    pendingRemove.value = null
    if (d) await closeScreen(d)
  }

  function menu(item: NavItem, rename: (item: NavItem) => void): ContextMenuItem[][] {
    const d = item as Dashboard
    // A screen someone else shared with us is not ours to rename, publish or
    // close. The two things a guest CAN do with it are leaving, and keeping a copy
    // of what they helped build.
    if (d.collabId && !d.collabOwned) {
      return [[
        {
          label: t('collab.guest.keepCopy'),
          icon: 'i-lucide-copy-plus',
          disabled: !d.widgets.length,
          onSelect: () => { void collabWorkspace.saveCopy(d.collabId!) }
        },
        {
          label: t('collab.guest.leave'),
          icon: 'i-lucide-log-out',
          color: 'error',
          onSelect: () => { void collabWorkspace.close(d.collabId!) }
        }
      ]]
    }

    const session = collabSession(d.id)
    return [
      [
        {
          label: d.locked ? t('screens.unlock') : t('screens.lock'),
          icon: d.locked ? 'i-lucide-lock-open' : 'i-lucide-lock',
          kbds: kbdsFor('toggle-lock'),
          onSelect: () => toggleLock(d.id)
        },
        {
          // Deliberately NOT disabled for a free account: the dialog it opens
          // shows the feature and routes to the plans. Only a locked screen blocks
          // it — going live on a screen nobody may edit is a contradiction.
          label: session
            ? t('collab.manageCount', { count: session.memberCount ?? 0 })
            : t('collab.action'),
          icon: 'i-lucide-users',
          disabled: d.locked && !session,
          onSelect: () => { collabTarget.value = d }
        },
        ...(sharing.shareFor(d.id)
          ? [{
              label: t('screens.share.manage'),
              icon: 'i-lucide-globe',
              onSelect: () => { shareTarget.value = d }
            }]
          : [])
      ],
      [
        {
          label: t('screens.rename'),
          icon: 'i-lucide-pencil',
          disabled: d.locked,
          onSelect: () => rename(d)
        },
        {
          // `/?x=<this tab>&y=<workspace>` — the link the address bar already
          // carries, surfaced where the screen is.
          label: t('common.copyLink'),
          icon: 'i-lucide-link-2',
          onSelect: () => {
            void copyCanvasLink(
              activeWorkspaceIndex.value + 1,
              dashboards.value.findIndex((s) => s.id === d.id) + 1
            )
          }
        },
        {
          label: t('common.publish'),
          icon: 'i-lucide-share-2',
          disabled: !d.widgets.length,
          onSelect: () => { void shareHost.shareLiveScreen(d) }
        },
        {
          label: t('screens.close', { name: d.name }),
          icon: 'i-lucide-x',
          color: 'error',
          // The last remaining screen can't be removed.
          disabled: dashboards.value.length <= 1,
          onSelect: () => requestRemove(d)
        }
      ]
    ]
  }

  return {
    kind: 'screen',
    ns: 'screens',
    keys: { add: 'screens.addScreen', more: 'screens.moreScreens' },
    items: dashboards,
    activeId,
    setActive,
    add: addDashboard,
    update: updateDashboard,
    move: moveDashboard,
    locked: (item) => !!(item as Dashboard).locked,
    canFastClose,
    requestRemove,
    isClosing: isScreenClosing,
    pendingRemove,
    confirmRemove,
    closeDescription: (item) =>
      t('screens.closeDescription', { name: item.name, count: (item as Dashboard).widgets.length }),
    menu,
    isShared: (id) => !!sharing.shareFor(id),
    collabSession,
    badgeShape: computed(() => [sharing.shares.value, collabStackShape.value]),
    shareTarget,
    collabTarget
  }
}

function useWorkspaceStrip(): NavStrip {
  const {
    workspaces,
    activeWorkspaceId,
    setActiveWorkspace,
    addWorkspace,
    removeWorkspace,
    updateWorkspace,
    moveWorkspace
  } = useDashboards()
  const { t } = useI18n({ useScope: 'global' })
  const shareHost = useShareHost()
  const { copyCanvasLink } = useCanvasLink()
  const { saveWorkspace } = useWorkspaceLibrary()

  const pendingRemove = ref<NavItem | null>(null)
  const closingId = ref<string | null>(null)

  // Closing a workspace is easy to trigger by accident, and unlike a screen it can
  // hold several of them: always confirm, and snapshot anything runnable into the
  // workspace library first so it can be opened again from the panel.
  async function confirmRemove() {
    const ws = pendingRemove.value as Workspace | null
    if (!ws) return
    pendingRemove.value = null
    closingId.value = ws.id
    try {
      // Empty workspaces return null and leave no Library entry. Saving and the
      // short exit motion run together, so closing stays fast.
      await Promise.all([saveWorkspace(ws), waitForCloseMotion()])
    } catch (err) {
      console.warn('[nexow] could not save workspace before close', err)
      closingId.value = null
      return
    }
    removeWorkspace(ws.id)
    closingId.value = null
  }

  function menu(item: NavItem, rename: (item: NavItem) => void): ContextMenuItem[][] {
    const ws = item as Workspace
    // "Shared" is not ours: it holds screens other people invited us to. Renaming,
    // publishing or removing it are all meaningless, and removing it would strand
    // live sessions with nowhere to render. Leaving is per-SCREEN.
    if (ws.id === COLLAB_WORKSPACE_ID) {
      return [[{
        label: t('collab.guest.workspaceTitle'),
        icon: 'i-lucide-users',
        disabled: true,
        onSelect: () => {}
      }]]
    }
    return [[
      { label: t('workspaces.rename'), icon: 'i-lucide-pencil', onSelect: () => rename(ws) },
      {
        // `/?y=<this workspace>` — no `?x=`: it opens on whichever screen you last
        // had here.
        label: t('common.copyLink'),
        icon: 'i-lucide-link-2',
        onSelect: () => { void copyCanvasLink(workspaces.value.findIndex((w) => w.id === ws.id) + 1) }
      },
      {
        // Publish every screen in this workspace, from the tab it lives on.
        label: t('common.publish'),
        icon: 'i-lucide-share-2',
        disabled: !ws.dashboards.some((d) => d.widgets.length),
        onSelect: () => { void shareHost.shareLiveWorkspace(ws) }
      },
      {
        label: t('workspaces.close'),
        icon: 'i-lucide-x',
        color: 'error',
        disabled: workspaces.value.length <= 1,
        onSelect: () => { pendingRemove.value = ws }
      }
    ]]
  }

  return {
    kind: 'workspace',
    ns: 'workspaces',
    keys: { add: 'workspaces.add', more: 'workspaces.moreWorkspaces' },
    items: workspaces,
    activeId: activeWorkspaceId,
    setActive: setActiveWorkspace,
    add: addWorkspace,
    update: updateWorkspace,
    move: moveWorkspace,
    locked: () => false,
    canFastClose: () => false,
    requestRemove: (item) => { pendingRemove.value = item },
    isClosing: (id) => closingId.value === id,
    pendingRemove,
    confirmRemove,
    closeDescription: (item) => t('workspaces.closeDescription', { name: item.name }),
    menu,
    isShared: () => false,
    collabSession: () => undefined,
    badgeShape: computed(() => ''),
    shareTarget: ref<Dashboard | null>(null),
    collabTarget: ref<Dashboard | null>(null)
  }
}

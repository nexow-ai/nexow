// The engine behind the URL contract (app/deeplink/params.ts): it holds one
// REGISTRY of every addressable surface and drives the query string off it in both
// directions.
//
//   URL  → state   on boot, and whenever the browser's back/forward buttons move
//   state → URL    on every change, so the address bar is always shareable
//
// Each surface is three functions — is it open, what sub-view is showing, and how
// to put it there. Everything else (which keys exist, how names are matched, how a
// query is merged) lives in the pure module, so this file is only the wiring.
//
// Two rules keep it from fighting the rest of the app:
//
//   * THE URL WINS ONCE. A link is applied exactly once, at boot, before the writer
//     starts. After that, app state is the source of truth and the URL follows it —
//     otherwise closing a panel would be undone by the link that opened it.
//
//   * IT ONLY TOUCHES ITS OWN KEYS. `?signup`, an OAuth `code`, a campaign tag: all
//     survive untouched, because writeDeepLink merges rather than replaces. The one
//     exception is the legacy `?panel=` pair, which is rewritten into a bare key.
//
// Community is a registered surface like the rest, but its sub-state is richer than
// one value (tab + feed view + focused post), so CommunityPanel keeps writing the
// `view` and `post` keys itself and publishes its tab through `communityUrlTab`.

import type { RouteLocationNormalizedLoaded, Router } from 'vue-router'
import {
  MONITOR_BACKENDS_SUB,
  SETTINGS_PERFORMANCE_SUB,
  SURFACE_KEYS,
  readDeepLink,
  resolveNamed,
  resolvePosition,
  sameQuery,
  stripDeepLink,
  writeDeepLink,
  type DeepLinkQuery,
  type DeepLinkState,
  type SurfaceKey
} from '~/deeplink/params'
import { getVenue, isConnectionsTab, tabForVenue } from '~/connections/connectionCatalog'
import { resolveAccountTab } from '~/composables/ui-chrome/useAccount'
import { isCopilotTab } from '~/composables/ui-chrome/useCopilotPanel'
import { isStoreTab } from '~/composables/ui-chrome/useStorePanel'
import { isLibraryTab } from '~/composables/library/useWidgetLibrary'
import { isSettingsTab } from '~/composables/settings/useSettings'
import { COLLAB_WORKSPACE_ID } from '~/composables/widgets/useDashboards'
import { notify } from '~/utils/notify'
import { ASSET_KINDS } from '~/marketplace/assetTypes'
import type { CommunityOpenTarget } from '~/composables/ui-chrome/useCommunity'

/** One addressable surface: how to read its state and how to put it in a state. */
interface Surface {
  /** Whether it is showing right now. */
  isOpen: () => boolean
  /** Open it (with an optional sub-view) or close it. */
  setOpen: (open: boolean, sub: string) => void
  /** The sub-view to encode, or '' for none. Only read while open. */
  readSub: () => string
}

/**
 * How long the boot reader keeps waiting for the workspace list.
 *
 * `/?x=1&y=2` arrives before the layout does: in cloud mode the workspaces come
 * from Supabase, which is several round trips away. The link is held until the
 * place it names EXISTS rather than being dropped on the default one — but not
 * forever, because a link to a workspace that was deleted (or belongs to another
 * account) would otherwise pin the reader open and block the URL writer for the
 * rest of the session.
 */
const HYDRATE_GRACE_MS = 15000

/** How often a `?widget=<id>` that is on no screen yet retries its placement. */
const PLACEMENT_RETRY_MS = 600

/** Widget ids are uuids (crypto.randomUUID / gen_random_uuid). Only an id — never a
 *  title — may put a box on the canvas: a name that matches nothing is a stale link,
 *  not an instruction to create something. */
const WIDGET_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

// App-lifetime, like the binding itself: which `?widget=` ids are being placed,
// and which have been (so a re-applied link focuses rather than re-places).
const placing = new Set<string>()
const placedWidgets = new Set<string>()

/**
 * The canvas half of a link: a coordinate, the legacy names it replaced, and the
 * widget to focus once the screen is showing.
 *
 * Both forms travel together because both can arrive — the coordinate from any
 * link this build wrote, the names from one written before it — and `applyLayout`
 * is the single place that decides between them.
 */
export interface LayoutTarget {
  /** `?y=` — 1-based workspace position. Wins over `workspace`. */
  workspaceIndex?: number
  /** `?x=` — 1-based screen position. Wins over `screen`. */
  screenIndex?: number
  /** Legacy `?w=` — a name, slug or id. */
  workspace?: string
  /** Legacy `?screen=`. */
  screen?: string
  /** `?widget=` — a title or id, on whichever screen the above selected. */
  widget?: string
}

/** The canvas half of a parsed query, in the shape applyLayout takes. */
function layoutTarget(state: DeepLinkState): LayoutTarget {
  return {
    workspaceIndex: state.workspaceIndex,
    screenIndex: state.screenIndex,
    workspace: state.workspace,
    screen: state.screen,
    widget: state.intents.widget
  }
}

export function useDeepLinks() {
  const account = useAccount()
  const community = useCommunity()
  const marketplace = useMarketplacePanel()
  const store = useStorePanel()
  const copilot = useCopilotPanel()
  const library = useWidgetLibrary()
  const connections = useConnectionsPanel()
  const monitor = useMonitorPanel()
  const settings = useSettings()
  const notifications = useNotificationsPopup()
  const messages = useMessagesPopup()
  const dashboards = useDashboards()
  useFullscreen()
  const hashtag = useCommunityHashtag()
  const panelExpand = usePanelExpand()
  const { openAuth } = useAuthModal()
  // Claims populate a beat after the session lands, so a `?signup` link must ask
  // both before deciding someone is signed out.
  const user = useSupabaseUser()
  const session = useSupabaseSession()

  const surfaces: Record<SurfaceKey, Surface> = {
    account: {
      isOpen: () => account.accountOpen.value,
      setOpen: (open, sub) => {
        if (!open) return void (account.accountOpen.value = false)
        // Legacy: Packs used to be its own Account tab; it now lives under Plans.
        if (sub === 'tokenPacks') {
          account.openPlansSection('packs')
          return
        }
        // Legacy: Store was an Account tab; it is the Marketplace's Store view now,
        // so an old link opens that rather than the account sheet. (Reputation was
        // a tab, then a panel, and is a tab again — resolveAccountTab takes it.)
        if (sub === 'mine' || sub === 'store') {
          account.accountOpen.value = false
          store.openStore()
          return
        }
        // Legacy: Messages and Contacts were Account tabs; they are Community tabs now.
        if (sub === 'messages' || sub === 'contacts') {
          account.accountOpen.value = false
          community.openCommunityTab(sub)
          return
        }
        // Legacy: Notices and the Inbox were Account tabs; both are Community →
        // Notifications now (the one place for what reaches you).
        if (sub === 'notices' || sub === 'inbox') {
          account.accountOpen.value = false
          account.openInboxSection(sub)
          return
        }
        const tab = resolveAccountTab(sub)
        if (tab) account.openAccountTab(tab)
        else account.accountOpen.value = true
      },
      readSub: () => account.accountTab.value
    },

    // There is no `reputation` / `store` / `themes` / `kwami` / `monitor` surface any
    // more: those panels live inside Account / Marketplace / Settings / Copilot, and
    // deeplink/params folds their old keys into the host's (LEGACY_NESTED_PANELS).

    // Open + tab only. The feed view and the focused post stay with CommunityPanel,
    // which knows when they are meaningful.
    community: {
      isOpen: () => community.communityOpen.value,
      setOpen: (open, sub) => {
        if (!open) return community.closeCommunity()
        // Legacy: Community → You moved to Account → Profile.
        if (sub === 'you') {
          community.closeCommunity()
          account.openAccountTab('profile')
          return
        }
        if (sub) community.openCommunityTab(sub as CommunityOpenTarget)
        else community.communityOpen.value = true
      },
      readSub: () => community.communityUrlTab.value
    },

    // The widgets panel's Marketplace tab (useMarketplacePanel is the facade over
    // it). Three views. Browse is addressed by its shelf (`?marketplace=theme`);
    // Templates by `?marketplace=templates` (the phone app's `?tab=templates`); the
    // Store view by `?marketplace=store`, or by the shelf it is on when that is not
    // the first one (`?marketplace=purchases`) — Store shelves and asset kinds are
    // disjoint words, so one key carries both without a grammar. `mine` is the
    // legacy name of the Store (Marketplace → Mine, before it went to Account).
    marketplace: {
      isOpen: () => marketplace.marketplaceOpen.value,
      setOpen: (open, sub) => {
        if (!open) return void (marketplace.marketplaceOpen.value = false)
        if (sub === 'mine' || sub === 'store') return store.openStore()
        if (isStoreTab(sub)) return store.openStore(sub)
        if (sub === 'templates') return marketplace.openMarketplaceTemplates()
        const shelf = (ASSET_KINDS as readonly string[]).includes(sub) ? sub : ''
        // A bare `?marketplace` (or a shelf this build doesn't know) opens the panel
        // on whichever view it was; only a named shelf means "browse".
        if (shelf) marketplace.openMarketplace(shelf)
        else marketplace.marketplaceOpen.value = true
      },
      readSub: () => {
        if (marketplace.marketplaceView.value === 'templates') return 'templates'
        if (marketplace.marketplaceView.value !== 'store') return marketplace.marketplaceKind.value
        return store.storeTab.value === 'listings' ? 'store' : store.storeTab.value
      }
    },

    // There is no `bots` / `agents` surface any more: the panels became widgets.
    // `?bots=<id>` / `?agents=<id>` / `?bots=mission` are read by deeplink/params as
    // the `widget` intent and `?settings=backends` (see LEGACY_AUTOMATION_KEYS).

    copilot: {
      isOpen: () => copilot.copilotOpen.value,
      setOpen: (open, sub) => {
        if (!open) return void (copilot.copilotOpen.value = false)
        if (isCopilotTab(sub)) copilot.copilotTab.value = sub
        copilot.copilotOpen.value = true
      },
      readSub: () => copilot.copilotTab.value
    },

    // On its Marketplace tab the widgets panel is addressed by `?marketplace=…`,
    // which carries the shelf too; writing `?library=marketplace` beside it would
    // say the same thing twice.
    library: {
      isOpen: () => library.libraryOpen.value && library.libraryTab.value !== 'marketplace',
      setOpen: (open, sub) => {
        if (!open) return void (library.libraryOpen.value = false)
        if (isLibraryTab(sub)) library.openLibraryTab(sub)
        else library.libraryOpen.value = true
      },
      readSub: () => library.libraryTab.value
    },

    // `?connectors=binance` is the shape the goal is named after: a VENUE id opens
    // that venue's detail (and switches to the shelf holding it, or the panel would
    // close the detail it just opened); a tab name opens the shelf.
    connectors: {
      isOpen: () => connections.connectionsOpen.value,
      setOpen: (open, sub) => {
        if (!open) return void (connections.connectionsOpen.value = false)
        const venue = sub ? getVenue(sub) : undefined
        if (venue) {
          connections.connectionsTab.value = tabForVenue(venue)
          connections.selectedVenueId.value = venue.id
        } else if (sub && isConnectionsTab(sub)) {
          connections.selectedVenueId.value = null
          connections.connectionsTab.value = sub
        }
        connections.connectionsOpen.value = true
      },
      readSub: () => connections.selectedVenueId.value || connections.connectionsTab.value
    },

    // A tab name opens that tab. The Performance tab (the old Monitor panel) has two
    // sub-tabs of its own, addressed by the word that names them since Settings tabs
    // and they are disjoint: `?settings=performance` is the Overview (the live
    // scroller), `?settings=backends` the fleet view over the account's widget
    // backends — also where `?monitor=backends` and the retired `?bots=mission`
    // land. Backends is signed-in only: a signed-out viewer is shown (and written
    // back as) the Overview, while the choice itself is kept for when the session
    // lands a beat later. A value this build doesn't know still opens the panel, on
    // whichever tab it was.
    settings: {
      isOpen: () => settings.settingsOpen.value,
      setOpen: (open, sub) => {
        if (!open) return void (settings.settingsOpen.value = false)
        if (sub === MONITOR_BACKENDS_SUB) return monitor.openMonitor('backends')
        if (sub === SETTINGS_PERFORMANCE_SUB) return monitor.openMonitor('overview')
        settings.openSettings(isSettingsTab(sub) ? sub : undefined)
      },
      readSub: () => {
        const tab = settings.settingsTab.value
        if (tab !== SETTINGS_PERFORMANCE_SUB) return tab
        return monitor.monitorTab.value === 'backends' && (user.value || session.value)
          ? MONITOR_BACKENDS_SUB
          : SETTINGS_PERFORMANCE_SUB
      }
    },

    // The dock's two bubbles. They are mutually exclusive popovers, so opening one
    // from a link is the same call the dock button makes.
    notifications: {
      isOpen: () => notifications.notificationsOpen.value,
      setOpen: (open) => {
        if (open) notifications.openNotifications()
        else notifications.notificationsOpen.value = false
      },
      readSub: () => ''
    },

    messages: {
      isOpen: () => messages.messagesOpen.value,
      setOpen: (open) => {
        if (open) messages.openMessages()
        else messages.messagesOpen.value = false
      },
      readSub: () => ''
    }
  }

  // ---- URL → state -------------------------------------------------------------

  /**
   * Apply one query. Returns true when the WORKSPACE part still needs the layout to
   * arrive — the caller keeps retrying until it lands or the grace period lapses.
   */
  function applyQuery(query: DeepLinkQuery): boolean {
    const wanted = readDeepLink(query)

    for (const key of SURFACE_KEYS) {
      const sub = wanted.surfaces[key]
      if (sub === undefined) continue
      surfaces[key].setOpen(true, sub)
    }

    // `?full`: maximize that panel — opening it first when the link names no tab for
    // it (`/?full=settings`), since a sheet only exists over an open panel.
    if (wanted.full) {
      const host = wanted.full === 'library' && wanted.surfaces.marketplace !== undefined ? 'marketplace' : wanted.full
      if (wanted.surfaces[host] === undefined) surfaces[wanted.full].setOpen(true, '')
      panelExpand.expandPanel(wanted.full)
    }

    if (wanted.market) marketplace.openMarketItem(wanted.market)
    // A live shared screen. Resolved ASYNCHRONOUSLY on purpose: the session list
    // and the projection arrive several round trips after boot, so this cannot be
    // part of the synchronous "is the target here yet" answer below. It reports
    // its own failure as a card on the canvas rather than a silent no-op.
    if (wanted.collab) void openCollabSession(wanted.collab)
    if (wanted.search !== undefined) marketplace.marketplaceQuery.value = wanted.search

    applyIntents(wanted.intents)

    return applyLayout(layoutTarget(wanted))
  }

  /**
   * The one-shot half of a link: things to DO on arrival. They are not mirrored
   * back into the URL — `writeDeepLink` strips them — so each fires once.
   *
   * The widget intent is handled with the layout instead, because focusing a box
   * only means anything once its screen is showing.
   */
  function applyIntents(intents: Partial<Record<'widget' | 'tag' | 'signup' | 'signin', string>>) {
    if (intents.tag) hashtag.openTag(intents.tag)

    if (intents.signup !== undefined || intents.signin !== undefined) {
      // Claims populate a beat after the session, so never aim a sign-in prompt at
      // someone who is already signed in during that beat.
      queueMicrotask(() => {
        if (!user.value && !session.value) openAuth('email')
      })
    }
  }

  /**
   * Point the canvas at `?x=…&y=…`, optionally focusing one widget. Returns true
   * when the target is not (yet) in the list — the workspaces may still be loading.
   *
   * y before x, always: a screen position is relative to the workspace holding it,
   * so resolving x against the workspace we are about to leave would land on the
   * third screen of the wrong rail entry.
   */
  function applyLayout(target: LayoutTarget = {}): boolean {
    const { workspaceIndex, screenIndex, workspace, screen, widget } = target
    if (!workspaceIndex && !screenIndex && !workspace && !screen && !widget) return false

    let ws = dashboards.activeWorkspace.value
    if (workspaceIndex || workspace) {
      const list = dashboards.workspaces.value
      const found = workspaceIndex
        ? resolvePosition(list, workspaceIndex)
        : resolveNamed(list, workspace!)
      if (!found) return true
      if (found.id !== dashboards.activeWorkspaceId.value) dashboards.setActiveWorkspace(found.id)
      ws = found
    }

    let board = ws?.dashboards?.find((d) => d.id === dashboards.activeId.value) ?? null
    if (screenIndex || screen) {
      const list = ws?.dashboards ?? []
      const found = screenIndex
        ? resolvePosition(list, screenIndex)
        : resolveNamed(list, screen!)
      if (!found) return true
      // setActive writes THIS window's active screen for the active workspace, so it
      // has to run after the workspace swap above.
      dashboards.setActive(found.id)
      board = found
    }

    if (widget) {
      // Widgets are matched by TITLE (via the shared name resolver) as well as id:
      // there is no stable position to count them by — the canvas is a free grid,
      // not a strip — so this one key stays a name.
      const boxes = (board?.widgets ?? []).map((w) => ({ id: w.id, name: w.title }))
      const found = resolveNamed(boxes, widget)
      if (found) {
        if (board) dashboards.focusWidget(board.id, found.id)
        return false
      }
      // An ID that is on no screen of this one: one of the account's own widgets,
      // placed or not. A widget accepted from a private share (/ws/<id>) lands
      // here — filed server-side with no box anywhere — and the link that page
      // hands off is exactly `/?widget=<its id>`.
      if (WIDGET_ID_RE.test(widget)) {
        if (placedWidgets.has(widget)) return false
        requestPlacement(widget)
      }
      return true
    }

    return false
  }

  /**
   * Put `?widget=<id>` on the canvas once it can be (see placeOwnWidget): the
   * record may still be replicating and the layout may not be current yet, so this
   * retries until it lands or the link's grace window closes. Once placed (or found
   * on another screen and focused) the id is remembered, so the pending loop in
   * bindDeepLinks settles on its next pass instead of waiting it out.
   */
  function requestPlacement(widgetId: string) {
    if (placing.has(widgetId) || !import.meta.client) return
    placing.add(widgetId)
    const deadline = Date.now() + HYDRATE_GRACE_MS
    const attempt = async () => {
      let outcome: Awaited<ReturnType<typeof dashboards.placeOwnWidget>> = 'blocked'
      try {
        outcome = await dashboards.placeOwnWidget(widgetId)
      } catch {
        // A failed read is a retry, not a verdict.
      }
      if (outcome === 'placed' || outcome === 'focused') {
        placedWidgets.add(widgetId)
        placing.delete(widgetId)
        return
      }
      if (Date.now() >= deadline) {
        placing.delete(widgetId)
        return
      }
      setTimeout(() => { void attempt() }, PLACEMENT_RETRY_MS)
    }
    void attempt()
  }

  // ---- state → URL -------------------------------------------------------------

  /** The query this app state should be showing. */
  function nextQuery(current: DeepLinkQuery): DeepLinkQuery {
    const open: Partial<Record<SurfaceKey, string | null>> = {}
    for (const key of SURFACE_KEYS) {
      const surface = surfaces[key]
      open[key] = surface.isOpen() ? surface.readSub() : null
    }

    const workspace = dashboards.activeWorkspace.value
    const screen = dashboards.activeDashboard.value

    return writeDeepLink(current, {
      surfaces: open,
      // The canvas is always showing SOMETHING, so these keys are always present on
      // the dashboard — which is what makes the address bar copyable at any moment
      // rather than only after you switch screens.
      workspaceIndex: workspace ? dashboards.activeWorkspaceIndex.value + 1 : null,
      screenIndex: screen ? dashboards.activeIndex.value + 1 : null,
      market: marketplace.marketItemId.value,
      // Written only while a shared screen is the active one, so switching back to
      // your own workspace drops the key and restores the coordinate.
      collab: activeCollabSession(),
      // Only while the catalogue is actually open: a stale `?q=` on a closed panel
      // would be a search nobody is running.
      search: marketplace.marketplaceOpen.value ? marketplace.marketplaceQuery.value : null,
      // The maximized panel, while it is open (closing a panel restores it).
      full: panelExpand.expandedOpenPanelId.value
    })
  }

  return { surfaces, applyQuery, applyLayout, nextQuery }
}

/**
 * Open one live session by id.
 *
 * Not part of `applyLayout`'s pending-loop: joining is a network round trip, and
 * an unresolvable id is an ANSWER ("that session has ended", "you're not
 * invited") rather than a link still waiting for state to hydrate.
 */
async function openCollabSession(sessionId: string): Promise<void> {
  const shared = useCollabWorkspace()
  const opened = await shared.open(sessionId)
  if (opened) return
  const { t } = useNuxtApp().$i18n as { t: (k: string) => string }
  notify({
    level: 'warn',
    kind: 'system',
    source: 'collab',
    title: t('collab.invite.noAccess')
  })
}

/** The session id of the currently-active screen, if it is a shared one. */
function activeCollabSession(): string | null {
  const { activeWorkspace, activeDashboard } = useDashboards()
  if (activeWorkspace.value?.id !== COLLAB_WORKSPACE_ID) return null
  return activeDashboard.value?.collabId ?? null
}

/**
 * Bind the two directions for the lifetime of the app. Called once, from the
 * client plugin.
 *
 * Ordering is the whole design: the incoming link is applied first (and kept
 * applying while the layout hydrates), and only when that is settled does the
 * writer start mirroring state back — so a link is never overwritten by the state
 * it was about to set.
 */
export function bindDeepLinks(route: RouteLocationNormalizedLoaded, router: Router) {
  const links = useDeepLinks()
  // Settings → General: with URL sync off the writer scrubs this module's keys
  // instead of mirroring state into them. Links are still applied on arrival —
  // the setting governs what the address bar shows, not what a link does.
  const { urlSync } = useUrlBehavior()

  let applying = true
  const startedAt = Date.now()

  // The query this binding last pushed. The history watcher below compares against
  // it so our own replace() — which of course changes the URL — is not mistaken for
  // the user pressing Back.
  let lastWritten: DeepLinkQuery | null = null

  // With URL sync off nothing else re-runs the writer once a link has been
  // applied — app state may not change at all — so the scrub happens explicitly
  // whenever the URL stops being authoritative (after boot, after a popstate).
  const scrubIfDisabled = () => {
    if (urlSync.value) return
    if (route.path !== '/') return
    const next = stripDeepLink(route.query)
    if (sameQuery(route.query, next)) return
    lastWritten = next
    router.replace({ query: next as Record<string, string> }).catch(() => {})
  }

  // The link, applied now and re-applied while the workspace it names has not
  // arrived. `stop` is called from inside the watcher, so it is declared first.
  let stopHydrateWatch: (() => void) | null = null
  const settle = () => {
    applying = false
    stopHydrateWatch?.()
    stopHydrateWatch = null
    scrubIfDisabled()
  }

  const pending = links.applyQuery(route.query)
  if (!pending) {
    settle()
  } else {
    const { workspaces } = useDashboards()
    const wanted = layoutTarget(readDeepLink(route.query))
    stopHydrateWatch = watch(
      workspaces,
      () => {
        const stillPending = links.applyLayout(wanted)
        if (!stillPending || Date.now() - startedAt > HYDRATE_GRACE_MS) settle()
      },
      { deep: true }
    )
    // A layout that never arrives (deleted workspace, signed-out visitor) must not
    // hold the writer hostage.
    if (import.meta.client) setTimeout(settle, HYDRATE_GRACE_MS)
  }

  // state → URL. Deliberately not `immediate`: the first run would fire while the
  // link is still being applied. Reading `urlSync` inside the getter makes the
  // toggle live: turning it off strips the keys at once, turning it on writes the
  // current state back.
  watch(
    () => (urlSync.value ? links.nextQuery(route.query) : stripDeepLink(route.query)),
    (next) => {
      if (applying) return
      // Off the dashboard the app chrome isn't mounted, so its state says nothing
      // about what the page is showing.
      if (route.path !== '/') return
      if (sameQuery(route.query, next)) return
      lastWritten = next
      // Cosmetic mirror: a redundant or aborted replace (a navigation already in
      // flight, a torn-down test environment) must never surface as a rejection.
      router.replace({ query: next as Record<string, string> }).catch(() => {})
    },
    { deep: true, flush: 'post' }
  )

  // Back / forward. The browser moving through history is the one case where the
  // URL becomes authoritative again after boot.
  watch(
    () => route.fullPath,
    () => {
      if (route.path !== '/') return
      if (lastWritten && sameQuery(route.query, lastWritten)) return
      applying = true
      links.applyQuery(route.query)
      // Release on the next tick so the writer above (flush: 'post') doesn't
      // immediately undo what the popstate just applied.
      void nextTick(() => {
        applying = false
        scrubIfDisabled()
      })
    }
  )
}

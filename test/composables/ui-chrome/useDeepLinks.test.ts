// The engine behind the URL contract: the registry that turns a query string into
// app state and app state back into a query string.
//
// What this file protects (the rules the file header calls out as load-bearing):
//
//   * every registered surface opens from its bare key, with its sub-view routed to
//     the right tab — and an unrecognised sub-view still opens the surface instead of
//     throwing the link away;
//   * `?connectors=<venue>` switches to the shelf holding the venue as well as
//     selecting it (the panel closes a detail its active tab does not include);
//   * the panels that folded into a host (Kwami → Copilot, Reputation → Account,
//     Store → Marketplace, Themes and Monitor → Settings) open their host on the right tab from
//     the old keys and the new spellings alike — and an old `?themes=<id>` still
//     never repaints someone's whole UI;
//   * one-shot intents fire once and are stripped from the URL, and a sign-in prompt
//     is never aimed at someone who is already signed in;
//   * the canvas is addressed as a COORDINATE (`?x=1&y=2`), resolved y before x, with
//     the `?w=`/`?screen=` names it replaced still honoured and losing to it;
//   * the layout half stays PENDING while the workspace it names has not hydrated yet,
//     which is what keeps a cloud-mode link off the default workspace;
//   * writing the URL only ever touches this module's own keys — an OAuth `code`, a
//     campaign tag and the legacy `?panel=` pair all behave;
//   * bindDeepLinks' ordering: the URL wins ONCE at boot, then state drives the URL,
//     and only a back/forward move makes the URL authoritative again.

import { describe, it, expect, beforeAll, beforeEach, vi } from 'vitest'
import { defineComponent, effectScope, nextTick, reactive } from 'vue'
import { mockNuxtImport, mountSuspended } from '@nuxt/test-utils/runtime'
import type { RouteLocationNormalizedLoaded, Router } from 'vue-router'

// Claims populate a beat after the session lands, so the signup gate has to ask
// both. Hoisted so the mock factories below can reach the same objects.
const auth = vi.hoisted(() => ({
  user: { value: null as { sub: string } | null },
  session: { value: null as { access_token: string } | null }
}))
mockNuxtImport('useSupabaseUser', () => () => auth.user)
mockNuxtImport('useSupabaseSession', () => () => auth.session)
// useAppearance (the old-?themes test reads it) reads the color-mode module.
const colorModeState = reactive({ value: 'light', preference: 'system' })
mockNuxtImport('useColorMode', () => () => colorModeState)

import { bindDeepLinks, useDeepLinks } from '~/composables/ui-chrome/useDeepLinks'
import { SURFACE_KEYS, readDeepLink, type DeepLinkQuery } from '~/deeplink/params'
import { getVenue, tabForVenue } from '~/connections/connectionCatalog'
import { useAccount } from '~/composables/ui-chrome/useAccount'
import { useCommunity } from '~/composables/ui-chrome/useCommunity'
import { useCommunityHashtag } from '~/composables/community/useCommunityHashtag'
import { useConnectionsPanel } from '~/composables/connections/useConnectionsPanel'
import { useCopilotPanel } from '~/composables/ui-chrome/useCopilotPanel'
import { useMarketplacePanel } from '~/composables/ui-chrome/useMarketplacePanel'
import { useReputationPanel } from '~/composables/ui-chrome/useReputationPanel'
import { useStorePanel } from '~/composables/ui-chrome/useStorePanel'
import { useMessagesPopup } from '~/composables/ui-chrome/useMessagesPopup'
import { useNotificationsPopup } from '~/composables/ui-chrome/useNotificationsPopup'
import { useSettings } from '~/composables/settings/useSettings'
import { useUrlBehavior } from '~/composables/settings/useUrlBehavior'
import { useThemesPanel } from '~/composables/ui-chrome/useThemesPanel'
import { useMonitorPanel } from '~/composables/ui-chrome/useMonitorPanel'
import { useWidgetLibrary } from '~/composables/library/useWidgetLibrary'
import { usePanelExpand } from '~/composables/ui-chrome/usePanelExpand'
import { useKwamiPanel } from '~/composables/ui-chrome/useKwamiPanel'
import { useAppearance } from '~/composables/settings/useAppearance'
import { useAuthModal } from '~/composables/account/useAuthModal'
import { useDashboards } from '~/composables/widgets/useDashboards'
import { createWidgetRecord } from '~/widgets/db'

let links: ReturnType<typeof useDeepLinks>

// Render-nothing harness: useDeepLinks pulls in a dozen composables that want a
// Nuxt app context, and none of them need a DOM.
const Harness = defineComponent({
  setup() {
    links = useDeepLinks()
    return () => null
  }
})

const account = () => useAccount()
const reputation = () => useReputationPanel()
const community = () => useCommunity()
const marketplace = () => useMarketplacePanel()
const store = () => useStorePanel()
const copilot = () => useCopilotPanel()
const library = () => useWidgetLibrary()
const connections = () => useConnectionsPanel()
const themes = () => useThemesPanel()
const kwami = () => useKwamiPanel()
const settings = () => useSettings()
const notifications = () => useNotificationsPopup()
const messages = () => useMessagesPopup()
const appearance = () => useAppearance()
const hashtag = () => useCommunityHashtag()
const authModal = () => useAuthModal()
const boards = () => useDashboards()
const urlBehavior = () => useUrlBehavior()

/** Every surface closed and every one-shot cleared — useState is file-global. */
function closeAll() {
  for (const key of SURFACE_KEYS) links.surfaces[key].setOpen(false, '')
  marketplace().marketItemId.value = null
  marketplace().marketplaceQuery.value = ''
  marketplace().marketplaceTab.value = null
  marketplace().marketplaceView.value = 'browse'
  appearance().editingThemeId.value = null
  hashtag().activeTag.value = null
  authModal().open.value = false
  auth.user.value = null
  auth.session.value = null
  urlBehavior().urlSync.value = true
}

/** Let the queued microtask (the signup gate) and any watcher run. */
async function settle() {
  await nextTick()
  await nextTick()
}

beforeAll(async () => {
  await mountSuspended(Harness)
})

beforeEach(() => {
  closeAll()
  // The Marketplace is a tab of the widgets panel, so a test that opened it leaves the
  // panel's tab behind; each test starts on the default one.
  library().libraryTab.value = 'on-canvas'
})

describe('URL → state: surfaces', () => {
  it('opens a bare key with no sub-view (the router hands those over as null)', () => {
    links.applyQuery({ marketplace: null })
    expect(marketplace().marketplaceOpen.value).toBe(true)
  })

  it('routes a sub-view to the panel tab, and still opens on one it does not recognise', () => {
    links.applyQuery({ account: 'plans' })
    expect(account().accountOpen.value).toBe(true)
    expect(account().accountTab.value).toBe('plans')

    closeAll()
    links.applyQuery({ account: 'not-a-tab' })
    expect(account().accountOpen.value).toBe(true)
    // A key this build doesn't understand is ignored, not obeyed.
    expect(account().accountTab.value).toBe('plans')
  })

  it('routes legacy Community → You deep links to Account → Profile', () => {
    links.applyQuery({ panel: 'community', tab: 'you' })
    expect(account().accountOpen.value).toBe(true)
    expect(account().accountTab.value).toBe('profile')
    expect(community().communityOpen.value).toBe(false)

    closeAll()
    links.applyQuery({ community: 'you' })
    expect(account().accountOpen.value).toBe(true)
    expect(account().accountTab.value).toBe('profile')
  })

  it('routes legacy Account → Packs deep links to Plans → Packs', () => {
    links.applyQuery({ account: 'tokenPacks' })
    expect(account().accountOpen.value).toBe(true)
    expect(account().accountTab.value).toBe('plans')
    expect(account().plansSectionRequest.value?.section).toBe('packs')
  })

  it('opens community with no tab at all', () => {
    links.applyQuery({ community: null })
    expect(community().communityOpen.value).toBe(true)
  })

  it('opens the copilot, library and settings on their tabs', () => {
    links.applyQuery({ copilot: 'history', library: 'screens', settings: 'security' })
    expect(copilot().copilotOpen.value).toBe(true)
    expect(copilot().copilotTab.value).toBe('history')
    expect(library().libraryOpen.value).toBe(true)
    expect(library().libraryTab.value).toBe('screens')
    expect(settings().settingsOpen.value).toBe(true)
    expect(settings().settingsTab.value).toBe('security')
  })

  it('opens a panel on a tab this build does not know, without obeying it', () => {
    links.applyQuery({ library: 'screens' })
    closeAll()
    links.applyQuery({ library: 'from-a-newer-build', copilot: 'also-unknown', settings: 'nope' })
    expect(library().libraryOpen.value).toBe(true)
    expect(library().libraryTab.value).toBe('screens')
    expect(copilot().copilotOpen.value).toBe(true)
    expect(settings().settingsOpen.value).toBe(true)
  })

  it('opens a marketplace shelf by asset kind', () => {
    links.applyQuery({ marketplace: 'theme' })
    expect(marketplace().marketplaceTab.value).toBe('theme')

    // Not a shelf → open the catalogue where it already was.
    links.applyQuery({ marketplace: 'nonsense' })
    expect(marketplace().marketplaceTab.value).toBe('theme')
  })

  it('opens the Marketplace on its Templates tab', () => {
    links.applyQuery({ marketplace: 'templates' })
    expect(marketplace().marketplaceOpen.value).toBe(true)
    expect(marketplace().marketplaceView.value).toBe('templates')

    // A named shelf still means the catalogue.
    links.applyQuery({ marketplace: 'widget' })
    expect(marketplace().marketplaceView.value).toBe('browse')
  })

  it('routes every spelling of Mine / Store to the Marketplace Store view', () => {
    links.applyQuery({ marketplace: 'store' })
    expect(store().storeOpen.value).toBe(true)
    expect(marketplace().marketplaceView.value).toBe('store')

    closeAll()
    links.applyQuery({ marketplace: 'mine' })
    expect(store().storeOpen.value).toBe(true)

    // Store used to be an Account tab — the old link opens the Marketplace's
    // Store view instead of the account sheet.
    closeAll()
    links.applyQuery({ account: 'store' })
    expect(store().storeOpen.value).toBe(true)
    expect(account().accountOpen.value).toBe(false)

    // The old top-level `?store` key folds into the Marketplace too.
    closeAll()
    links.applyQuery({ store: null })
    expect(store().storeOpen.value).toBe(true)
  })

  it('opens the Store on a named shelf, old key or new, and on one it does not know', () => {
    links.applyQuery({ marketplace: 'royalties' })
    expect(store().storeOpen.value).toBe(true)
    expect(store().storeTab.value).toBe('royalties')

    closeAll()
    links.applyQuery({ store: 'purchases' })
    expect(store().storeOpen.value).toBe(true)
    expect(store().storeTab.value).toBe('purchases')

    closeAll()
    links.applyQuery({ store: 'not-a-shelf' })
    expect(store().storeOpen.value).toBe(true)
    // A shelf this build doesn't understand is ignored, not obeyed.
    expect(store().storeTab.value).toBe('purchases')
  })

  it('a bare ?marketplace keeps the view it was on; a named shelf means browse', () => {
    store().openStore()
    closeAll()
    marketplace().marketplaceView.value = 'store'
    links.applyQuery({ marketplace: null })
    expect(store().storeOpen.value).toBe(true)

    links.applyQuery({ marketplace: 'widget' })
    expect(marketplace().marketplaceView.value).toBe('browse')
  })

  it('opens Account on Reputation — the old ?reputation key and ?account=reputation alike', () => {
    links.applyQuery({ account: 'reputation' })
    expect(account().accountOpen.value).toBe(true)
    expect(reputation().reputationOpen.value).toBe(true)

    closeAll()
    links.applyQuery({ reputation: 'history' })
    expect(account().accountTab.value).toBe('reputation')
    expect(reputation().reputationOpen.value).toBe(true)
  })

  it('opens the Copilot on Kwami — the old ?kwami key and ?copilot=kwami alike', () => {
    links.applyQuery({ copilot: 'kwami' })
    expect(kwami().kwamiOpen.value).toBe(true)

    closeAll()
    links.applyQuery({ kwami: null })
    expect(copilot().copilotTab.value).toBe('kwami')
    expect(kwami().kwamiOpen.value).toBe(true)
  })

  it('opens a listing page without opening the catalogue behind it', () => {
    links.applyQuery({ market: 'asset-42' })
    expect(marketplace().marketItemId.value).toBe('asset-42')
    // `?market=…` is about that one thing.
    expect(marketplace().marketplaceOpen.value).toBe(false)
  })

  it('carries a catalogue search', () => {
    links.applyQuery({ marketplace: 'widget', q: 'binance' })
    expect(marketplace().marketplaceQuery.value).toBe('binance')
  })
})

// A maximized panel has an address (`?full=<panel>`): it survives a reload and can be
// sent to someone, like any other place.
describe('URL ↔ state: the maximized panel', () => {
  const expand = () => usePanelExpand()

  beforeEach(() => {
    expand().collapsePanel()
  })

  it('maximizes the panel a link opens', () => {
    links.applyQuery({ community: 'chat', full: null })
    expect(community().communityOpen.value).toBe(true)
    expect(expand().expandedPanelId.value).toBe('community')
  })

  it('opens the panel it names when the link opens no tab of it', () => {
    links.applyQuery({ full: 'settings' })
    expect(settings().settingsOpen.value).toBe(true)
    expect(expand().expandedPanelId.value).toBe('settings')
  })

  it('writes the maximized panel while it is open, and drops it once restored or closed', () => {
    links.applyQuery({ community: 'chat', full: 'community' })
    expect(links.nextQuery({}).full).toBe('community')

    expand().collapsePanel()
    expect(links.nextQuery({ full: 'community' }).full).toBeUndefined()

    expand().expandPanel('community')
    community().closeCommunity()
    expect(links.nextQuery({ full: 'community' }).full).toBeUndefined()
  })
})

describe('URL → state: ?connectors=<venue>', () => {
  it('selects the venue AND switches to the shelf holding it', () => {
    const venue = getVenue('binance')
    expect(venue).toBeDefined()
    connections().connectionsTab.value = 'socials'
    connections().selectedVenueId.value = null

    links.applyQuery({ connectors: 'binance' })

    expect(connections().connectionsOpen.value).toBe(true)
    expect(connections().selectedVenueId.value).toBe('binance')
    // Without the tab switch the panel would close the detail it just opened.
    expect(connections().connectionsTab.value).toBe(tabForVenue(venue!))
  })

  it('a tab name opens the shelf and drops any venue detail', () => {
    links.applyQuery({ connectors: 'binance' })
    links.applyQuery({ connectors: 'wallets' })
    expect(connections().connectionsTab.value).toBe('wallets')
    expect(connections().selectedVenueId.value).toBeNull()
  })

  it('a value that is neither just opens the panel where it was', () => {
    connections().connectionsTab.value = 'services'
    connections().selectedVenueId.value = null
    links.applyQuery({ connectors: 'not-a-venue' })
    expect(connections().connectionsOpen.value).toBe(true)
    expect(connections().connectionsTab.value).toBe('services')
    expect(connections().selectedVenueId.value).toBeNull()
  })
})

describe('URL → state: the automation panels that became widgets', () => {
  // `?bots=<id>` / `?agents=<id>` used to open the builder on one row. A converted
  // automation keeps its id as its widget id, so those links now mean `?widget=<id>`.
  it('?bots=<id> and ?agents=<id> resolve as the widget intent', () => {
    expect(readDeepLink({ bots: 'bot-7' }).intents.widget).toBe('bot-7')
    expect(readDeepLink({ agents: 'agent-3' }).intents.widget).toBe('agent-3')
    expect(readDeepLink({ panel: 'bots', tab: 'bot-7' }).intents.widget).toBe('bot-7')
  })

  it('an explicit ?widget= wins over the legacy key', () => {
    expect(readDeepLink({ bots: 'bot-7', widget: 'Chart' }).intents.widget).toBe('Chart')
  })

  it('?bots=mission opens Settings → Performance on Backends — Mission Control folded into it', () => {
    expect(readDeepLink({ bots: 'mission' }).surfaces.settings).toBe('backends')
    useMonitorPanel().monitorTab.value = 'overview'
    links.applyQuery({ bots: 'mission' })
    expect(useMonitorPanel().monitorOpen.value).toBe(true)
    expect(useMonitorPanel().monitorTab.value).toBe('backends')
  })

  it('a bare ?bots / ?agents lands on Account → Notices, where their alerts live', () => {
    expect(readDeepLink({ bots: '' }).surfaces.account).toBe('notices')
    expect(readDeepLink({ agents: '' }).surfaces.account).toBe('notices')
  })

  it('never writes the legacy keys back', () => {
    links.applyQuery({ bots: 'mission', agents: 'agent-3' })
    const next = links.nextQuery({ bots: 'mission', agents: 'agent-3' })
    expect(next).not.toHaveProperty('bots')
    expect(next).not.toHaveProperty('agents')
  })
})

// Performance was the top-level Monitor panel until 2026-11-02; it is a Settings tab
// now, and its two sub-tabs are addressed by the word that names them.
describe('URL ↔ state: Settings → Performance', () => {
  it('?settings=backends opens the fleet sub-tab and, signed in, writes it back', () => {
    auth.user.value = { sub: 'me' }
    links.applyQuery({ settings: 'backends' })
    expect(settings().settingsOpen.value).toBe(true)
    expect(settings().settingsTab.value).toBe('performance')
    expect(useMonitorPanel().monitorOpen.value).toBe(true)
    expect(useMonitorPanel().monitorTab.value).toBe('backends')
    expect(links.nextQuery({}).settings).toBe('backends')
  })

  it('?settings=performance is the Overview, and writes back as itself', () => {
    useMonitorPanel().monitorTab.value = 'backends'
    links.applyQuery({ settings: 'performance' })
    expect(settings().settingsTab.value).toBe('performance')
    expect(useMonitorPanel().monitorTab.value).toBe('overview')
    expect(links.nextQuery({}).settings).toBe('performance')
  })

  // Backends is signed-in only: a signed-out viewer SEES the Overview, so the address
  // bar says so too — while the choice survives for the session landing a beat later.
  it('writes a signed-out Backends choice as the Overview, and keeps the choice', () => {
    links.applyQuery({ settings: 'backends' })
    expect(links.nextQuery({}).settings).toBe('performance')
    expect(useMonitorPanel().monitorTab.value).toBe('backends')

    auth.session.value = { access_token: 't' }
    expect(links.nextQuery({}).settings).toBe('backends')
  })

  it('an old ?monitor link opens Settings → Performance and is rewritten', () => {
    useMonitorPanel().monitorTab.value = 'backends'
    links.applyQuery({ monitor: '' })
    expect(settings().settingsTab.value).toBe('performance')
    expect(useMonitorPanel().monitorTab.value).toBe('overview')
    const next = links.nextQuery({ monitor: '' })
    expect(next).not.toHaveProperty('monitor')
    expect(next.settings).toBe('performance')

    closeAll()
    auth.user.value = { sub: 'me' }
    links.applyQuery({ monitor: 'backends' })
    expect(useMonitorPanel().monitorOpen.value).toBe(true)
    expect(useMonitorPanel().monitorTab.value).toBe('backends')
    expect(links.nextQuery({ monitor: 'backends' })).toMatchObject({ settings: 'backends' })

    // A tab this build doesn't know still lands on the Performance Overview.
    closeAll()
    links.applyQuery({ monitor: 'not-a-tab' })
    expect(useMonitorPanel().monitorOpen.value).toBe(true)
    expect(useMonitorPanel().monitorTab.value).toBe('overview')
  })

  it('a host ?settings= in the same link wins over the old ?monitor', () => {
    links.applyQuery({ monitor: 'backends', settings: 'security' })
    expect(settings().settingsTab.value).toBe('security')
    expect(useMonitorPanel().monitorOpen.value).toBe(false)
  })
})

describe('URL → state: themes', () => {
  it('?settings=themes opens Settings on its Themes tab', () => {
    links.applyQuery({ settings: 'themes' })
    expect(settings().settingsTab.value).toBe('themes')
    expect(themes().themesOpen.value).toBe(true)
  })

  it('an old ?themes=<id> opens Settings → Themes but never repaints the app', () => {
    const before = JSON.stringify(appearance().prefs.value)

    links.applyQuery({ themes: 'theme-abc' })

    expect(themes().themesOpen.value).toBe(true)
    // Repainting someone's whole UI because they followed a link is the hostile
    // move the installer also refuses to make.
    expect(JSON.stringify(appearance().prefs.value)).toBe(before)
  })
})

describe('URL → state: the dock bubbles share a corner', () => {
  it('?notifications closes messages, and ?messages closes notifications', () => {
    messages().messagesOpen.value = true
    links.applyQuery({ notifications: null })
    expect(notifications().notificationsOpen.value).toBe(true)
    expect(messages().messagesOpen.value).toBe(false)

    links.applyQuery({ messages: null })
    expect(messages().messagesOpen.value).toBe(true)
    expect(notifications().notificationsOpen.value).toBe(false)
  })
})

describe('URL → state: one-shot intents', () => {
  it('?tag opens the community feed filtered to that hashtag', () => {
    links.applyQuery({ tag: '#vue' })
    expect(hashtag().activeTag.value).toBe('vue')
    expect(community().communityOpen.value).toBe(true)
  })

  it('?signup pops the auth modal for a signed-out visitor', async () => {
    links.applyQuery({ signup: null })
    expect(authModal().open.value).toBe(false) // deferred by a microtask
    await settle()
    expect(authModal().open.value).toBe(true)
    expect(authModal().step.value).toBe('email')
  })

  it('never aims a sign-in prompt at someone whose session has already landed', async () => {
    // The beat where the session exists but the claims have not populated yet:
    // asking only `user` would wrongly read as signed out.
    auth.session.value = { access_token: 'jwt' }
    links.applyQuery({ signin: null })
    await settle()
    expect(authModal().open.value).toBe(false)
  })

  it('and not when the claims are the half that has landed', async () => {
    auth.user.value = { sub: 'u1' }
    links.applyQuery({ signup: null })
    await settle()
    expect(authModal().open.value).toBe(false)
  })
})

describe('URL → state: the canvas', () => {
  it('says there is nothing pending when the link names no layout', () => {
    expect(links.applyLayout()).toBe(false)
  })

  it('stays PENDING while the workspace it names has not arrived yet', () => {
    // Cloud mode: the workspaces are several round trips away, so the link is held
    // rather than dropped onto whatever is showing.
    const activeBefore = boards().activeWorkspaceId.value
    expect(links.applyLayout({ workspace: 'Nowhere Workspace' })).toBe(true)
    expect(links.applyLayout({ workspaceIndex: 99 })).toBe(true)
    expect(boards().activeWorkspaceId.value).toBe(activeBefore)
  })

  it('resolves the coordinate — y down the rail, x across the tabs', () => {
    const b = boards()
    b.setCanvasSize(1000, 800)
    const ws = b.addWorkspace()
    const position = b.workspaces.value.findIndex((w) => w.id === ws.id) + 1
    const first = ws.dashboards[0]!
    const second = b.addDashboard()

    expect(links.applyLayout({ workspaceIndex: position, screenIndex: 1 })).toBe(false)
    expect(b.activeWorkspaceId.value).toBe(ws.id)
    expect(b.activeId.value).toBe(first.id)

    expect(links.applyLayout({ workspaceIndex: position, screenIndex: 2 })).toBe(false)
    expect(b.activeId.value).toBe(second.id)

    // x on its own: the screen strip of whatever workspace is already showing.
    expect(links.applyLayout({ screenIndex: 1 })).toBe(false)
    expect(b.activeWorkspaceId.value).toBe(ws.id)
    expect(b.activeId.value).toBe(first.id)

    // Past the end of the strip is a link still waiting, not the nearest screen.
    expect(links.applyLayout({ workspaceIndex: position, screenIndex: 9 })).toBe(true)
  })

  it('resolves the ?w=/?screen= names it replaced, and focuses a widget by title', () => {
    const b = boards()
    b.setCanvasSize(1000, 800)
    const ws = b.addWorkspace()
    b.renameWorkspace(ws.id, 'Deep Link Forex')
    const first = ws.dashboards[0]!
    b.renameDashboard(first.id, 'Oanda Desk')
    const second = b.addDashboard()
    b.renameDashboard(second.id, 'Second Desk')
    const widgetId = b.addWidget(second.id)
    expect(widgetId).not.toBeNull()

    // Slug matching: capitalisation and punctuation must not break an old link.
    expect(links.applyLayout({ workspace: 'deep-link-forex', screen: 'Oanda Desk' })).toBe(false)
    expect(b.activeWorkspaceId.value).toBe(ws.id)
    expect(b.activeId.value).toBe(first.id)

    // Widgets stay matched by TITLE: the canvas is a free grid, with no strip to
    // count positions along.
    expect(links.applyLayout({ workspace: 'Deep Link Forex', screen: 'Second Desk', widget: 'Widget 1' })).toBe(false)
    expect(b.highlightWidgetId.value).toBe(widgetId)
  })

  // Same rule as the legacy `?panel=` pair losing to a bare key: the newer, more
  // specific form wins, so a link carrying both is never ambiguous.
  it('lets the coordinate win over the names', () => {
    const b = boards()
    const ws = b.addWorkspace()
    b.renameWorkspace(ws.id, 'Named Target')
    const position = b.workspaces.value.findIndex((w) => w.id === ws.id) + 1

    expect(links.applyLayout({ workspaceIndex: 1, workspace: 'Named Target' })).toBe(false)
    expect(b.activeWorkspaceId.value).toBe(b.workspaces.value[0]!.id)
    expect(position).not.toBe(1)
  })

  // A widget accepted from a private share (/ws/<id>) is filed with no box
  // anywhere; the page hands off `/?widget=<its id>`, which must put THAT record
  // (not a copy) on the current screen.
  it('places one of your own widgets that is on no screen, by id', async () => {
    const b = boards()
    b.setCanvasSize(1000, 800)
    const ws = b.addWorkspace()
    const screen = ws.dashboards[0]!
    b.setActiveWorkspace(ws.id)
    b.setActive(screen.id)
    const id = '0b6f5d1e-3f7c-4a53-9d2e-7c1a2b3c4d5e'
    await createWidgetRecord(id, [{ id: 'v1', prompt: 'A revenue chart', code: 'export function render() {}', createdAt: 1 }], 'v1')

    expect(links.applyLayout({ widget: id })).toBe(true)
    await vi.waitFor(() => {
      expect(screen.widgets.some((w) => w.id === id)).toBe(true)
    })
    expect(b.highlightWidgetId.value).toBe(id)
    // Placed once: re-applying the link focuses it instead of adding another box.
    expect(links.applyLayout({ widget: id })).toBe(false)
    expect(screen.widgets.filter((w) => w.id === id)).toHaveLength(1)
  })

  it('never creates a box from a title, or for an id with no record', async () => {
    const b = boards()
    const before = b.activeDashboard.value!.widgets.length
    expect(links.applyLayout({ widget: 'Some Title That Matches Nothing' })).toBe(true)
    expect(links.applyLayout({ widget: '9f9f9f9f-0000-4000-8000-000000000000' })).toBe(true)
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(b.activeDashboard.value!.widgets.length).toBe(before)
  })

  it('stays pending on a screen or widget that is not there', () => {
    expect(links.applyLayout({ workspace: 'Deep Link Forex', screen: 'No Such Screen' })).toBe(true)
    expect(links.applyLayout({ workspace: 'Deep Link Forex', screen: 'Second Desk', widget: 'No Such Widget' })).toBe(true)
  })
})

describe('state → URL', () => {
  it('mirrors what is open and leaves every foreign key strictly alone', () => {
    account().openAccountTab('usage')
    const next = links.nextQuery({ code: 'oauth-123', utm_source: 'newsletter' })

    expect(next.account).toBe('usage')
    expect(next.code).toBe('oauth-123')
    expect(next.utm_source).toBe('newsletter')
  })

  it('drops the key of a surface that is closed', () => {
    account().openAccountTab('usage')
    expect(links.nextQuery({}).account).toBe('usage')

    account().accountOpen.value = false
    expect('account' in links.nextQuery({ account: 'usage' })).toBe(false)
  })

  it('always carries the coordinate, so the address bar is copyable at any moment', () => {
    const next = links.nextQuery({})
    expect(next.y).toBe(String(boards().activeWorkspaceIndex.value + 1))
    expect(next.x).toBe(String(boards().activeIndex.value + 1))
  })

  // The names are a second copy of the same place; kept, they would drift.
  it('rewrites an inbound ?w=/?screen= pair into the coordinate', () => {
    const next = links.nextQuery({ w: 'Forex', screen: 'Oanda' })
    expect('w' in next).toBe(false)
    expect('screen' in next).toBe(false)
    expect(next.y).toBe(String(boards().activeWorkspaceIndex.value + 1))
  })

  it('strips the one-shot intents so a reload cannot re-fire them', () => {
    const next = links.nextQuery({ widget: 'Chart', tag: 'vue', signup: '', signin: '' })
    for (const key of ['widget', 'tag', 'signup', 'signin']) {
      expect(key in next).toBe(false)
    }
  })

  it('rewrites the legacy ?panel= pair rather than encoding the same panel twice', () => {
    const next = links.nextQuery({ panel: 'settings', tab: 'general' })
    expect('panel' in next).toBe(false)
    expect('tab' in next).toBe(false)
  })

  it('carries ?q only while the catalogue is actually open', () => {
    marketplace().marketplaceQuery.value = 'binance'
    marketplace().marketplaceOpen.value = false
    expect('q' in links.nextQuery({})).toBe(false)

    marketplace().marketplaceOpen.value = true
    expect(links.nextQuery({}).q).toBe('binance')
  })

  it('round-trips a surface: what applyQuery opened, nextQuery writes back', () => {
    links.applyQuery({ library: 'groups', settings: 'devices' })
    const next = links.nextQuery({})
    expect(next.library).toBe('groups')
    expect(next.settings).toBe('devices')
  })

  it('writes a folded panel as its host, and rewrites the old key into it', () => {
    links.applyQuery({ kwami: null, reputation: '', store: 'purchases', themes: 'theme-abc' })
    const next = links.nextQuery({ kwami: '', reputation: '', store: 'purchases', themes: 'theme-abc' })
    expect(next.copilot).toBe('kwami')
    expect(next.account).toBe('reputation')
    expect(next.marketplace).toBe('purchases')
    expect(next.settings).toBe('themes')
    for (const key of ['kwami', 'reputation', 'store', 'themes']) expect(key in next).toBe(false)
  })

  // The Marketplace is the widgets panel's Marketplace tab (2026-12-06). Its own key
  // carries the shelf, so the host's `?library=marketplace` would only repeat it.
  it('writes the widgets panel on its Marketplace tab as ?marketplace alone', () => {
    links.applyQuery({ marketplace: 'theme' })
    expect(library().libraryOpen.value).toBe(true)
    expect(library().libraryTab.value).toBe('marketplace')
    // The shelf written back is the one the catalogue reports showing.
    marketplace().marketplaceKind.value = 'theme'
    const next = links.nextQuery({})
    expect(next.marketplace).toBe('theme')
    expect('library' in next).toBe(false)

    library().libraryTab.value = 'screens'
    const back = links.nextQuery({})
    expect(back.library).toBe('screens')
    expect('marketplace' in back).toBe(false)
    marketplace().marketplaceKind.value = 'widget'
  })

  it('writes the Store view on its first shelf as ?marketplace=store', () => {
    store().openStore('listings')
    expect(links.nextQuery({}).marketplace).toBe('store')
    marketplace().marketplaceView.value = 'browse'
    marketplace().marketplaceKind.value = 'theme'
    expect(links.nextQuery({}).marketplace).toBe('theme')
  })
})

describe('bindDeepLinks — ordering', () => {
  interface FakeRoute { path: string, fullPath: string, query: DeepLinkQuery }

  function bind(query: DeepLinkQuery, path = '/') {
    const rt = reactive<FakeRoute>({ path, fullPath: '/', query })
    const replace = vi.fn(async (to: { query: Record<string, string> }) => {
      // Model the router: the address bar now says what we asked for.
      rt.query = to.query
    })
    const scope = effectScope(true)
    scope.run(() => {
      bindDeepLinks(
        rt as unknown as RouteLocationNormalizedLoaded,
        { replace } as unknown as Router
      )
    })
    return { rt, replace, scope }
  }

  it('applies the incoming link at boot, then lets app state drive the URL', async () => {
    const { replace, scope } = bind({ marketplace: null, code: 'keep-me' })
    expect(marketplace().marketplaceOpen.value).toBe(true)
    expect(replace).not.toHaveBeenCalled()

    // Closing the panel must not be undone by the link that opened it.
    marketplace().marketplaceOpen.value = false
    await settle()

    expect(replace).toHaveBeenCalled()
    const written = replace.mock.calls[0]![0].query
    expect('marketplace' in written).toBe(false)
    // Somebody else's key survives the write.
    expect(written.code).toBe('keep-me')
    expect(marketplace().marketplaceOpen.value).toBe(false)
    scope.stop()
  })

  it('never writes the URL while the app is off the dashboard', async () => {
    const { replace, scope } = bind({}, '/community')
    library().libraryOpen.value = true
    await settle()
    expect(replace).not.toHaveBeenCalled()
    scope.stop()
  })

  // Settings → General "URL sync" off: links still DO what they say, but the
  // address bar is scrubbed of this module's keys instead of mirroring state.
  it('with URL sync off, an incoming link still applies — and is then scrubbed', async () => {
    urlBehavior().urlSync.value = false
    const { replace, scope } = bind({ marketplace: null, code: 'keep-me' })

    expect(marketplace().marketplaceOpen.value).toBe(true)
    // The boot scrub runs as soon as the link has settled.
    expect(replace).toHaveBeenCalled()
    const written = replace.mock.calls[0]![0].query
    expect('marketplace' in written).toBe(false)
    // Somebody else's key still survives the scrub.
    expect(written.code).toBe('keep-me')
    scope.stop()
  })

  it('never mirrors state into the URL while sync is off', async () => {
    urlBehavior().urlSync.value = false
    const { replace, scope } = bind({})
    library().libraryOpen.value = true
    await settle()
    expect(replace).not.toHaveBeenCalled()
    scope.stop()
  })

  it('toggling the switch strips the keys at once and writes them back on re-enable', async () => {
    const { rt, scope } = bind({})
    library().libraryOpen.value = true
    await settle()
    expect(rt.query.library).toBeDefined()

    urlBehavior().urlSync.value = false
    await settle()
    expect('library' in rt.query).toBe(false)
    expect('y' in rt.query).toBe(false)

    urlBehavior().urlSync.value = true
    await settle()
    expect(rt.query.library).toBeDefined()
    expect(rt.query.y).toBe(String(boards().activeWorkspaceIndex.value + 1))
    scope.stop()
  })

  it('lets the URL become authoritative again on a back/forward move', async () => {
    const { rt, scope } = bind({})
    expect(settings().settingsOpen.value).toBe(false)

    rt.query = { settings: 'security' }
    rt.fullPath = '/?settings=security'
    await settle()

    expect(settings().settingsOpen.value).toBe(true)
    expect(settings().settingsTab.value).toBe('security')
    scope.stop()
  })
})

// The browser half of the Copilot's `app` tool group: CopilotAppDeps wired to the real
// composables, so the model (and Kwami, through the same tools) can drive the live app —
// panels, workspaces, screens, widgets, people, messages, notifications, settings.
//
// The rules (name resolution, confirmation gating, untrusted wrapping) live in the pure
// executor (~/copilot/copilotAppTools.ts). This file only DOES things and reports them in
// one short, factual line each.
//
// Composables are created lazily, on the first call, inside the Nuxt context
// (`nuxtApp.runWithContext`): the deps are built at send time — often outside any
// component's setup — and many of these composables reach for useState / useSupabase*.
//
// Everything here is client-only by nature (DOM captures, the user's realtime session).

import { focusCanvas } from '~/widgets/dashboards/canvas/useCanvasViewport'
import { captureBoard, presentCanvas } from '~/widgets/dashboards/canvas/useBoardTools'
import { describeElements, overlappingElements } from '~/copilot/canvasElements'
import { getCurrentScope, nextTick, watch } from 'vue'
import { useAuth } from '~/composables/account/useAuth'
import { useCollabScreens } from '~/composables/collab/useCollabScreens'
import { getWidgetRecord, getWidgetState } from '~/widgets/db'
import { versionFiles } from '~/widgets/files'
import { appManifestOf } from '~/widgets/apps/tree'
import { formatWidgetReadout } from '~/copilot/widgetReadout'
import { formatAppState, formatWhere, type AppStateSnapshot } from '~/copilot/appStateSummary'
import { requestWidgetAction } from '~/widgets/widgetActions'
import { APP_SURFACES, coarsePlace, matchByName, type AppSurface, type AppTree, type AppTreeWidget, type ScreenHit } from '~/copilot/appActions'
import type {
  AppConfirmRequest,
  AppPerson,
  AppSettingsPatch,
  AppToolImage,
  CopilotAppDeps,
  NotificationSource
} from '~/copilot/copilotAppTools'
import type { CopilotReasoningLevel } from '~/copilot/copilotContract'
import { canvasElementPatch } from '~/copilot/canvasElement'
import { useDashboards } from '~/composables/widgets/useDashboards'
import { useScreenClose } from '~/composables/widgets/useScreenClose'
import { useWidgetFocus, type WidgetAction } from '~/composables/widgets/useWidgetFocus'
import { useWidgetView } from '~/composables/widgets/useWidgetView'
import { useWidgetEditorTab, type WidgetEditorTab } from '~/composables/widgets/useWidgetEditorTab'
import { useWidgetRerender } from '~/composables/widgets/useWidgetRerender'
import { useWidgetCapture } from '~/composables/widgets/useWidgetCapture'
import { useWidgetApp } from '~/composables/widgets/useWidgetApp'
import { useWidgetAppData } from '~/composables/widgets/useWidgetAppData'
import { useCanvasBoxLayer } from '~/composables/widgets/useCanvasBoxLayer'
import { useRecycleBin } from '~/composables/widgets/useRecycleBin'
import { useOrderConfirm } from '~/composables/widgets/useOrderConfirm'
import { useDeepLinks } from '~/composables/ui-chrome/useDeepLinks'
import { usePanelExpand } from '~/composables/ui-chrome/usePanelExpand'
import { useKwamiPanel } from '~/composables/ui-chrome/useKwamiPanel'
import { useCopilotPanel } from '~/composables/ui-chrome/useCopilotPanel'
import { useAccount } from '~/composables/ui-chrome/useAccount'
import { useCommunity } from '~/composables/ui-chrome/useCommunity'
import { useMarketplacePanel } from '~/composables/ui-chrome/useMarketplacePanel'
import { useConnectionsPanel } from '~/composables/connections/useConnectionsPanel'
import { useNotificationsPopup } from '~/composables/ui-chrome/useNotificationsPopup'
import { useMessagesPopup } from '~/composables/ui-chrome/useMessagesPopup'
import { useNoticeHistory } from '~/composables/ui-chrome/useNoticeHistory'
import { useHeaderChrome } from '~/composables/ui-chrome/useHeaderChrome'
import { useWorkspaceRail } from '~/composables/ui-chrome/useWorkspaceRail'
import { useToolbar } from '~/composables/ui-chrome/useToolbar'
import { useDockVisibility } from '~/composables/ui-chrome/useDock'
import { useAppearance } from '~/composables/settings/useAppearance'
import { useUiZoom } from '~/composables/settings/useUiZoom'
import { useCopilotPrefs } from '~/composables/copilot/useCopilotPrefs'
import { useWidgetLibrary } from '~/composables/library/useWidgetLibrary'
import { useCommunityFriends, canDm, type RelationPerson } from '~/composables/community/useCommunityFriends'
import { useCommunityPeople, type CommunityPerson } from '~/composables/community/useCommunityPeople'
import { useDirectConversations } from '~/composables/community/useDirectConversations'
import { useCommunityMessages } from '~/composables/community/useCommunityMessages'
import { useDmGroups } from '~/composables/community/useDmGroups'
import { useDmGroupChat } from '~/composables/community/useDmGroupChat'
import { useCommunityNotifications, ANSWERABLE_NOTIFICATION_TYPES } from '~/composables/community/useCommunityNotifications'
import { useCommunityCompose } from '~/composables/community/useCommunityCompose'
import { useMarketplaceAssets } from '~/composables/marketplace/useMarketplaceAssets'
import { useAssetInstall } from '~/composables/marketplace/useAssetInstall'
import { PRESETS, applyPreset } from '~/utils/appearance/appearancePresets'
import type { PostArtifact } from '~/types/profileFeed'
import type { Dashboard, Workspace } from '~/widgets/dashboards/types'
import { screenBoxes } from '~/copilot/canvasArrange'
import { putAsset, assetBytes } from '~/widgets/assetStore'
import { commitAssetChange } from '~/widgets/assetCommit'
import { fileWidgetTree } from '~/files/fileWidgetTree'
import { downloadMedia } from '~/widgets/mediaDownload'
import { cloudBrowserFor } from '~/widgets/cloudBrowserRegistry'
import { phoneControlFor } from '~/composables/phones/phoneControlRegistry'
import { usePhones } from '~/composables/phones/usePhones'
import { usePhoneAccess } from '~/composables/phones/usePhoneAccess'
import { phoneView } from '~/utils/phones/phoneView'
import { ANDROID_WIDGET_TITLE, phoneWidgetTitle } from '~/utils/dashboard/phoneWidget'
import type { PhoneDeps } from '~/copilot/copilotPhone'
import { recorderControl } from '~/capture/recorderControl'
import { assetFiles } from '~/widgets/assets'

/** The interface languages the app ships (nuxt.config i18n.locales). */
export const APP_LOCALES = ['en', 'es', 'pt', 'fr', 'de', 'zh', 'ja'] as const

/** Long edge of a `look` image: Anthropic's vision models downscale past ~1568px anyway. */
const LOOK_MAX_EDGE = 1568
const LOOK_MAX_BYTES = 500_000
const LOOK_MAX_WIDGETS = 4
/** How much of each widget's readout `look` hands over (read_widget has the rest). */
const LOOK_READOUT_CHARS = 2500

// ───────────────────────── voice actions (Kwami's fast path) ─────────────────────────

const VOICE_ACTIONS_MAX = 10
let _voiceActions: string[] = []

/** Kwami's fast path did something without the model: remember it for the next turn's
 *  <app_state> so the Copilot knows ("since your last turn, by voice: opened settings"). */
export function recordVoiceAction(line: string): void {
  const clean = line.trim()
  if (!clean) return
  _voiceActions = [..._voiceActions, clean].slice(-VOICE_ACTIONS_MAX)
}

/** The buffered actions, without clearing them. */
export function takeVoiceActions(): string[] {
  return [..._voiceActions]
}

/** The buffered actions, clearing them — called when a turn is sent and carries them. */
export function drainVoiceActions(): string[] {
  const out = _voiceActions
  _voiceActions = []
  return out
}

// ───────────────────────── revert checkpoints (browser runs) ─────────────────────────

interface LayoutCheckpoint {
  before: string
  after: string
}

/** Per conversation: "undo that" in one thread must never revert another thread's turn. */
const _pendingBefore = new Map<string, string>()
const _checkpoints = new Map<string, LayoutCheckpoint>()
let _readLayout: (() => string) | null = null

/** Record the layout as a Copilot turn of `conversationId` starts (browser runs). */
export function beginLayoutCheckpoint(conversationId = ''): void {
  if (_readLayout) _pendingBefore.set(conversationId, _readLayout())
}

/**
 * Close the checkpoint as the turn settles. A turn that changed nothing keeps the
 * previous checkpoint — "undo that" means the conversation's last turn that actually
 * changed the layout.
 */
export function endLayoutCheckpoint(conversationId = ''): void {
  const before = _pendingBefore.get(conversationId)
  _pendingBefore.delete(conversationId)
  if (!_readLayout || before == null) return
  const after = _readLayout()
  if (after !== before) _checkpoints.set(conversationId, { before, after })
}

/** Test-only: drop module state. */
export function __resetCopilotAppDeps(): void {
  _voiceActions = []
  _pendingBefore.clear()
  _checkpoints.clear()
  _readLayout = null
  _compose = null
}

// ───────────────────────── the post composer ─────────────────────────

/**
 * The post composer, created on first use inside the Nuxt context (useCommunityCompose
 * falls back to the global i18n instance outside a component's setup) and reused —
 * publishDirect is a plain async call that needs nothing from a component.
 */
let _compose: ReturnType<typeof useCommunityCompose> | null = null

// ───────────────────────── helpers ─────────────────────────

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms))

/** Poll `ok` every 50 ms for up to `ms`. */
async function waitFor(ok: () => boolean, ms: number): Promise<boolean> {
  const until = Date.now() + ms
  while (Date.now() < until) {
    if (ok()) return true
    await sleep(50)
  }
  return ok()
}

function boxMounted(widgetId: string): boolean {
  if (typeof document === 'undefined') return false
  return !!document.querySelector(`[data-widget-id="${CSS.escape(widgetId)}"]`)
}

function ago(iso: string | number | null | undefined): string {
  if (!iso) return ''
  const t = typeof iso === 'number' ? iso : Date.parse(iso)
  if (!Number.isFinite(t)) return ''
  const s = Math.max(0, Math.round((Date.now() - t) / 1000))
  if (s < 60) return 'just now'
  if (s < 3600) return `${Math.round(s / 60)}m ago`
  if (s < 86_400) return `${Math.round(s / 3600)}h ago`
  return `${Math.round(s / 86_400)}d ago`
}

function handle(p: { username: string | null, display_name?: string | null }): string {
  if (p.username) return p.display_name && p.display_name !== p.username ? `${p.display_name} (@${p.username})` : `@${p.username}`
  return p.display_name || 'someone'
}

const NOTIFICATION_VERB: Record<string, string> = {
  like: 'liked your post',
  comment: 'commented on your post',
  reply: 'replied to you',
  mention: 'mentioned you',
  follow: 'followed you',
  install: 'installed your widget',
  connection_request: 'sent you a connection request',
  connection_accepted: 'accepted your connection request',
  comment_like: 'liked your comment',
  collab_invite: 'invited you to a shared screen',
  dao_result: 'DAO proposal result',
  dao_bounty: 'DAO bounty update',
  dao_alert: 'DAO alert',
  room_live: 'went live in a room you are in',
  room_live_soon: 'is going live soon in a room you follow',
  room_mention: 'mentioned you in a room',
  room_reply: 'replied to you in a room'
}

/** Downscale a capture (data URL) to a JPEG the model can read, under the size cap. */
async function toModelImage(dataUrl: string): Promise<AppToolImage | null> {
  if (typeof document === 'undefined' || typeof Image === 'undefined') return null
  const img = new Image()
  await new Promise<void>((resolve, reject) => {
    img.onload = () => resolve()
    img.onerror = () => reject(new Error('capture decode failed'))
    img.src = dataUrl
  })
  let scale = Math.min(1, LOOK_MAX_EDGE / Math.max(img.naturalWidth || 1, img.naturalHeight || 1))
  for (let attempt = 0; attempt < 4; attempt++) {
    const canvas = document.createElement('canvas')
    canvas.width = Math.max(1, Math.round(img.naturalWidth * scale))
    canvas.height = Math.max(1, Math.round(img.naturalHeight * scale))
    const ctx = canvas.getContext('2d')
    if (!ctx) return null
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height)
    const quality = attempt === 0 ? 0.8 : 0.7
    const out = canvas.toDataURL('image/jpeg', quality)
    const data = out.slice(out.indexOf(',') + 1)
    // base64 → bytes ≈ 3/4 of the characters.
    if (data.length * 0.75 <= LOOK_MAX_BYTES) return { mediaType: 'image/jpeg', data }
    scale *= 0.7
  }
  return null
}

// ───────────────────────── the deps ─────────────────────────

export function useCopilotAppDeps() {
  const nuxtApp = useNuxtApp()
  const dashboards = useDashboards()
  const ownerScope = getCurrentScope()

  // Where revert reads and restores — set once a deps instance exists.
  _readLayout = () => JSON.stringify(dashboards.workspaces.value)

  type Lazy = ReturnType<typeof createComposables>
  let lazy: Lazy | null = null

  function createComposables() {
    const auth = useAuth()
    let accountEpoch = 0
    const trackAccount = () => watch(auth.userId, () => { accountEpoch++ }, { flush: 'sync' })
    // Lazy construction may run from an event handler. Attach the observer to
    // the composable owner's scope so its lifetime still follows that owner.
    if (ownerScope?.active) ownerScope.run(trackAccount)
    else trackAccount()
    return {
      deepLinks: useDeepLinks(),
      auth,
      accountEpoch: () => accountEpoch,
      collabScreens: useCollabScreens(),
      panelExpand: usePanelExpand(),
      kwami: useKwamiPanel(),
      copilotPanel: useCopilotPanel(),
      account: useAccount(),
      community: useCommunity(),
      marketplacePanel: useMarketplacePanel(),
      connectionsPanel: useConnectionsPanel(),
      notificationsPopup: useNotificationsPopup(),
      messagesPopup: useMessagesPopup(),
      notices: useNoticeHistory(),
      header: useHeaderChrome(),
      rail: useWorkspaceRail(),
      toolbar: useToolbar(),
      dock: useDockVisibility(),
      appearance: useAppearance(),
      uiZoom: useUiZoom(),
      copilotPrefs: useCopilotPrefs(),
      library: useWidgetLibrary(),
      screenClose: useScreenClose(),
      focus: useWidgetFocus(),
      view: useWidgetView(),
      editorTab: useWidgetEditorTab(),
      rerender: useWidgetRerender(),
      capture: useWidgetCapture(),
      layer: useCanvasBoxLayer(),
      customPanels:useCustomPanels(),
      panelBehavior:usePanelBehavior(),
      recycle: useRecycleBin(),
      orderConfirm: useOrderConfirm(),
      friends: useCommunityFriends(),
      conversations: useDirectConversations(),
      dmGroups: useDmGroups(),
      notifications: useCommunityNotifications(),
      marketplaceAssets: useMarketplaceAssets(),
      assetInstall: useAssetInstall(),
      webAccess: useWebEmbedAccess(),
      phones: usePhones(),
      phoneAccess: usePhoneAccess(),
      imageUpload: useDashboardImageUpload()
    }
  }

  // runWithContext is typed `R | Promise<Awaited<R>>` for async callers; a sync factory's
  // value comes back as-is, so the casts below only narrow the type.

  /** The composables, created once inside the Nuxt context. */
  function c(): Lazy {
    lazy ??= nuxtApp.runWithContext(createComposables) as Lazy
    return lazy
  }

  /** Run a composable factory (one that creates per-call state) in the Nuxt context. */
  function inCtx<T>(fn: () => T): T {
    return nuxtApp.runWithContext(fn) as T
  }

  function t(key: string, args?: Record<string, unknown>): string {
    const i18n = nuxtApp.$i18n as unknown as { t: (k: string, a?: Record<string, unknown>) => string }
    return i18n.t(key, args ?? {})
  }

  // ── the tree ──

  function findScreen(screenId: string): { ws: Workspace, d: Dashboard } | null {
    for (const ws of dashboards.workspaces.value) {
      const d = ws.dashboards.find((x) => x.id === screenId)
      if (d) return { ws, d }
    }
    return null
  }

  function findWidget(widgetId: string): { ws: Workspace, d: Dashboard, title: string, locked: boolean, hidden: boolean } | null {
    for (const ws of dashboards.workspaces.value) {
      for (const d of ws.dashboards) {
        const w = d.widgets.find((x) => x.id === widgetId)
        if (w) return { ws, d, title: w.title, locked: !!w.locked, hidden: !!w.hidden }
      }
    }
    return null
  }

  /** Most dashboard ops act on the ACTIVE workspace's screens; bring the right one up. */
  function activateWorkspaceOf(screenId: string): Dashboard {
    const hit = findScreen(screenId)
    if (!hit) throw new Error('That screen no longer exists.')
    if (hit.ws.id !== dashboards.activeWorkspaceId.value) dashboards.setActiveWorkspace(hit.ws.id)
    return hit.d
  }

  function tree(): AppTree {
    return {
      activeWorkspaceId: dashboards.activeWorkspaceId.value,
      activeScreenId: dashboards.activeId.value,
      panels:c().customPanels.panels.value.map(panel=>({id:panel.id,widgetId:panel.widgetId,title:panel.title,open:c().customPanels.isOpen(panel.id)})),
      workspaces: dashboards.workspaces.value.map((ws) => ({
        id: ws.id,
        name: ws.name,
        screens: ws.dashboards.map((d) => ({
          id: d.id,
          name: d.name,
          locked: !!d.locked,
          widgets: d.widgets.map((w): AppTreeWidget => ({ id: w.id, title: w.title, ...(w.tiled ? { tiled: true } : {}), ...(w.collapsed ? { collapsed: true } : {}), ...(w.hidden ? { hidden: true } : {}) })),
          ...(d.boardElements?.length ? { boardElements: d.boardElements.map(el => ({ ...el })) } : {}),
          ...(d.zoom !== undefined ? { zoom: d.zoom } : {}),
          ...(d.allowXScroll !== undefined ? { allowXScroll: d.allowXScroll } : {}),
          ...(d.allowYScroll !== undefined ? { allowYScroll: d.allowYScroll } : {})
        }))
      }))
    }
  }

  function surfaceKey(s: AppSurface): Exclude<AppSurface, 'kwami'> {
    return s === 'kwami' ? 'copilot' : s
  }

  function themeName(): string | undefined {
    const ap = c().appearance
    const id = ap.prefs.value.activePreset
    if (!id) return undefined
    return ap.userThemes.value.find((th) => th.id === id)?.name ?? PRESETS.find((p) => p.id === id)?.label ?? undefined
  }

  function snapshot(): AppStateSnapshot {
    const z = c()
    const panels: AppStateSnapshot['panels'] = []
    for (const s of APP_SURFACES) {
      if (s === 'kwami') continue
      const surface = z.deepLinks.surfaces[s]
      if (!surface?.isOpen()) continue
      const tab = surface.readSub() || undefined
      panels.push({ surface: s, tab, expanded: z.panelExpand.isPanelExpanded(s) })
    }
    for(const panel of z.customPanels.panels.value)if(z.customPanels.isOpen(panel.id))panels.push({surface:`panel:${panel.id}`,expanded:z.panelExpand.isPanelExpanded(panel.id)})
    const t = tree()
    const d = dashboards.activeDashboard.value
    const at = (b: { fx: number, fy: number, fw: number, fh: number }) => coarsePlace(b.fx + b.fw / 2, b.fy + b.fh / 2)
    if (d) {
      const places = new Map(d.widgets.map((w) => [w.id, at(w)]))
      const active = t.workspaces.flatMap((ws) => ws.screens).find((x) => x.id === d.id)
      if (active) active.widgets = (active.widgets ?? []).map((w) => ({ ...w, at: places.get(w.id) }))
    }
    return {
      tree: t,
      recording: (() => { const rc = recorderControl(); return rc && rc.state() !== 'idle' ? { state: rc.state(), elapsedMs: rc.elapsedMs() } : undefined })(),
      board: (d?.boardElements ?? []).map((e) => ({ id: e.id, kind: e.kind, text: e.content || undefined, at: at(e) })),
      panels,
      unread: {
        notifications: z.notifications.unreadCount.value,
        messages: z.friends.totalUnread.value + z.dmGroups.unreadGroupCount.value,
        notices: z.notices.unreadAlerts.value
      },
      mode: z.appearance.prefs.value.mode,
      theme: themeName(),
      locale: (nuxtApp.$i18n as unknown as { locale?: { value: string } }).locale?.value,
      voiceActions: takeVoiceActions()
    }
  }

  // ── widgets: the mounted-box dance ──

  async function showWidget(hit: ScreenHit & { widget: AppTreeWidget }): Promise<void> {
    const z = c()
    if(hit.widget.panelId){
      z.customPanels.setOpen(hit.widget.panelId,true)
      await nextTick()
      return
    }
    if (hit.workspace.id !== dashboards.activeWorkspaceId.value) dashboards.setActiveWorkspace(hit.workspace.id)
    dashboards.focusWidget(hit.screen.id, hit.widget.id)
    await nextTick()
    await waitFor(() => boxMounted(hit.widget.id), 3000)
    z.focus.focusedWidgetId.value = hit.widget.id
    await nextTick()
  }

  /** The overlay a box is in right now (its own, published by useCanvasBox). */
  function overlayOf(widgetId: string): 'maximized' | 'fullscreen' | null {
    return c().layer.modes.value[widgetId] ?? null
  }

  // ── people ──

  function personFromRelation(p: RelationPerson): AppPerson {
    const relation = p.followedByViewer && p.followsViewer ? 'friend' : p.followsViewer ? 'follows you' : p.followedByViewer ? 'you follow them' : undefined
    return { id: p.id, username: p.username ?? '', displayName: p.display_name ?? undefined, canDm: canDm(p), relation }
  }

  function personFromSearch(p: CommunityPerson): AppPerson {
    const relation = p.relation === 'friend' ? 'friend' : p.relation === 'follower' ? 'follows you' : p.relation === 'following' ? 'you follow them' : undefined
    return {
      id: p.id,
      username: p.username ?? '',
      displayName: p.display_name ?? undefined,
      canDm: p.relation === 'friend' || p.relation === 'follower',
      relation
    }
  }

  async function findPeople(query: string): Promise<AppPerson[]> {
    const z = c()
    const q = query.trim().replace(/^@/, '').toLowerCase()
    if (!q) return []
    await z.friends.loadAll().catch(() => {})
    const seen = new Set<string>()
    const out: AppPerson[] = []
    const local = [...z.friends.friends.value, ...z.friends.followers.value, ...z.friends.following.value]
    for (const p of local) {
      if (seen.has(p.id)) continue
      const hay = `${p.username ?? ''} ${p.display_name ?? ''}`.toLowerCase()
      if (!hay.includes(q)) continue
      seen.add(p.id)
      out.push(personFromRelation(p))
    }
    const people = inCtx(() => useCommunityPeople())
    people.query.value = q
    await people.search().catch(() => {})
    for (const p of people.results.value) {
      if (seen.has(p.id) || p.relation === 'self' || !p.username) continue
      seen.add(p.id)
      out.push(personFromSearch(p))
    }
    return out.filter((p) => p.username)
  }

  // ── build ──

  /** The phone tool's hands: the store for rows and power, the registry for the live player. */
  function phoneDeps(): PhoneDeps {
    const titleOf = (id: string): string => {
      const widgetId = phoneControlFor(id)?.widgetId
      const widget = widgetId ? dashboards.activeDashboard.value?.widgets.find((w) => w.id === widgetId) : undefined
      const row = c().phones.get(id)
      return widget?.title || row?.label || row?.phone_number || ANDROID_WIDGET_TITLE
    }
    const fail = (err: unknown): never => {
      throw new Error(err instanceof Error ? err.message : String(err))
    }
    return {
      list: async () => {
        const phones = c().phones
        if (!phones.loaded.value) await phones.load()
        return phones.list.value
          .filter((row) => row.status !== 'deleting')
          .map((row) => ({
            id: row.id,
            title: titleOf(row.id),
            state: phoneView(row, { loading: false }).kind,
            number: row.phone_number,
            onScreen: !!phoneControlFor(row.id)
          }))
      },
      handle: (id) => phoneControlFor(id),
      capture: async (id) => {
        const video = phoneControlFor(id)?.video()
        if (!video?.videoWidth || typeof document === 'undefined') return null
        const scale = Math.min(1, LOOK_MAX_EDGE / Math.max(video.videoWidth, video.videoHeight))
        const canvas = document.createElement('canvas')
        canvas.width = Math.max(1, Math.round(video.videoWidth * scale))
        canvas.height = Math.max(1, Math.round(video.videoHeight * scale))
        const ctx = canvas.getContext('2d')
        if (!ctx) return null
        ctx.drawImage(video, 0, 0, canvas.width, canvas.height)
        const url = canvas.toDataURL('image/jpeg', 0.75)
        return {
          image: { mediaType: 'image/jpeg', data: url.slice(url.indexOf(',') + 1) },
          width: canvas.width,
          height: canvas.height,
          videoWidth: video.videoWidth,
          videoHeight: video.videoHeight
        }
      },
      power: async (id, on) => {
        await c().phones.power(id, on).catch(fail)
      },
      create: async ({ withNumber, country, title }) => {
        const phones = c().phones
        const quote = await phones.countries().catch(fail)
        // The user's yes on the confirm (which names the cost) accepts the current terms.
        const row = await phones.create(withNumber && country
          ? { withNumber: true, countryCode: country, termsVersion: quote.termsVersion }
          : { withNumber: false, termsVersion: quote.termsVersion }).catch(fail)
        let region = country ?? ''
        try {
          if (country) region = new Intl.DisplayNames([nuxtApp.$i18n?.locale?.value ?? 'en'], { type: 'region' }).of(country) ?? country
        } catch { /* keep the code */ }
        const name = title || (withNumber && region ? phoneWidgetTitle(region) : ANDROID_WIDGET_TITLE)
        const widgetId = await dashboards.addPhoneWidget({ phoneId: row.id, title: name, prompt: withNumber && region ? `Phone: ${region}` : ANDROID_WIDGET_TITLE })
        if (!widgetId) {
          // Nothing would show it: release it rather than leave it renting unseen.
          await phones.remove(row.id).catch(() => {})
          throw new Error('The current screen is locked or missing, so the phone could not be placed. Nothing was created.')
        }
        dashboards.reshapeWidgetToPreset(undefined, widgetId, 'phone')
        await phones.power(row.id, true).catch(fail)
        return { phoneId: row.id, widgetId, title: name }
      },
      quote: async (country) => {
        const q = await c().phones.countries()
        const offer = country ? q.countries.find((x) => x.cc === country && x.available) : undefined
        return { minute: q.minuteCredits ?? null, monthly: offer?.monthlyCredits ?? null }
      },
      allowed: () => c().phoneAccess.tierAllows.value
    }
  }

  function buildAppDeps(opts: { signal?: AbortSignal, conversationId?: string } = {}): CopilotAppDeps {
    const conversationKey = opts.conversationId ?? ''
    const auth = c().auth
    const ownerId = auth.userId.value
    const ownerEpoch = c().accountEpoch()
    function assertCurrent() {
      opts.signal?.throwIfAborted()
      if (auth.userId.value !== ownerId || c().accountEpoch() !== ownerEpoch) throw new Error('The account changed — this action was cancelled. Start a new request for the current account.')
    }
    return {
      assertCurrent,
      tree,
      stateSummary: () => formatAppState(snapshot()),
      where: () => formatWhere(snapshot()),

      openSurface: async (surface, o) => {
        const z = c()
        if (surface === 'kwami') {
          z.kwami.openKwami()
        } else if (o.item?.startsWith('@')) {
          z.community.openCommunityProfile(o.item)
        } else if (surface === 'marketplace' && o.item) {
          z.marketplacePanel.openMarketItem(o.item)
        } else {
          // Connectors take a venue id as the sub-state; everything else its tab.
          const sub = surface === 'connectors' && o.item ? o.item : (o.tab ?? '')
          z.deepLinks.surfaces[surface].setOpen(true, sub)
        }
        if (o.query && surface === 'marketplace') z.marketplacePanel.marketplaceQuery.value = o.query
        if (o.query && surface === 'connectors') z.connectionsPanel.connectionsSearch.value = o.query
        const panelId = surfaceKey(surface)
        if (o.expand && panelId !== 'notifications' && panelId !== 'messages' && !z.panelExpand.isPanelExpanded(panelId)) {
          z.panelExpand.togglePanelExpanded(panelId)
        }
        await nextTick()
      },

      closeSurface: (surface) => {
        const z = c()
        if (surface === 'all') {
          for (const s of APP_SURFACES) {
            if (s === 'kwami') continue
            if (z.deepLinks.surfaces[s].isOpen()) z.deepLinks.surfaces[s].setOpen(false, '')
          }
          z.panelExpand.collapsePanel()
          return
        }
        if (surface === 'kwami') {
          // Closing Kwami = back to the chat tab; the panel stays.
          if (z.copilotPanel.copilotTab.value === 'kwami') z.copilotPanel.copilotTab.value = 'chat'
          return
        }
        z.deepLinks.surfaces[surface].setOpen(false, '')
        if (z.panelExpand.isPanelExpanded(surface)) z.panelExpand.collapsePanel()
      },

      goToScreen: async (workspaceId, screenId) => {
        if (workspaceId !== dashboards.activeWorkspaceId.value) dashboards.setActiveWorkspace(workspaceId)
        dashboards.setActive(screenId)
        await nextTick()
      },

      workspace: {
        create: (name, icon) => {
          const ws = dashboards.addWorkspace()
          dashboards.updateWorkspace(ws.id, icon ? { name, icon } : { name })
          const first = ws.dashboards[0]
          if (!first) throw new Error('The new workspace has no screen.')
          return { id: ws.id, name: ws.name, screenId: first.id }
        },
        rename: (id, name, icon) => {
          dashboards.updateWorkspace(id, icon ? { name, icon } : { name })
        },
        remove: (id) => {
          const before = dashboards.workspaces.value.length
          dashboards.removeWorkspace(id)
          if (dashboards.workspaces.value.length === before) throw new Error('That workspace could not be deleted.')
        }
      },

      screen: {
        create: (name, workspaceId) => {
          if (workspaceId && workspaceId !== dashboards.activeWorkspaceId.value) dashboards.setActiveWorkspace(workspaceId)
          const d = dashboards.addDashboard()
          if (name) dashboards.renameDashboard(d.id, name)
          return { id: d.id, name: name || d.name }
        },
        rename: (id, name) => dashboards.renameDashboard(id, name),
        close: async (id) => {
          const d = activateWorkspaceOf(id)
          if (dashboards.dashboards.value.length <= 1) throw new Error('It is the only screen of its workspace — it cannot be closed.')
          const ok = await c().screenClose.closeScreen(d, { assertCurrent })
          assertCurrent()
          if (!ok || findScreen(id)) throw new Error('The screen could not be closed (saving it to the library failed).')
        },
        duplicate: async (id) => {
          const src = activateWorkspaceOf(id)
          const ids = src.widgets.map((w) => w.id)
          const copy = dashboards.addDashboard()
          const name = `${src.name} copy`
          dashboards.renameDashboard(copy.id, name)
          // deployFromWidget copies each widget (versions, thread, icon) onto the
          // active screen — the new one.
          for (const wid of ids) await dashboards.deployFromWidget(wid)
          try {
            dashboards.tidyLayout(copy.id, { force: true })
          } catch { /* layout is a finish */ }
          return { id: copy.id, name }
        },
        moveToWorkspace: (id, workspaceId) => {
          const hit = findScreen(id)
          const target = dashboards.workspaces.value.find((w) => w.id === workspaceId)
          if (!hit || !target) throw new Error('That screen or workspace no longer exists.')
          if (hit.ws.dashboards.length <= 1) throw new Error('It is the only screen of its workspace — it cannot be moved out.')
          // Same shape as the undo history's restore: a whole-array write persists.
          const next = dashboards.workspaces.value.map((ws) => {
            if (ws.id === hit.ws.id) return { ...ws, dashboards: ws.dashboards.filter((d) => d.id !== id), activeDashboardId: ws.activeDashboardId === id ? (ws.dashboards.find((d) => d.id !== id)?.id ?? '') : ws.activeDashboardId }
            if (ws.id === workspaceId) return { ...ws, dashboards: [...ws.dashboards, hit.d] }
            return ws
          })
          dashboards.workspaces.value = next
        },
        setLock: (id, locked) => {
          const d = activateWorkspaceOf(id)
          if (!!d.locked !== locked) dashboards.toggleLock(id)
        },
        clear: async (id) => {
          const d = activateWorkspaceOf(id)
          if (d.locked) throw new Error('The screen is locked — unlock it first.')
          if (!await dashboards.clearWidgets(id, { assertCurrent })) throw new Error('The screen could not be cleared. Its widgets have been kept.')
          assertCurrent()
        },
        tidy: (id, style) => {
          activateWorkspaceOf(id)
          return dashboards.tidyLayout(id, { force: true, ...(style ? { style: style as never } : {}) })
        },
        setZoom: (id, zoom) => {
          const d = activateWorkspaceOf(id)
          dashboards.setCanvasZoom(zoom, id)
          return d.zoom ?? zoom
        },
        setScroll: (id, axes) => {
          assertCurrent()
          const d = activateWorkspaceOf(id)
          if (axes.x !== undefined && (d.allowXScroll !== false) !== axes.x) dashboards.toggleAllowXScroll(id)
          if (axes.y !== undefined && (d.allowYScroll !== false) !== axes.y) dashboards.toggleAllowYScroll(id)
        }
      },

      insertCanvasElement: (screenId, input) => {
        assertCurrent()
        const d = activateWorkspaceOf(screenId)
        if (d.locked) throw new Error('The screen is locked — unlock it first.')
        if (d.collabId && !c().collabScreens.canWrite(d.collabId)) throw new Error('This shared screen is read-only — ask its owner for edit access.')
        const id = dashboards.addBoardElement({ kind: input.kind, src: input.src }, screenId)
        if (!id) throw new Error('The element could not be inserted. Check the screen and its lock.')
        // Like palette insertion: a new annotation must be visible above occupied
        // canvas boxes. The style belongs to the insert's single undo snapshot.
        const above = input.above ?? (d.widgets.some(w => !w.hidden && !w.groupId) || !!d.groups?.length)
        dashboards.updateBoardElement(screenId, id, { ...canvasElementPatch(input), above }, { withSnapshot: false })
        const element = d.boardElements?.find(el => el.id === id)
        if (!element) throw new Error('The inserted element is no longer on that screen.')
        return { ...element }
      },

      widget: {
        view: async (hit, op, tab) => {
          opts.signal?.throwIfAborted()
          const z = c()
          const id = hit.widget.id
          const label = `"${hit.widget.title}"`
          const panelId=hit.widget.panelId
          if(panelId){
            const panel=z.customPanels.panels.value.find(item=>item.id===panelId && item.widgetId===id)
            if(!panel)throw new Error('That panel is no longer available.')
            if(op==='collapse')throw new Error('Panels currently support closing and restoring, but not a title-only strip. Use minimize to close this panel or expand to reopen it.')
            if(op==='collapse_to_tile' || op==='expand_from_tile')throw new Error('Panels do not support icon tiles. Use minimize to close this panel or expand to reopen it.')
            if(op==='open_builder' || op==='open_tab')throw new Error('Custom panels currently show their running widget; their canvas builder controls are not available inside the panel.')
            if(op==='minimize'){
              if(z.panelExpand.isPanelExpanded(panelId))z.panelExpand.collapsePanel()
              z.customPanels.setOpen(panelId,false)
              return `Closed the panel ${label}; its widget is retained.`
            }
            z.customPanels.setOpen(panelId,true)
            if(op==='fullscreen' || op==='maximize'){
              if(!z.panelExpand.isPanelExpanded(panelId))z.panelExpand.togglePanelExpanded(panelId)
              return `Opened the panel ${label} fullscreen.`
            }
            if(op==='restore' || op==='exit_fullscreen'){
              if(z.panelExpand.isPanelExpanded(panelId))z.panelExpand.collapsePanel()
              return `Restored the panel ${label} to its normal column.`
            }
            if(op==='refresh')z.rerender.rerender(id)
            return `Showing the panel ${label}.`
          }
          await showWidget(hit)
          opts.signal?.throwIfAborted()
          const dispatch = (a: WidgetAction) => {
            z.focus.focusedWidgetId.value = id
            z.focus.dispatchAction(a)
          }
          switch (op) {
            case 'focus':
              return `Showing ${label} on "${hit.screen.name}".`
            case 'maximize':
              if (overlayOf(id) === 'maximized') return `${label} is already maximized.`
              // From the widget's own fullscreen this switches it to maximized.
              dispatch('toggle-maximize')
              return `Maximized ${label}.`
            case 'restore': {
              const mode = overlayOf(id)
              if (!mode) return `${label} is already at its normal size.`
              dispatch(mode === 'fullscreen' ? 'toggle-fullscreen' : 'toggle-maximize')
              return `Restored ${label} to its normal size.`
            }
            case 'fullscreen':
              if (overlayOf(id) !== 'fullscreen') dispatch('toggle-fullscreen')
              return `Opened ${label} fullscreen.`
            case 'exit_fullscreen':
              if (overlayOf(id) === 'fullscreen') dispatch('toggle-fullscreen')
              return `Exited fullscreen for ${label}.`
            case 'collapse':
            case 'expand': {
              const collapsed = !!findWidget(id)?.d.widgets.find(widget => widget.id === id)?.collapsed
              if (collapsed !== (op === 'collapse')) dispatch('toggle-collapse')
              return `${op === 'collapse' ? 'Collapsed to title' : 'Expanded'} ${label}.`
            }
            case 'collapse_to_tile':
            case 'expand_from_tile': {
              // Read the live widget after mounting: the resolved tree may be stale,
              // and a lock can change while its workspace is being brought up.
              const live = findWidget(id)
              if (!live) throw new Error('That widget no longer exists.')
              if (live.d.locked || live.locked) throw new Error('The widget or its screen is locked — unlock it first.')
              const tiled = op === 'collapse_to_tile'
              const widget = live.d.widgets.find(item => item.id === id)!
              if (!!widget.tiled === tiled) return `${label} is already ${tiled ? 'collapsed to a tile' : 'expanded from its tile'}.`
              dispatch('toggle-tile')
              await nextTick()
              // A missing handler or an unavailable canvas must not report success.
              const applied = findWidget(id)?.d.widgets.find(item => item.id === id)
              if (!applied || !!applied.tiled !== tiled) {
                throw new Error(`Could not ${tiled ? 'collapse the widget to a tile' : 'expand the widget from its tile'}. Open its screen and try again.`)
              }
              return tiled ? `Collapsed ${label} to a tile.` : `Expanded ${label} from its tile to its previous size.`
            }
            case 'minimize':
              dispatch('minimize')
              return `Minimized ${label}.`
            case 'open_builder':
              z.editorTab.set(id, 'prompt')
              z.view.set(id, 'prompt')
              return `Opened the builder chat of ${label}.`
            case 'open_tab':
              z.editorTab.set(id, (tab ?? 'prompt') as WidgetEditorTab)
              z.view.set(id, 'prompt')
              return `Opened the ${tab ?? 'prompt'} tab of ${label}.`
            case 'show_ui':
              z.view.set(id, 'ui')
              return `Back to the running ${label}.`
            case 'refresh':
              z.rerender.rerender(id)
              return `Reloaded ${label}.`
          }
          return `Nothing to do for ${label}.`
        },
        rename: (id, title) => {
          const hit = findWidget(id)
          if (!hit) throw new Error('That widget no longer exists.')
          activateWorkspaceOf(hit.d.id)
          if (hit.d.locked) throw new Error('The screen is locked — unlock it first.')
          dashboards.updateWidget(hit.d.id, id, { title })
        },
        close: async (id) => {
          const hit = findWidget(id)
          if (!hit) throw new Error('That widget no longer exists.')
          activateWorkspaceOf(hit.d.id)
          if (hit.d.locked) throw new Error('The screen is locked — unlock it first.')
          if (!await dashboards.removeWidget(hit.d.id, id, { assertCurrent })) throw new Error('The widget could not be closed. Its data and position have been kept.')
          assertCurrent()
        },
        duplicate: async (id) => {
          const hit = findWidget(id)
          if (!hit) throw new Error('That widget no longer exists.')
          activateWorkspaceOf(hit.d.id)
          dashboards.setActive(hit.d.id)
          const before = new Set(hit.d.widgets.map((w) => w.id))
          await dashboards.deployFromWidget(id)
          const after = findScreen(hit.d.id)?.d.widgets ?? []
          return after.find((w) => !before.has(w.id))?.id
        },
        moveToScreen: (id, screenId) => {
          const moved = dashboards.moveWidgetToScreen(id, screenId)
          if (!moved) throw new Error('The widget could not be moved (is either screen locked?).')
        },
        resize: (id, preset) => {
          const z=c()
          const panel=z.customPanels.panels.value.find(item=>item.widgetId===id)
          if(panel){
            const widths=new Map<string,number>([['hero',960],['wide',720],['tall',320],['card',380],['phone',320]])
            const width=widths.get(preset)
            if(width===undefined)throw new Error('Unknown panel size preset.')
            if(z.panelExpand.isPanelExpanded(panel.id))z.panelExpand.collapsePanel()
            z.panelBehavior.setWidth(panel.id,width)
            z.customPanels.setOpen(panel.id,true)
            return
          }
          const hit = findWidget(id)
          if (!hit) throw new Error('That widget no longer exists.')
          activateWorkspaceOf(hit.d.id)
          const ok = dashboards.reshapeWidgetToPreset(hit.d.id, id, preset as never)
          if (!ok) throw new Error('The widget could not be resized (is the screen locked?).')
        },
        setLock: (id, locked) => {
          const hit = findWidget(id)
          if (!hit) throw new Error('That widget no longer exists.')
          activateWorkspaceOf(hit.d.id)
          if (hit.d.locked) throw new Error('The whole screen is locked — unlock the screen instead.')
          if (hit.locked !== locked) dashboards.toggleWidgetLock(hit.d.id, id)
        },
        setHidden: (id, hidden) => {
          const hit = findWidget(id)
          if (!hit) throw new Error('That widget no longer exists.')
          activateWorkspaceOf(hit.d.id)
          if (hit.hidden !== hidden) dashboards.toggleWidgetHidden(hit.d.id, id)
        },
        saveToLibrary: async (id) => {
          const hit = findWidget(id)
          if (!hit) throw new Error('That widget no longer exists.')
          const entry = await c().library.saveWidgetToLibrary(id, hit.title)
          if (!entry) throw new Error('The widget has nothing to save yet.')
        },
        backend: async (id, op) => {
          const rec = await getWidgetRecord(id)
          const lineage = rec?.lineage?.id
          if (!lineage) return 'This widget has no backend.'
          const app = inCtx(() => useWidgetApp(() => id, () => lineage, { live: false }))
          await app.load()
          if (op === 'deploy') return (await app.deploy()) ? 'Deployed the backend.' : `The deploy did not go through${app.error.value ? `: ${app.error.value}` : '.'}`
          if (!app.deploymentId.value) return 'The backend is not deployed.'
          const ok = await app.pause(op === 'pause')
          return ok ? (op === 'pause' ? 'Paused the backend.' : 'Resumed the backend.') : `That did not go through${app.error.value ? `: ${app.error.value}` : '.'}`
        }
      },

      recorder: () => {
        const control = recorderControl()
        if (!control) return null
        // The browser's screen picker needs a click from a moment ago. If that moment has
        // passed (a slow claim, a stale card), say so instead of opening a picker that fails.
        return {
          ...control,
          start: async () => {
            const ua = (typeof navigator !== 'undefined' ? navigator : undefined)?.userActivation
            if (ua && !ua.isActive) throw new Error('The browser needs a direct click to start a screen recording and it has been too long since the tap. Ask the user to press Record in the toolbar\'s capture menu, or to try again.')
            // The confirmation card is still fading out (and, while it does, shows its generic
            // "Confirm order" copy). Let it finish so the first seconds of the take are the
            // app, not a dialog. Bounded, and well inside the click's activation window.
            if (typeof document !== 'undefined') {
              for (let i = 0; i < 24 && document.querySelector('[role="dialog"]'); i++) await new Promise((r) => setTimeout(r, 50))
            }
            await control.start()
          }
        }
      },

      web: {
        handle: (widgetId) => {
          const h = cloudBrowserFor(widgetId)
          return h ? { sessionId: h.sessionId, open: h.open, lastError: h.lastError } : null
        },
        drive: async (widgetId, sessionId, action) => {
          const h = cloudBrowserFor(widgetId)
          // Driving it is using it: the idle pause must not pull the browser away mid-task.
          h?.touch()
          const res = await fetch('/api/embeds/web/drive', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            // The widget's own tab: a browser may hold several (a link's new tab is a widget).
            body: JSON.stringify({ sessionId, action, ...(h?.pageId() ? { pageId: h.pageId() } : {}), ...(h?.keyBody() ?? {}) }),
            signal: opts.signal
          })
          if (!res.ok) {
            const data = await res.json().catch(() => null) as { statusMessage?: string, message?: string } | null
            throw new Error(data?.statusMessage || data?.message || res.statusText || `HTTP ${res.status}`)
          }
          return await res.json()
        },
        addSite: (url, title) => dashboards.addSiteWidget({ url, title }),
        allowed: () => c().webAccess.allows('remoteBrowser')
      },

      phone: phoneDeps(),

      content: {
        addFile: async (blob, name) => {
          const d = dashboards.activeDashboard.value
          if (!d || d.locked) return null
          const pointer = await putAsset(blob, { name })
          const tree = fileWidgetTree(pointer)
          if (!(await dashboards.addFileWidget({ tree }, d.id))) return null
          // addFileWidget pushes the new box last.
          return { widgetId: d.widgets[d.widgets.length - 1]?.id ?? null, title: tree.title }
        },
        download: (url) => downloadMedia(url, { signal: opts.signal }),
        publish: async (blob, name) => {
          const userId = c().auth.userId.value
          if (!userId) throw new Error('Sign in to add pictures and videos to the canvas.')
          return c().imageUpload.uploadDashboardImage(new File([blob], name, { type: blob.type }), userId)
        },
        addSite: (url, title) => dashboards.addSiteWidget({ url, title }),
        webEmbedAllowed: () => c().webAccess.allows('insert'),
        readSheet: async (widgetId) => {
          const record = await getWidgetRecord(widgetId)
          const version = record?.versions.find((v) => v.id === record.activeVersionId) ?? null
          const hit = assetFiles(versionFiles(version)).find((a) => a.pointer.kind === 'excel')
          if (!hit) return null
          return { bytes: await assetBytes(hit.pointer), name: hit.pointer.name, path: hit.path, ext: hit.pointer.ext }
        },
        replaceFile: async (widgetId, path, blob, name) => {
          const pointer = await putAsset(blob, { name })
          const res = await commitAssetChange(widgetId, { put: [{ path, pointer }] })
          return res.error
        }
      },

      canvas: {
        boxes: () => {
          const d = dashboards.activeDashboard.value
          return d ? screenBoxes(d) : []
        },
        arrange: (plan) => {
          const d = dashboards.activeDashboard.value
          if (!d || d.locked) return null
          return dashboards.applyArrangeMoves(plan.moves, d.id)
        }
      },

      elements: {
        list: () => dashboards.activeDashboard.value?.boardElements ?? [],
        // The canvas the screen on display measured (what fractions are relative to);
        // the window only before the first measurement.
        canvas: () => {
          const m = dashboards.canvasSize.value
          if (m.w && m.h) return m
          return import.meta.client ? { w: window.innerWidth, h: Math.max(200, window.innerHeight - 40) } : { w: 1280, h: 720 }
        },
        apply: (plan) => dashboards.applyBoardPlan(plan),
        others: () => {
          const d = dashboards.activeDashboard.value
          return d ? screenBoxes(d).filter((b) => b.kind !== 'element') : []
        },
        focus: (ids) => {
          const d = dashboards.activeDashboard.value
          return d ? focusCanvas(d.id, ids) : false
        },
        present: (ids) => {
          const d = dashboards.activeDashboard.value
          return d ? presentCanvas(d.id, ids) : false
        }
      },

      look: async (widgetIds) => {
        const z = c()
        const all = tree()
        let targets: Array<ScreenHit & { widget: AppTreeWidget }>
        if (widgetIds?.length) {
          targets = []
          for (const ws of all.workspaces) {
            ws.screens.forEach((s, i) => {
              for (const w of s.widgets ?? []) if (widgetIds.includes(w.id)) targets.push({ workspace: ws, screen: s, index: i + 1, widget: w })
            })
          }
        } else {
          const d = dashboards.activeDashboard.value
          const ws = all.workspaces.find((w) => w.id === all.activeWorkspaceId)
          const s = ws?.screens.find((x) => x.id === all.activeScreenId)
          const visible = (d?.widgets ?? [])
            .filter((w) => !w.hidden && !w.groupId)
            .sort((a, b) => (a.fy - b.fy) || (a.fx - b.fx))
            .slice(0, LOOK_MAX_WIDGETS)
          targets = ws && s ? visible.map((w) => ({ workspace: ws, screen: s, index: ws.screens.indexOf(s) + 1, widget: { id: w.id, title: w.title } })) : []
        }
        const hidden = typeof document !== 'undefined' && document.visibilityState !== 'visible'
        const images: AppToolImage[] = []
        const parts: string[] = []
        // The whole screen asked for and it has a board: one picture of everything on it
        // (notes, shapes, arrows, cards — and the widgets among them), framed at once, plus
        // the element list and whatever sits on top of something else.
        const board = !widgetIds?.length ? dashboards.activeDashboard.value : undefined
        const els = board?.boardElements ?? []
        if (board && els.length) {
          let seen = ''
          if (hidden) seen = '(The app tab is in the background, so no picture of the board could be taken.)'
          else {
            const shot = await captureBoard(board.id)
            const img = shot ? await toModelImage(shot.toDataURL('image/jpeg', 0.85)) : null
            if (img) {
              images.push(img)
              seen = `(Picture ${images.length} shows the whole board.)`
            } else seen = '(The board could not be photographed — the screen is not on display, or it is a phone layout.)'
          }
          const clash = overlappingElements(els)
          const overlaps = clash.length
            ? `\nOverlapping boxes (move one of each pair with canvas_elements update x/y): ${clash.slice(0, 20).map(([a, b]) => `${a}↔${b}`).join(', ')}${clash.length > 20 ? ` … ${clash.length - 20} more` : ''}`
            : ''
          parts.push(`## Board — ${board.name}\n${seen}${overlaps}\n${describeElements(els)}`)
        }
        if (!targets.length && !parts.length) return { text: 'There is nothing on this screen to look at.', images: [] }
        targets = targets.slice(0, LOOK_MAX_WIDGETS)

        if (widgetIds?.length && !hidden) await showWidget(targets[0]!)
        for (const hit of targets) {
          const [state, record] = await Promise.all([
            getWidgetState(hit.widget.id).catch(() => undefined),
            getWidgetRecord(hit.widget.id).catch(() => undefined)
          ])
          const version = record?.versions.find((v) => v.id === record.activeVersionId) ?? record?.versions.at(-1) ?? null
          let readout = formatWidgetReadout({ widgetId: hit.widget.id, title: hit.widget.title, version, versionCount: record?.versions.length, state, offset: 0 })
          if (readout.length > LOOK_READOUT_CHARS) readout = `${readout.slice(0, LOOK_READOUT_CHARS)}… (read_widget has the rest of the source)`
          let seen = ''
          if (hidden) {
            seen = '(The app tab is in the background, so no picture could be taken.)'
          } else if (await waitFor(() => z.capture.isCapturable(hit.widget.id), 5000)) {
            try {
              const shot = await z.capture.snapshotWidget({ id: hit.widget.id })
              const img = await toModelImage(shot.dataUrl)
              if (img) {
                images.push(img)
                seen = `(Picture ${images.length} shows "${hit.widget.title}".)`
              } else {
                seen = '(The picture was too large to send.)'
              }
            } catch {
              seen = '(The picture could not be taken.)'
            }
          } else {
            seen = '(The widget is not running on screen, so no picture was taken.)'
          }
          parts.push(`## ${hit.widget.title} — ${hit.workspace.name} › ${hit.screen.name}\n${seen}\n${readout}`)
        }
        return { text: parts.join('\n\n'), images }
      },

      widgetRuntime: (widgetId, action, input) => requestWidgetAction(widgetId,action,input,opts.signal),
      readWidgetData: async (widgetId, o) => {
        const rec = await getWidgetRecord(widgetId)
        if (!rec) return 'That widget has no record.'
        const version = rec.versions.find((v) => v.id === rec.activeVersionId) ?? rec.versions.at(-1) ?? null
        const manifest = (() => {
          const v = appManifestOf(versionFiles(version))
          return v?.ok ? v.manifest : null
        })()
        const lineage = rec.lineage?.id
        if (!manifest || !lineage) return 'This widget has no backend data store.'
        const app = inCtx(() => useWidgetApp(() => widgetId, () => lineage, { live: false }))
        await app.load()
        if (!app.deploymentId.value) return 'The widget\'s backend is not deployed, so it holds no data yet.'
        const data = inCtx(() => useWidgetAppData(() => app.deploymentId.value, () => manifest, () => lineage))
        const tables = data.collections.value
        if (!o.table) {
          await data.loadCounts()
          if (!tables.length) return 'The backend declares no tables.'
          return `Tables: ${tables.map((tb) => `${tb.name} (${data.counts.value[tb.name] ?? '?'} rows; fields: ${Object.keys(tb.schema).join(', ') || 'free-form'})`).join('; ')}`
        }
        const table = tables.find((tb) => tb.name === o.table) ?? tables.find((tb) => tb.name.toLowerCase() === o.table!.toLowerCase())
        if (!table) return `No table "${o.table}". Tables: ${tables.map((tb) => tb.name).join(', ') || 'none'}.`
        const { rows, total } = await data.query({ collection: table.name, sort: o.sort ? { field: o.sort, dir: 'desc' } : null, page: 0, pageSize: o.limit })
        const body = JSON.stringify(rows.map((r) => ({ id: r.id, ...r.data, created_at: r.created_at })))
        return `${rows.length} of ${total} row(s) from ${table.name}:\n${body.length > 12_000 ? `${body.slice(0, 12_000)}… (truncated)` : body}`
      },

      applySettings: async (patch: AppSettingsPatch) => {
        const z = c()
        const done: string[] = []
        if (patch.mode) {
          z.appearance.setMode(patch.mode)
          done.push(`mode ${patch.mode}`)
        }
        if (patch.theme) {
          const user = matchByName(patch.theme, z.appearance.userThemes.value, (th) => th.name, (th) => th.id).hits
          if (user.length === 1) {
            z.appearance.applyUserTheme(user[0]!.id)
            done.push(`theme "${user[0]!.name}"`)
          } else {
            const preset = matchByName(patch.theme, PRESETS, (p) => p.label, (p) => p.id).hits
            if (preset.length !== 1) {
              const names = [...z.appearance.userThemes.value.map((th) => th.name), ...PRESETS.map((p) => p.label)]
              throw new Error(`No single theme matches "${patch.theme}". Themes: ${names.join(', ')}.`)
            }
            // A preset is a look, not a mode (ThemeList.applyPresetRow): keep the mode.
            const next = applyPreset(preset[0]!.id)
            next.mode = z.appearance.prefs.value.mode
            z.appearance.prefs.value = next
            done.push(`theme "${preset[0]!.label}"`)
          }
        }
        if (patch.language) {
          const code = patch.language.slice(0, 2).toLowerCase()
          if (!(APP_LOCALES as readonly string[]).includes(code)) throw new Error(`The app speaks ${APP_LOCALES.join(', ')} — not "${patch.language}".`)
          await (nuxtApp.$i18n as unknown as { setLocale: (c: string) => Promise<void> }).setLocale(code)
          done.push(`language ${code}`)
        }
        if (patch.uiZoom) {
          if (patch.uiZoom === 'in') z.uiZoom.zoomIn()
          else if (patch.uiZoom === 'out') z.uiZoom.zoomOut()
          else z.uiZoom.resetZoom()
          done.push(`interface zoom ${patch.uiZoom}`)
        }
        if (patch.headerAutohide !== undefined) {
          z.header.setAutoHide(patch.headerAutohide)
          done.push(`header autohide ${patch.headerAutohide ? 'on' : 'off'}`)
        }
        if (patch.railVisible !== undefined) {
          z.rail.railOpen.value = patch.railVisible
          done.push(`workspace rail ${patch.railVisible ? 'shown' : 'hidden'}`)
        }
        if (patch.railAutohide !== undefined) {
          z.rail.railAutoHide.value = patch.railAutohide
          done.push(`workspace rail autohide ${patch.railAutohide ? 'on' : 'off'}`)
        }
        if (patch.toolbarVisible !== undefined) {
          z.toolbar.trayVisible.value = patch.toolbarVisible
          done.push(`toolbar ${patch.toolbarVisible ? 'shown' : 'hidden'}`)
        }
        if (patch.dockVisible !== undefined) {
          z.dock.dockVisible.value = patch.dockVisible
          done.push(`dock ${patch.dockVisible ? 'shown' : 'hidden'}`)
        }
        if (patch.webSearch !== undefined || patch.trading !== undefined) {
          const prefs = z.copilotPrefs.prefs
          prefs.value = {
            ...prefs.value,
            ...(patch.webSearch !== undefined ? { webSearch: patch.webSearch } : {}),
            ...(patch.trading !== undefined ? { tradingEnabled: patch.trading } : {})
          }
          if (patch.webSearch !== undefined) done.push(`web search ${patch.webSearch ? 'on' : 'off'}`)
          if (patch.trading !== undefined) done.push(`trading tools ${patch.trading ? 'on' : 'off'}`)
        }
        if (patch.reasoning) {
          z.copilotPrefs.setReasoning(patch.reasoning as CopilotReasoningLevel)
          done.push(`reasoning ${patch.reasoning}`)
        }
        return done.length ? `Set ${done.join('; ')}.` : 'Nothing changed.'
      },

      revertLastChange: async () => {
        const cp = _checkpoints.get(conversationKey)
        if (!cp) return 'There is no Copilot change to revert yet in this conversation.'
        const now = JSON.stringify(dashboards.workspaces.value)
        if (now !== cp.after) {
          return 'The layout has changed since the last Copilot turn (by hand or another device), so it was not reverted — undoing now could drop those changes. Use the app\'s Undo instead.'
        }
        const before = JSON.parse(cp.before) as Workspace[]
        // Widgets the turn closed live in the recycle bin; bring their records back
        // before the boxes reappear (the undo history does the same).
        await c().recycle.restoreMissingRecords({ workspaces: before } as never)
        dashboards.workspaces.value = before
        _checkpoints.delete(conversationKey)
        await nextTick()
        return `Reverted the layout to how it was before the last Copilot turn. ${formatWhere(snapshot())}`
      },

      findPeople,

      messages: {
        conversations: async (limit) => {
          const z = c()
          await z.conversations.load()
          const rows = z.conversations.conversations.value.slice(0, limit)
          if (!rows.length) return 'No conversations yet.'
          return rows.map((cv) => `- ${handle(cv.peer)}: ${cv.lastMessageMine ? 'You: ' : ''}${(cv.lastMessageBody ?? '').slice(0, 160)} (${ago(cv.lastMessageAt)})`).join('\n')
        },
        read: async (peer, limit) => {
          const m = inCtx(() => useCommunityMessages())
          await m.loadFor(peer.id)
          if (m.error.value) throw new Error(m.error.value)
          const rows = m.messages.value.filter((x) => !x.deleted_at).slice(-limit)
          if (!rows.length) return `No messages with @${peer.username} yet.`
          return rows.map((x) => `${x.sender_id === peer.id ? `@${peer.username}` : 'You'} (${ago(x.created_at)}): ${x.body}`).join('\n')
        },
        send: async (peer, text) => {
          const m = inCtx(() => useCommunityMessages())
          await m.loadFor(peer.id)
          const res = await m.send(text)
          if (res.error) throw new Error(`The message was not sent: ${res.error}`)
        },
        open: (peer) => {
          c().messagesPopup.openMessagesWith({ id: peer.id, username: peer.username, display_name: peer.displayName ?? null, avatar_url: null })
        },
        groups: async () => {
          const z = c()
          await z.dmGroups.load()
          return z.dmGroups.groups.value.map((g) => ({ id: g.id, title: g.title }))
        },
        readGroup: async (id, limit) => {
          const chat = inCtx(() => useDmGroupChat(id))
          await chat.load()
          const rows = chat.messages.value.filter((x) => !x.deletedAt).slice(-limit)
          if (!rows.length) return 'No messages in this group yet.'
          return rows.map((x) => `${x.sender?.username ? `@${x.sender.username}` : 'Someone'} (${ago(x.createdAt)}): ${x.body}`).join('\n')
        },
        sendGroup: async (id, text) => {
          const chat = inCtx(() => useDmGroupChat(id))
          const res = await chat.send(text)
          if (res.error) throw new Error(`The message was not sent: ${res.error}`)
        },
        openGroup: (id) => c().messagesPopup.openMessagesWithGroup(id)
      },

      notifications: {
        list: async (source: NotificationSource, unreadOnly, limit) => {
          const z = c()
          if (source === 'notices') {
            await z.notices.load()
            const since = z.notices.lastSeen.value
            const rows = z.notices.entries.value.filter((e) => !unreadOnly || e.at > since).slice(0, limit)
            if (!rows.length) return unreadOnly ? 'No new notices.' : 'No notices yet.'
            return rows.map((e) => `- [${e.kind}] ${e.title}${e.description ? ` — ${e.description}` : ''} (${ago(e.at)})`).join('\n')
          }
          if (!z.notifications.items.value.length) await z.notifications.load()
          const answerable = ANSWERABLE_NOTIFICATION_TYPES as readonly string[]
          const rows = z.notifications.items.value
            .filter((n) => source !== 'inbox' || answerable.includes(n.type))
            .filter((n) => !unreadOnly || !n.read)
            .slice(0, limit)
          if (!rows.length) return unreadOnly ? 'No unread notifications.' : 'No notifications yet.'
          return rows.map((n) => `- ${n.actor ? handle(n.actor) : 'Someone'} ${NOTIFICATION_VERB[n.type] ?? n.type} (${ago(n.created_at)})${n.read ? '' : ' — unread'}`).join('\n')
        },
        markRead: async (source) => {
          const z = c()
          if (source === 'notices') {
            z.notices.markSeen()
            return 'Marked the notices as seen.'
          }
          const unread = z.notifications.unreadCount.value
          await z.notifications.markAllRead()
          return unread ? `Marked ${unread} notification(s) as read.` : 'Everything was already read.'
        },
        open: (source) => {
          const z = c()
          if (source === 'social') z.notificationsPopup.openNotifications()
          else if (source === 'inbox') z.account.openInboxSection('inbox')
          else z.account.openInboxSection('notices')
        }
      },

      communityPost: async (text, widgetId) => {
        _compose ??= inCtx(() => useCommunityCompose())
        let artifact: PostArtifact | null = null
        if (widgetId) {
          const rec = await getWidgetRecord(widgetId)
          if (!rec?.versions.length) throw new Error('That widget has nothing built to attach yet.')
          artifact = {
            kind: 'widget',
            title: findWidget(widgetId)?.title ?? 'Widget',
            versions: rec.versions,
            activeVersionId: rec.activeVersionId
          } as PostArtifact
        }
        const res = await _compose.publishDirect({ body: text, artifact })
        if (res.error) throw new Error(`The post was not published: ${res.error}`)
        return artifact ? 'Posted to the community with the widget attached.' : 'Posted to the community.'
      },

      marketplace: {
        search: async (query, kind, limit) => {
          const rows = await c().marketplaceAssets.browse({ query, kind: kind as never, limit })
          if (!rows.length) return `No listings found${query ? ` for "${query}"` : ''}.`
          return rows.map((a) => `- ${a.assetId}: "${a.title}" (${a.kind}) by @${a.authorUsername ?? 'unknown'} · ${a.installCount} installs · ${a.priceUsdc > 0 ? `${a.priceUsdc} USDC` : 'free'}${a.description ? ` — ${a.description.slice(0, 140)}` : ''}`).join('\n')
        },
        open: (assetId) => c().marketplacePanel.openMarketItem(assetId),
        install: async (assetId, target) => {
          const z = c()
          const res = await z.assetInstall.installOrPrice(assetId, target)
          if (res.payment) {
            z.marketplacePanel.openMarketItem(assetId)
            return 'That listing is paid — it is open on screen; buying it needs the wallet there.'
          }
          if (!res.kind) throw new Error('The listing could not be installed.')
          return `Installed the ${res.kind} ${target === 'canvas' ? 'on the screen' : 'into the library'}.`
        }
      },

      library: {
        list: async (query, limit) => {
          const z = c()
          await z.library.loadLibrary()
          let rows = z.library.library.value
          if (query) {
            const q = query.toLowerCase()
            rows = rows.filter((e) => e.title.toLowerCase().includes(q))
          }
          if (!rows.length) return query ? `Nothing in the library matches "${query}".` : 'The library is empty.'
          return rows.slice(0, limit).map((e) => `- ${e.id}: "${e.title}" (${e.versions.length} version(s), saved ${ago(e.updatedAt)})`).join('\n')
        },
        deploy: async (ref) => {
          const z = c()
          await z.library.loadLibrary()
          const { hits } = matchByName(ref, z.library.library.value, (e) => e.title, (e) => e.id)
          if (hits.length !== 1) {
            throw new Error(hits.length ? `Several library entries match "${ref}": ${hits.slice(0, 6).map((e) => `"${e.title}"`).join(', ')}.` : `Nothing in the library is called "${ref}".`)
          }
          await dashboards.deployFromLibrary(hits[0]!)
          return `Put "${hits[0]!.title}" on the active screen.`
        },
        save: async (widgetId) => {
          const hit = findWidget(widgetId)
          if (!hit) throw new Error('That widget no longer exists.')
          const entry = await c().library.saveWidgetToLibrary(widgetId, hit.title)
          if (!entry) throw new Error('The widget has nothing to save yet.')
          return `Saved "${hit.title}" to the library.`
        }
      },

      confirm: async (req: AppConfirmRequest) => {
        assertCurrent()
        // A pending yes belongs to this account and this turn. Withdraw it as soon
        // as either changes, so a later click/voice answer cannot revive the action.
        const controller = new AbortController()
        const abort = () => controller.abort()
        opts.signal?.addEventListener('abort', abort, { once: true })
        const stop = watch(auth.userId, id => { if (id !== ownerId) abort() }, { flush: 'sync' })
        try {
          const decision = await c().orderConfirm.requestOrderDecision(
            {
              kind: 'copilotAction',
              title: t(`copilot.confirm.${req.action}`, req.args),
              detail: req.detail,
              editable: req.editable,
              danger: req.danger,
              origin: 'copilot',
              // A step the browser only allows right after a click can't be answered by voice.
              voiceConfirmable: req.clickOnly !== true
            },
            { signal: controller.signal }
          )
          if (controller.signal.aborted || auth.userId.value !== ownerId) return false
          assertCurrent()
          return decision
        } finally {
          stop()
          opts.signal?.removeEventListener('abort', abort)
        }
      }
    }
  }

  return { buildAppDeps, snapshot }
}

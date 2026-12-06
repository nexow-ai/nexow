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
//
// The deps are built in parts, one per area, under ~/copilot/appDeps/ (screens, widgets,
// phone, canvas, social); each gets the shared helpers below as an AppDepsContext.

import { getCurrentScope, nextTick, watch } from 'vue'
import { getWidgetRecord } from '~/widgets/db'
import { formatAppState, formatWhere, type AppStateSnapshot } from '~/copilot/appStateSummary'
import { APP_SURFACES, coarsePlace, matchByName, type AppSurface, type AppTree, type AppTreeWidget, type ScreenHit } from '~/copilot/appActions'
import type { AppConfirmRequest, AppSettingsPatch, CopilotAppDeps } from '~/copilot/copilotAppTools'
import type { CopilotReasoningLevel } from '~/copilot/copilotContract'
import { useDashboards } from '~/composables/widgets/useDashboards'
import { useCommunityCompose } from '~/composables/community/useCommunityCompose'
import { PRESETS, applyPreset } from '~/utils/appearance/appearancePresets'
import type { PostArtifact } from '~/types/profileFeed'
import type { Dashboard, Workspace } from '~/widgets/dashboards/types'
import { recorderControl } from '~/capture/recorderControl'
import { createAppComposables, type AppComposables, type AppDepsContext } from '~/copilot/appDeps/context'
import { boxMounted, waitFor } from '~/copilot/appDeps/helpers'
import { screenDeps } from '~/copilot/appDeps/screens'
import { widgetDeps } from '~/copilot/appDeps/widgets'
import { phoneDeps } from '~/copilot/appDeps/phone'
import { canvasDeps } from '~/copilot/appDeps/canvas'
import { socialDeps } from '~/copilot/appDeps/social'

/** The interface languages the app ships (nuxt.config i18n.locales). */
export const APP_LOCALES = ['en', 'es', 'pt', 'fr', 'de', 'zh', 'ja'] as const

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

// ───────────────────────── the deps ─────────────────────────

export function useCopilotAppDeps() {
  const nuxtApp = useNuxtApp()
  const dashboards = useDashboards()
  const ownerScope = getCurrentScope()

  // Where revert reads and restores — set once a deps instance exists.
  _readLayout = () => JSON.stringify(dashboards.workspaces.value)

  let lazy: AppComposables | null = null

  /** The composables, created once inside the Nuxt context. */
  function c(): AppComposables {
    // runWithContext is typed `R | Promise<Awaited<R>>` for async callers; a sync factory's
    // value comes back as-is, so the cast only narrows the type.
    lazy ??= nuxtApp.runWithContext(() => createAppComposables(ownerScope)) as AppComposables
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

  function buildAppDeps(opts: { signal?: AbortSignal, conversationId?: string } = {}): CopilotAppDeps {
    const conversationKey = opts.conversationId ?? ''
    const auth = c().auth
    const ownerId = auth.userId.value
    const ownerEpoch = c().accountEpoch()
    function assertCurrent() {
      opts.signal?.throwIfAborted()
      if (auth.userId.value !== ownerId || c().accountEpoch() !== ownerEpoch) throw new Error('The account changed — this action was cancelled. Start a new request for the current account.')
    }
    const x: AppDepsContext = {
      nuxtApp, dashboards, c, inCtx, t, findScreen, findWidget, activateWorkspaceOf,
      tree, snapshot, showWidget, overlayOf, surfaceKey, assertCurrent, conversationKey, opts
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

      ...screenDeps(x),
      ...widgetDeps(x),
      phone: phoneDeps(x),
      ...canvasDeps(x),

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

      ...socialDeps(x),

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

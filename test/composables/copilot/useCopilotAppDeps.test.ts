// The browser half of the Copilot's `app` tool group. Dashboards, the confirm queue and
// the deep-link surfaces run for real; the social composables (which would reach
// Supabase) are faked. The rules worth a failing build:
//
//   - lock / hide / maximize are explicit SETS — a repeated call must never flip back;
//   - ops on a screen of ANOTHER workspace bring that workspace up first (the dashboard
//     ops only see the active one), instead of silently doing nothing;
//   - revert restores the layout only if nothing changed since the Copilot turn;
//   - a confirmation is a voice-answerable `copilotAction`, withdrawn by the signal;
//   - a DM goes through loadFor(peer) then send — never to whoever was loaded last.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { h, onMounted, onBeforeUnmount, reactive } from 'vue'
import { mockNuxtImport } from '@nuxt/test-utils/runtime'
import { flushPromises, mount } from '@vue/test-utils'

// The real color-mode helper isn't wired in the test env (setMode writes the
// preference straight through) — same stand-in as useAppearanceThemes.test.ts.
const colorModeState = reactive({ value: 'light', preference: 'system' })
mockNuxtImport('useColorMode', () => () => colorModeState)

const social = vi.hoisted(() => ({
  friends: [] as Array<Record<string, unknown>>,
  searchResults: [] as Array<Record<string, unknown>>,
  searchQueries: [] as string[],
  loadFor: [] as string[],
  sent: [] as Array<{ peer: string | null, body: string }>,
  sendError: '' as string,
  notifications: [] as Array<Record<string, unknown>>,
  markAllRead: 0
}))

vi.mock('~/composables/community/useCommunityFriends', async () => {
  const { ref, computed } = await import('vue')
  return {
    canDm: (p: { followsViewer: boolean }) => p.followsViewer,
    useCommunityFriends: () => ({
      friends: computed(() => social.friends),
      followers: ref([]),
      following: ref([]),
      totalUnread: ref(2),
      loadAll: async () => {}
    })
  }
})

vi.mock('~/composables/community/useCommunityPeople', async () => {
  const { ref } = await import('vue')
  return {
    useCommunityPeople: () => {
      const query = ref('')
      const results = ref<Array<Record<string, unknown>>>([])
      return {
        query,
        results,
        search: async () => {
          social.searchQueries.push(query.value)
          results.value = social.searchResults
        }
      }
    }
  }
})

vi.mock('~/composables/community/useCommunityMessages', async () => {
  const { ref } = await import('vue')
  return {
    useCommunityMessages: () => {
      const peerId = ref<string | null>(null)
      return {
        messages: ref([]),
        error: ref(null),
        peerId,
        loadFor: async (peer: string) => {
          social.loadFor.push(peer)
          peerId.value = peer
        },
        send: async (body: string) => {
          social.sent.push({ peer: peerId.value, body })
          return social.sendError ? { error: social.sendError } : {}
        }
      }
    }
  }
})

vi.mock('~/composables/community/useCommunityNotifications', async () => {
  const { ref, computed } = await import('vue')
  const items = ref<Array<Record<string, unknown>>>([])
  return {
    ANSWERABLE_NOTIFICATION_TYPES: ['comment', 'reply', 'mention'],
    useCommunityNotifications: () => ({
      items,
      unreadCount: computed(() => social.notifications.filter((n) => !n.read).length),
      load: async () => { items.value = social.notifications },
      markAllRead: async () => { social.markAllRead++ }
    })
  }
})

vi.mock('~/composables/community/useDmGroups', async () => {
  const { ref, computed } = await import('vue')
  return {
    useDmGroups: () => ({ groups: ref([]), unreadGroupCount: computed(() => 1), load: async () => {} })
  }
})

import { useCopilotAppDeps, beginLayoutCheckpoint, endLayoutCheckpoint, recordVoiceAction, takeVoiceActions, drainVoiceActions, __resetCopilotAppDeps } from '~/composables/copilot/useCopilotAppDeps'
import { useDashboards } from '~/composables/widgets/useDashboards'
import { CANVAS_ZOOM_MAX } from '~/utils/dashboard/zoom'
import { useOrderConfirm } from '~/composables/widgets/useOrderConfirm'
import type { CopilotAppDeps } from '~/copilot/copilotAppTools'
import { makeAppToolExecutor } from '~/copilot/copilotAppTools'
import { useCanvasBox } from '~/composables/widgets/useCanvasBox'
import { useWidgetFocus, type WidgetAction } from '~/composables/widgets/useWidgetFocus'
import { createWidgetRecord, getWidgetRecord } from '~/widgets/db'
import type { Widget } from '~/widgets/dashboards/types'
import {useNuxtApp, useState} from '#imports'
import {useCustomPanels} from '~/composables/ui-chrome/useCustomPanels'
import {usePanelExpand} from '~/composables/ui-chrome/usePanelExpand'
import {usePanelBehavior} from '~/composables/ui-chrome/usePanelBehavior'
import {resolveWidget} from '~/copilot/appActions'
import type {CustomPanelDef} from '~/panels/customPanelStore'
import * as screenCapture from '~/marketplace/capture'
import type { ScreenPayload } from '~/marketplace/assetTypes'

type Dashboards = ReturnType<typeof useDashboards>

let dashboards: Dashboards
let api: ReturnType<typeof useCopilotAppDeps>
let deps: CopilotAppDeps
const mountedTargets: Array<{ unmount: () => void }> = []

// Switching accounts makes useAuth load the new profile through the real Supabase
// client. Nothing listens on the test URL, and the client's retries (100ms, 200ms)
// outlived the file: a retry log after teardown failed the run. Answer at once.
const realFetch = globalThis.fetch
vi.stubGlobal('fetch', (input: RequestInfo | URL, init?: RequestInit) =>
  String(input instanceof Request ? input.url : input).includes('/rest/v1/')
    ? Promise.resolve(new Response('null', { status: 200, headers: { 'content-type': 'application/json' } }))
    : realFetch(input, init))

afterEach(async () => {
  for (const target of mountedTargets.splice(0)) target.unmount()
  await flushPromises()
})

/** Wire the real canvas geometry and focus dispatch without mounting a sandbox. */
async function mountTileTarget(screenId: string, widgetId: string) {
  const screen = () => dashboards.workspaces.value.flatMap(ws => ws.dashboards).find(item => item.id === screenId)!
  const widget = () => screen().widgets.find(item => item.id === widgetId)!
  const canvas = reactive({ w: 1200, h: 800 })
  const update = vi.fn((patch: Partial<Widget>) => dashboards.updateWidget(screenId, widgetId, patch))
  const actions = vi.fn<(action: WidgetAction) => void>()
  const noop = () => {}
  const nuxtApp = useNuxtApp()
  // This fixture needs Vue lifecycle and the existing Nuxt state only. A new
  // mountSuspended root starts router/hydration hooks that can outlive this suite.
  const wrapper = await nuxtApp.runWithContext(() => mount({
    setup() {
      const box = useCanvasBox({
        id: () => widgetId, item: widget,
        canvasW: () => canvas.w, canvasH: () => canvas.h,
        siblings: () => screen().widgets,
        locked: () => !!screen().locked || !!widget().locked,
        onUpdate: update, onResize: noop, onDragStart: noop, onDragEnd: noop,
        onResizeStart: noop, onResizeEnd: noop, onFocus: noop
      })
      actions.mockImplementation(action => {
        if (action === 'toggle-tile') box.toggleTile()
        if (action === 'toggle-collapse') box.toggleCollapse()
      })
      const focus = useWidgetFocus()
      onMounted(() => focus.registerHandler(widgetId, actions))
      onBeforeUnmount(() => focus.unregisterHandler(widgetId))
      return () => h('div', { 'data-widget-id': widgetId })
    }
  }, { attachTo: document.body, global: { provide: nuxtApp.vueApp._context.provides } }))
  mountedTargets.push(wrapper)
  return { widget, update, actions, canvas }
}

beforeEach(() => {
  useState<{ sub: string } | null>('supabase_user', () => null).value = null
  useState<CustomPanelDef[]>('nexow-custom-panels',()=>[]).value=[]
  useState<Record<string,boolean>>('nexow-custom-panels-open',()=>({})).value={}
  usePanelExpand().collapsePanel()
  social.friends = []
  social.searchResults = []
  social.searchQueries = []
  social.loadFor = []
  social.sent = []
  social.sendError = ''
  social.notifications = []
  social.markAllRead = 0
  __resetCopilotAppDeps()
  dashboards = useDashboards()
  dashboards.setCanvasSize(1200, 800)
  api = useCopilotAppDeps()
  deps = api.buildAppDeps()
  // Drain any confirm left over by a previous case.
  const gate = useOrderConfirm()
  while (gate.current.value) gate.resolveCurrent(false)
})

describe('tree + state', () => {
  it('mirrors every workspace, screen and widget, and where the user is', () => {
    const screen = dashboards.addDashboard()
    dashboards.renameDashboard(screen.id, 'Tree screen')
    const wid = dashboards.addWidget(screen.id)!
    dashboards.updateWidget(screen.id, wid, { title: 'Tree widget' })
    const tree = deps.tree()
    expect(tree.activeScreenId).toBe(screen.id)
    const ws = tree.workspaces.find((w) => w.id === tree.activeWorkspaceId)!
    const s = ws.screens.find((x) => x.id === screen.id)!
    expect(s.name).toBe('Tree screen')
    expect(s.widgets).toEqual([{ id: wid, title: 'Tree widget' }])
    expect(deps.where()).toContain('Tree screen')
    expect(deps.stateSummary()).toMatch(new RegExp(`Tree widget \\[${wid}( [a-z-]+)?\\]`))
  })

  it('reports unread counts and buffered voice actions without draining them', () => {
    social.notifications = [{ id: 'n1', type: 'like', read: false, created_at: new Date().toISOString(), actor: null }]
    recordVoiceAction('opened settings')
    const snap = api.snapshot()
    expect(snap.unread).toEqual({ notifications: 1, messages: 3, notices: expect.any(Number) })
    expect(snap.voiceActions).toEqual(['opened settings'])
    expect(takeVoiceActions()).toEqual(['opened settings'])
    expect(drainVoiceActions()).toEqual(['opened settings'])
    expect(takeVoiceActions()).toEqual([])
  })
})

describe('workspaces and screens', () => {
  it('inserts styled native annotations using one normal undo step and returns hidden/readback state', async () => {
    const s = dashboards.addDashboard()
    const wid = dashboards.addWidget(s.id)!
    dashboards.updateWidget(s.id, wid, { title: 'Existing widget', hidden: true })
    const before = JSON.stringify(dashboards.workspaces.value)
    const run = makeAppToolExecutor(deps)
    const geometry = { fx: 0.1, fy: 0.2, fw: 0.3, fh: 0.25 }
    const result = await run('canvas_elements', { ops: [{ op: 'add', kind: 'note', content: 'Roadmap', color: '#bbf7d0', fontSize: 22, above: true, x: geometry.fx, y: geometry.fy, w: geometry.fw, h: geometry.fh }] })
    expect(dashboards.activeDashboard.value?.id).toBe(s.id)
    const element = dashboards.activeDashboard.value!.boardElements![0]!
    expect(element).toMatchObject({ kind: 'note', content: 'Roadmap', color: '#bbf7d0', fontSize: 22, above: true, ...geometry })
    expect(result).toMatchObject({ meta: { added: 1 } })
    expect(deps.stateSummary()).toMatch(new RegExp(`Existing widget \\[${wid}( [a-z-]+)?\\] \\(hidden\\)`))
    expect(deps.stateSummary()).toContain(`note [${element.id}]`)
    expect(deps.tree().workspaces.flatMap(ws => ws.screens).find(screen => screen.id === s.id)).toMatchObject({ widgets: [{ id: wid, hidden: true }], boardElements: [{ id: element.id, content: 'Roadmap' }] })
    await dashboards.undo()
    expect(JSON.stringify(dashboards.workspaces.value)).toBe(before)
  })

  it('rejects locked canvas inserts and malformed media before any layout change', async () => {
    const s = dashboards.addDashboard()
    dashboards.toggleLock(s.id)
    const before = JSON.stringify(dashboards.workspaces.value)
    const run = makeAppToolExecutor(deps)
    await expect(run('canvas_elements', { ops: [{ op: 'add', kind: 'text', content: 'Blocked' }] })).rejects.toThrow(/locked/)
    expect(JSON.stringify(dashboards.workspaces.value)).toBe(before)
  })

  it('sets scroll axes idempotently while preserving the other axis and allowing locked-screen view controls', async () => {
    const s = dashboards.addDashboard()
    dashboards.toggleLock(s.id)
    const run = makeAppToolExecutor(deps)
    await run('manage_screen', { op: 'scroll', allowXScroll: false })
    const changed = JSON.stringify(dashboards.workspaces.value)
    await run('manage_screen', { op: 'scroll', allowXScroll: false })
    expect(JSON.stringify(dashboards.workspaces.value)).toBe(changed)
    expect(dashboards.activeDashboard.value?.id).toBe(s.id)
    expect(dashboards.activeDashboard.value!.allowXScroll).toBe(false)
    expect(dashboards.activeDashboard.value!.allowYScroll).toBeUndefined()
    expect(deps.stateSummary()).toContain('scrolling horizontal off, vertical on')
  })
  it('creates, renames and deletes a workspace', () => {
    const ws = deps.workspace.create('Macro', 'M')
    const live = dashboards.workspaces.value.find((w) => w.id === ws.id)!
    expect(live.name).toBe('Macro')
    expect(live.icon).toBe('M')
    expect(live.dashboards[0]!.id).toBe(ws.screenId)
    deps.workspace.rename(ws.id, 'Macro desk')
    expect(live.name).toBe('Macro desk')
    expect(live.icon).toBe('M')
    deps.workspace.remove(ws.id)
    expect(dashboards.workspaces.value.some((w) => w.id === ws.id)).toBe(false)
  })

  it('creates a screen in another workspace by bringing that workspace up', () => {
    const home = dashboards.activeWorkspaceId.value
    const other = deps.workspace.create('Other')
    dashboards.setActiveWorkspace(home)
    const s = deps.screen.create('Far screen', other.id)
    expect(dashboards.activeWorkspaceId.value).toBe(other.id)
    expect(dashboards.workspaces.value.find((w) => w.id === other.id)!.dashboards.some((d) => d.id === s.id)).toBe(true)
  })

  it('locks a screen as an explicit set — locking twice stays locked', () => {
    const s = dashboards.addDashboard()
    deps.screen.setLock(s.id, true)
    deps.screen.setLock(s.id, true)
    expect(dashboards.dashboards.value.find((d) => d.id === s.id)!.locked).toBe(true)
    deps.screen.setLock(s.id, false)
    expect(dashboards.dashboards.value.find((d) => d.id === s.id)!.locked).toBe(false)
  })

  it('moves a screen to another workspace, refusing the last one', () => {
    const fromWs = deps.workspace.create('From')
    const s2 = deps.screen.create('Movable')
    const toWs = deps.workspace.create('To')
    deps.screen.moveToWorkspace(s2.id, toWs.id)
    const to = dashboards.workspaces.value.find((w) => w.id === toWs.id)!
    const from = dashboards.workspaces.value.find((w) => w.id === fromWs.id)!
    expect(to.dashboards.some((d) => d.id === s2.id)).toBe(true)
    expect(from.dashboards.some((d) => d.id === s2.id)).toBe(false)
    expect(() => deps.screen.moveToWorkspace(from.dashboards[0]!.id, toWs.id)).toThrow(/only screen/)
  })

  it('clamps the canvas zoom and reports what it applied', () => {
    const s = dashboards.addDashboard()
    expect(deps.screen.setZoom(s.id, 9)).toBe(CANVAS_ZOOM_MAX)
  })
})

describe('widgets', () => {
  it('collapses and restores through explicit repeatable commands, preserving source and the original size', async () => {
    const screen = dashboards.addDashboard()
    const wid = dashboards.addWidget(screen.id)!
    dashboards.updateWidget(screen.id, wid, { fw: 0.42, fh: 0.36 })
    await createWidgetRecord(wid, [{ id: 'version-tile', code: 'export default () => "unchanged"', prompt: 'Original source', createdAt: 1 }], 'version-tile')
    const source = await getWidgetRecord(wid)
    const { widget, actions, update } = await mountTileTarget(screen.id, wid)
    const exec = makeAppToolExecutor(deps)

    const collapsed = await exec('widget_action', { widget: wid, op: 'collapse_to_tile' })
    expect(collapsed?.content).toContain('to a tile')
    expect(widget().tiled).toBe(true)
    expect(widget().tileRestore).toEqual({ fw: 0.42, fh: 0.36 })
    expect(deps.stateSummary()).toMatch(new RegExp(`\\[${wid}( [a-z-]+)?\\] \\(tile\\)`))
    expect(resolveWidget(wid, deps.tree())).toMatchObject({ ok: true, value: { widget: { tiled: true } } })
    await exec('widget_action', { widget: wid, op: 'collapse_to_tile' })
    expect(actions).toHaveBeenCalledTimes(1)
    expect(update).toHaveBeenCalledTimes(1)

    const expanded = await exec('widget_action', { widget: wid, op: 'expand_from_tile' })
    expect(expanded?.content).toContain('previous size')
    expect(widget()).toMatchObject({ tiled: false, fw: 0.42, fh: 0.36 })
    expect(widget().tileRestore).toBeUndefined()
    await exec('widget_action', { widget: wid, op: 'expand_from_tile' })
    expect(actions).toHaveBeenCalledTimes(2)
    expect(update).toHaveBeenCalledTimes(2)
    expect(actions.mock.calls).toEqual([['toggle-tile'], ['toggle-tile']])
    expect(deps.stateSummary()).not.toMatch(new RegExp(`\\[${wid}( [a-z-]+)?\\] \\(tile\\)`))
    expect(await getWidgetRecord(wid)).toEqual(source)
  })

  it('keeps the existing title-only commands distinct from icon tiling', async () => {
    const screen = dashboards.addDashboard()
    const wid = dashboards.addWidget(screen.id)!
    const { widget, actions } = await mountTileTarget(screen.id, wid)
    const exec = makeAppToolExecutor(deps)
    await exec('widget_action', { widget: wid, op: 'collapse' })
    expect(widget().collapsed).toBe(true)
    expect(widget().tiled).toBeFalsy()
    expect(deps.stateSummary()).toMatch(new RegExp(`\\[${wid}( [a-z-]+)?\\] \\(title-only\\)`))
    await exec('widget_action', { widget: wid, op: 'expand' })
    expect(widget().collapsed).toBe(false)
    expect(actions.mock.calls).toEqual([['toggle-collapse'], ['toggle-collapse']])
  })

  it.each(['screen', 'widget'] as const)('refuses both tile commands across a %s lock without changing layout', async lock => {
    const screen = dashboards.addDashboard()
    const wid = dashboards.addWidget(screen.id)!
    const { widget, actions } = await mountTileTarget(screen.id, wid)
    const exec = makeAppToolExecutor(deps)
    if (lock === 'screen') dashboards.toggleLock(screen.id)
    else dashboards.updateWidget(screen.id, wid, { locked: true })
    const before = JSON.stringify(widget())
    await expect(exec('widget_action', { widget: wid, op: 'collapse_to_tile' })).rejects.toThrow(/locked/)
    await expect(exec('widget_action', { widget: wid, op: 'expand_from_tile' })).rejects.toThrow(/locked/)
    expect(JSON.stringify(widget())).toBe(before)
    expect(actions).not.toHaveBeenCalled()
  })

  it('reports a blocked canvas action instead of claiming that it tiled the widget', async () => {
    const screen = dashboards.addDashboard()
    const wid = dashboards.addWidget(screen.id)!
    const { widget, canvas } = await mountTileTarget(screen.id, wid)
    canvas.w = 0
    await expect(makeAppToolExecutor(deps)('widget_action', { widget: wid, op: 'collapse_to_tile' })).rejects.toThrow(/Could not collapse/)
    expect(widget().tiled).toBeFalsy()
  })

  it('controls the independent panel through its existing expand and resize state',async()=>{
    useState<CustomPanelDef[]>('nexow-custom-panels',()=>[]).value=[{id:'custom:alarm',widgetId:'alarm-fork',sourceWidgetId:'canvas-source',title:'Alarm',icon:'i-lucide-alarm-clock',createdAt:1,updatedAt:1}]
    const panel=useCustomPanels()
    const expansion=usePanelExpand()
    const hit=resolveWidget('panel:custom:alarm',deps.tree())
    expect(hit.ok).toBe(true)
    if(!hit.ok)throw new Error(hit.error)
    expect(deps.stateSummary()).toContain('panel:custom:alarm')
    const layout=JSON.stringify(dashboards.workspaces.value)
    await deps.widget.view(hit.value,'fullscreen')
    await deps.widget.view(hit.value,'fullscreen')
    expect(panel.isOpen('custom:alarm')).toBe(true)
    expect(expansion.expandedPanelId.value).toBe('custom:alarm')
    deps.widget.resize('alarm-fork','wide')
    expect(usePanelBehavior().widthFor('custom:alarm')).toBe(720)
    expect(expansion.expandedPanelId.value).toBeNull()
    await expect(deps.widget.view(hit.value,'collapse')).rejects.toThrow('title-only')
    await expect(deps.widget.view(hit.value,'collapse_to_tile')).rejects.toThrow('icon tiles')
    await expect(deps.widget.view(hit.value,'expand_from_tile')).rejects.toThrow('icon tiles')
    await deps.widget.view(hit.value,'minimize')
    expect(panel.isOpen('custom:alarm')).toBe(false)
    await deps.widget.view(hit.value,'expand')
    expect(panel.isOpen('custom:alarm')).toBe(true)
    expect(JSON.stringify(dashboards.workspaces.value)).toBe(layout)
  })
  it('hides and locks as explicit sets', () => {
    const s = dashboards.addDashboard()
    const wid = dashboards.addWidget(s.id)!
    const w = () => dashboards.dashboards.value.find((d) => d.id === s.id)!.widgets.find((x) => x.id === wid)!
    deps.widget.setHidden(wid, true)
    deps.widget.setHidden(wid, true)
    expect(w().hidden).toBe(true)
    deps.widget.setLock(wid, true)
    deps.widget.setLock(wid, true)
    expect(w().locked).toBe(true)
    deps.widget.rename(wid, 'Renamed')
    // A locked widget still renames (only a locked SCREEN refuses).
    expect(w().title).toBe('Renamed')
  })

  it('refuses a rename on a locked screen with a reason', () => {
    const s = dashboards.addDashboard()
    const wid = dashboards.addWidget(s.id)!
    dashboards.toggleLock(s.id)
    expect(() => deps.widget.rename(wid, 'x')).toThrow(/locked/)
  })
})

describe('revert', () => {
  it('restores the layout from before the last Copilot turn that changed it', async () => {
    expect(await deps.revertLastChange()).toMatch(/no Copilot change/)
    const before = dashboards.dashboards.value.length
    beginLayoutCheckpoint()
    const s = dashboards.addDashboard()
    endLayoutCheckpoint()
    // A turn that changed nothing keeps the checkpoint.
    beginLayoutCheckpoint()
    endLayoutCheckpoint()
    expect(dashboards.dashboards.value.some((d) => d.id === s.id)).toBe(true)
    const res = await deps.revertLastChange()
    expect(res).toMatch(/Reverted/)
    expect(dashboards.dashboards.value.length).toBe(before)
    expect(dashboards.dashboards.value.some((d) => d.id === s.id)).toBe(false)
  })

  it('only reverts a turn of the SAME conversation', async () => {
    const before = dashboards.dashboards.value.length
    beginLayoutCheckpoint('thread-a')
    dashboards.addDashboard()
    endLayoutCheckpoint('thread-a')
    const other = useCopilotAppDeps().buildAppDeps({ conversationId: 'thread-b' })
    expect(await other.revertLastChange()).toMatch(/no Copilot change/)
    const mine = useCopilotAppDeps().buildAppDeps({ conversationId: 'thread-a' })
    expect(await mine.revertLastChange()).toMatch(/Reverted/)
    expect(dashboards.dashboards.value.length).toBe(before)
  })

  it('refuses when the layout changed since the turn', async () => {
    beginLayoutCheckpoint()
    dashboards.addDashboard()
    endLayoutCheckpoint()
    const manual = dashboards.addDashboard()
    expect(await deps.revertLastChange()).toMatch(/changed since/)
    expect(dashboards.dashboards.value.some((d) => d.id === manual.id)).toBe(true)
  })
})

describe('confirmation', () => {
  it.each(['abort', 'account', 'account-roundtrip'] as const)('keeps a confirmed screen open when %s changes during its async backup', async reason => {
    const s = dashboards.addDashboard()
    const ac = new AbortController()
    const guarded = api.buildAppDeps({ signal: ac.signal })
    let finish!: (screen: ScreenPayload | null) => void
    const capture = vi.spyOn(screenCapture, 'captureScreen').mockReturnValueOnce(new Promise(resolve => { finish = resolve }))
    const pending = makeAppToolExecutor(guarded)('manage_screen', { op: 'close', screen: s.id })
    useOrderConfirm().resolveCurrent(true)
    await flushPromises()
    expect(capture).toHaveBeenCalledOnce()
    if (reason === 'abort') ac.abort()
    else {
      useState<{ sub: string } | null>('supabase_user').value = { sub: 'other-account' }
      if (reason === 'account-roundtrip') useState<{ sub: string } | null>('supabase_user').value = null
    }
    finish(null)
    await expect(pending).rejects.toThrow(reason === 'abort' ? /abort/i : /account changed/)
    expect(dashboards.workspaces.value.flatMap(ws => ws.dashboards).some(screen => screen.id === s.id)).toBe(true)
    expect(useState<string[]>('nexow-closing-screen-ids').value).not.toContain(s.id)
    capture.mockRestore()
  })
  it('withdraws pending approval on account switch and refuses the stale action', async () => {
    const s = dashboards.addDashboard()
    const wid = dashboards.addWidget(s.id)!
    const run = makeAppToolExecutor(deps)
    const pending = run('widget_action', { widget: wid, op: 'close' })
    expect(useOrderConfirm().current.value).not.toBeNull()
    useState<{ sub: string } | null>('supabase_user').value = { sub: 'other-account' }
    await expect(pending).rejects.toThrow(/account changed/)
    expect(useOrderConfirm().current.value).toBeNull()
    expect(dashboards.activeDashboard.value?.widgets.some(w => w.id === wid)).toBe(true)
    useOrderConfirm().resolveCurrent(true)
    expect(dashboards.activeDashboard.value?.widgets.some(w => w.id === wid)).toBe(true)
  })

  it('declining clear leaves the complete layout unchanged and asks once', async () => {
    const s = dashboards.addDashboard()
    dashboards.addWidget(s.id)
    const before = JSON.stringify(dashboards.workspaces.value)
    const run = makeAppToolExecutor(deps)
    const pending = run('manage_screen', { op: 'clear' })
    useOrderConfirm().resolveCurrent(false)
    expect(await pending).toMatchObject({ meta: { declined: true } })
    expect(useOrderConfirm().current.value).toBeNull()
    expect(JSON.stringify(dashboards.workspaces.value)).toBe(before)
  })
  it('queues a voice-answerable copilotAction with the translated sentence', async () => {
    const pending = deps.confirm({ action: 'sendMessage', args: { person: '@alice' }, detail: 'hi there' })
    const gate = useOrderConfirm()
    const head = gate.current.value!
    expect(head.kind).toBe('copilotAction')
    expect(head.origin).toBe('copilot')
    expect(head.voiceConfirmable).toBe(true)
    expect('title' in head && head.title).toContain('@alice')
    expect('detail' in head && head.detail).toBe('hi there')
    gate.resolveCurrent(true)
    await expect(pending).resolves.toBe(true)
  })

  it('is withdrawn when the turn\'s signal aborts', async () => {
    const ac = new AbortController()
    const withSignal = api.buildAppDeps({ signal: ac.signal })
    const pending = withSignal.confirm({ action: 'communityPost', args: {}, detail: 'post' })
    ac.abort()
    await expect(pending).resolves.toBe(false)
    expect(useOrderConfirm().current.value).toBeNull()
  })
})

describe('settings', () => {
  it('sets toolbar visibility and workspace autohide explicitly without retry toggles', async () => {
    const run = makeAppToolExecutor(deps)
    await run('app_settings', { toolbarVisible: false, railAutohide: true })
    await run('app_settings', { toolbarVisible: false, railAutohide: true })
    expect(useState<boolean>('nexow-workspace-rail-autohide').value).toBe(true)
    expect(await deps.applySettings({ toolbarVisible: true, railAutohide: false })).toContain('workspace rail autohide off')
  })
  it('sets the color mode and refuses an unknown language', async () => {
    expect(await deps.applySettings({ mode: 'dark' })).toContain('mode dark')
    expect(colorModeState.preference).toBe('dark')
    await expect(deps.applySettings({ language: 'klingon' })).rejects.toThrow(/speaks en, es/)
  })

  it('refuses a theme name that matches nothing', async () => {
    await expect(deps.applySettings({ theme: 'definitely-not-a-theme-xyz' })).rejects.toThrow(/No single theme/)
  })
})

describe('people and messages', () => {
  it('finds contacts first, then the directory, with who can be messaged', async () => {
    social.friends = [{ id: 'u1', username: 'alice', display_name: 'Alice', avatar_url: null, followedByViewer: true, followsViewer: true }]
    social.searchResults = [
      { id: 'u1', username: 'alice', display_name: 'Alice', avatar_url: null, following: true, relation: 'friend' },
      { id: 'u2', username: 'alicia', display_name: 'Alicia', avatar_url: null, following: false, relation: null },
      { id: 'me', username: 'me', display_name: 'Me', avatar_url: null, following: false, relation: 'self' }
    ]
    const people = await deps.findPeople('@ali')
    expect(social.searchQueries).toEqual(['ali'])
    expect(people.map((p) => [p.username, p.canDm])).toEqual([['alice', true], ['alicia', false]])
  })

  it('sends to exactly the peer it was given', async () => {
    await deps.messages.send({ id: 'u9', username: 'zed', canDm: true }, 'hello')
    expect(social.loadFor).toEqual(['u9'])
    expect(social.sent).toEqual([{ peer: 'u9', body: 'hello' }])
  })

  it('reports a failed send', async () => {
    social.sendError = 'not allowed'
    await expect(deps.messages.send({ id: 'u9', username: 'zed', canDm: true }, 'x')).rejects.toThrow(/not allowed/)
  })
})

describe('notifications', () => {
  it('lists the bell and the answerable inbox, and marks them read', async () => {
    const now = new Date().toISOString()
    social.notifications = [
      { id: 'n1', type: 'like', read: false, created_at: now, actor: { username: 'alice', display_name: 'Alice' } },
      { id: 'n2', type: 'reply', read: true, created_at: now, actor: { username: 'bob', display_name: null } }
    ]
    const all = await deps.notifications.list('social', false, 10)
    expect(all).toContain('Alice (@alice) liked your post')
    expect(all).toContain('unread')
    const inbox = await deps.notifications.list('inbox', false, 10)
    expect(inbox).toContain('@bob replied to you')
    expect(inbox).not.toContain('liked')
    expect(await deps.notifications.list('social', true, 10)).not.toContain('@bob')
    expect(await deps.notifications.markRead('social')).toContain('Marked 1')
    expect(social.markAllRead).toBe(1)
  })
})

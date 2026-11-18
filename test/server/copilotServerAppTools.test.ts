// @vitest-environment node
//
// Where the `app` tools land in a SERVER run (server/utils/copilotServerAppTools.ts):
//
//   * views and the social side go to the tab that sent the turn, told which layout
//     revision to wait for;
//   * workspace / screen / widget-box edits run here through the layout ops (the server
//     is the only layout writer of a server run);
//   * a created workspace / screen is SHOWN by a follow-up browser switch;
//   * consequential server ops wait for a `__confirm` browser call; a decline changes
//     nothing; with no tab to ask, they refuse;
//   * build_dashboard queues every build at once and returns;
//   * revert restores the previous turn's layout only while nothing changed since.

import { describe, it, expect, vi, beforeEach } from 'vitest'
import type { LayoutBlob } from '~~/server/utils/copilotUserData'

const layoutRef: { layout: LayoutBlob, rev: number } = { layout: { workspaces: [] }, rev: 0 }

vi.mock('~~/server/utils/copilotUserData', () => ({
  readLayout: vi.fn(async () => structuredClone(layoutRef)),
  createScreen: vi.fn(async (_db: unknown, _u: string, _ws: string, name: string) => ({ id: 'new-screen', name, widgets: [] })),
  rememberActiveScreen: vi.fn(async () => {}),
  updateScreen: vi.fn(async () => ({ screen: {}, result: { moved: 2, skipped: false }, rev: 9 }))
}))
vi.mock('~~/server/utils/copilotLayoutOps', () => ({
  archiveLayoutWidget: vi.fn(async () => ({ rev: 2, changed: true, summary: 'Archived.' })),
  clearLayoutScreen: vi.fn(async () => ({ rev: 2, changed: true, summary: 'Cleared.' })),
  createLayoutWorkspace: vi.fn(async (_db: unknown, _u: string, input: { name: string }) => ({ rev: 5, changed: true, summary: 'Created.', workspaceId: 'ws-new', screenId: 'sc-new', name: input.name })),
  deleteLayoutWorkspace: vi.fn(async () => ({ rev: 6, changed: true, summary: 'Deleted the workspace.' })),
  insertLayoutCanvasElement: vi.fn(async (_db: unknown, _u: string, _screen: string, input: Record<string, unknown>) => ({ rev: 5, changed: true, summary: 'Inserted note [board-new].', element: { id: 'board-new', ...input } })),
  moveLayoutScreen: vi.fn(async () => ({ rev: 2, changed: true, summary: 'Moved.' })),
  moveLayoutWidget: vi.fn(async () => ({ rev: 2, changed: true, summary: 'Moved.' })),
  renameLayoutScreen: vi.fn(async () => ({ rev: 2, changed: true, summary: 'Renamed.' })),
  renameLayoutWidget: vi.fn(async (_db: unknown, _u: string, id: string, title: string) => ({ rev: 2, changed: true, summary: `Renamed ${id} to ${title}.` })),
  renameLayoutWorkspace: vi.fn(async () => ({ rev: 2, changed: true, summary: 'Renamed.' })),
  resizeLayoutWidget: vi.fn(async () => ({ rev: 2, changed: true, summary: 'Resized.' })),
  setLayoutScreenLock: vi.fn(async () => ({ rev: 2, changed: true, summary: 'Locked.' })),
  setLayoutScreenZoom: vi.fn(async () => ({ rev: 2, changed: true, summary: 'Zoomed.' })),
  setLayoutScreenScroll: vi.fn(async () => ({ rev: 2, changed: true, summary: 'Scroll set.' })),
  setLayoutWidgetHidden: vi.fn(async () => ({ rev: 2, changed: true, summary: 'Hid.' })),
  setLayoutWidgetLock: vi.fn(async () => ({ rev: 2, changed: true, summary: 'Locked.' }))
}))
let boxSeq = 0
vi.mock('~~/server/utils/copilotWidgetBuild', () => ({
  addWidgetToScreen: vi.fn(async (_db: unknown, _u: string, _s: string, opts: { title?: string }) => ({ screen: {}, widget: { id: `w${++boxSeq}`, title: opts.title ?? `Widget ${boxSeq}` } })),
  generateServerTitle: vi.fn(async () => ''),
  queueServerWidgetTurn: vi.fn(async () => ({ jobId: 'job', turnId: 'turn' })),
  renameWidgetOnScreen: vi.fn(async () => {}),
  tidyScreen: vi.fn(() => ({ moved: 0, skipped: false }))
}))

const userData = await import('~~/server/utils/copilotUserData')
const ops = await import('~~/server/utils/copilotLayoutOps')
const build = await import('~~/server/utils/copilotWidgetBuild')
const { makeServerAppExecutor, appTreeFromLayout } = await import('~~/server/utils/copilotServerAppTools')

function layout(): LayoutBlob {
  return {
    workspaces: [
      { id: 'ws1', name: 'Trading', activeDashboardId: 's1', dashboards: [
        { id: 's1', name: 'Overview', widgets: [{ id: 'a', title: 'BTC Chart', fx: 0, fy: 0, fw: 1, fh: 1 }] },
        { id: 's2', name: 'Forex', widgets: [] }
      ] },
      { id: 'ws2', name: 'Crypto', activeDashboardId: 's3', dashboards: [{ id: 's3', name: 'Desk', widgets: [] }] }
    ]
  } as unknown as LayoutBlob
}

function makeBrowser(answers: Record<string, string> = {}) {
  return {
    available: vi.fn(() => true),
    dispose: vi.fn(),
    ask: vi.fn(async (_tu: string, name: string) => ({ content: answers[name] ?? `${name} done in the tab` }))
  }
}

function exec(browser?: ReturnType<typeof makeBrowser>, db: unknown = {}) {
  const ctx = {
    db: db as never,
    userId: 'u1',
    runId: 'run2',
    conversationId: 'c1',
    payload: { scope: { connectors: true, widgets: true, trading: false, app: true }, reasoningLevel: 'balanced', webSearch: true } as never,
    screen: { workspaceId: 'ws1', screenId: 's1' },
    browser: browser as never
  }
  return { run: makeServerAppExecutor(ctx), ctx }
}

beforeEach(() => {
  layoutRef.layout = layout()
  layoutRef.rev = 4
  boxSeq = 0
  vi.clearAllMocks()
})

describe('appTreeFromLayout', () => {
  it('carries tile and title-only states without changing the layout', () => {
    const blob = layout()
    const widget = blob.workspaces[0]!.dashboards[0]!.widgets[0]!
    widget.tiled = true
    widget.collapsed = true
    const before = JSON.stringify(blob)
    expect(appTreeFromLayout(blob, null).workspaces[0]!.screens[0]!.widgets).toEqual([
      { id: 'a', title: 'BTC Chart', tiled: true, collapsed: true }
    ])
    expect(JSON.stringify(blob)).toBe(before)
  })

  it('maps the blob and the active pick', () => {
    const tree = appTreeFromLayout(layout(), { workspaceId: 'ws2', screenId: 's3' })
    expect(tree.activeWorkspaceId).toBe('ws2')
    expect(tree.workspaces[0]!.screens[0]!.widgets).toEqual([{ id: 'a', title: 'BTC Chart' }])
  })

  it('includes hidden widgets and native board state for recovery and follow-up actions', () => {
    const blob = layout()
    const screen = blob.workspaces[0]!.dashboards[0]!
    screen.widgets[0]!.hidden = true
    screen.boardElements = [{ id: 'native-note', kind: 'note', content: 'Plan', fx: 0, fy: 0, fw: 0.2, fh: 0.2 }]
    screen.allowXScroll = false
    screen.zoom = 0.8
    expect(appTreeFromLayout(blob, null).workspaces[0]!.screens[0]).toMatchObject({
      widgets: [{ id: 'a', hidden: true }],
      boardElements: [{ id: 'native-note', kind: 'note', content: 'Plan' }],
      allowXScroll: false, zoom: 0.8
    })
  })
})

describe('makeServerAppExecutor', () => {
  it('writes native inserts on the server, with shared input validation and no browser layout race', async () => {
    const browser = makeBrowser()
    const input = { kind: 'note', content: 'Plan', above: false, geometry: { fx: 0.1, fy: 0.2, fw: 0.3, fh: 0.3 } }
    const result = await exec(browser).run('insert_canvas_element', input, 'tu-insert')
    expect(ops.insertLayoutCanvasElement).toHaveBeenCalledWith({}, 'u1', 's1', input, expect.objectContaining({ assertCurrent: expect.any(Function) }))
    expect(browser.ask).not.toHaveBeenCalled()
    expect(result).toMatchObject({ meta: { screenId: 's1', element: { id: 'board-new', content: 'Plan' } } })
    await expect(exec(browser).run('insert_canvas_element', { kind: 'image', src: 'file:///private/photo.png' }, 'tu-bad')).rejects.toThrow(/HTTP/)
    expect(ops.insertLayoutCanvasElement).toHaveBeenCalledOnce()
  })

  it('sets explicit canvas scroll axes through the single server writer', async () => {
    const browser = makeBrowser()
    await exec(browser).run('manage_screen', { op: 'scroll', screen: 'forex', allowYScroll: false }, 'tu-scroll')
    expect(ops.setLayoutScreenScroll).toHaveBeenCalledWith({}, 'u1', 's2', { y: false }, expect.objectContaining({ assertCurrent: expect.any(Function) }))
    expect(browser.ask).not.toHaveBeenCalled()
  })

  it('requires one scoped approval to archive a widget and never archives on no or without a tab', async () => {
    const no = makeBrowser({ __confirm: 'declined' })
    expect(await exec(no).run('widget_action', { op: 'close', widget: 'btc chart' }, 'tu-no')).toMatchObject({ meta: { declined: true } })
    expect(ops.archiveLayoutWidget).not.toHaveBeenCalled()
    expect(await exec().run('widget_action', { op: 'close', widget: 'btc chart' }, 'tu-missing')).toMatchObject({ isError: true })
    expect(ops.archiveLayoutWidget).not.toHaveBeenCalled()
    const yes = makeBrowser({ __confirm: 'approved' })
    await exec(yes).run('widget_action', { op: 'close', widget: 'btc chart' }, 'tu-yes')
    expect(yes.ask).toHaveBeenCalledOnce()
    expect(yes.ask).toHaveBeenCalledWith('tu-yes', '__confirm', expect.objectContaining({ action: 'widgetAction', args: { widget: 'BTC Chart', action: 'close and archive' }, danger: true }))
    expect(ops.archiveLayoutWidget).toHaveBeenCalledWith({}, 'u1', 'a', expect.objectContaining({ assertCurrent: expect.any(Function) }))
  })
  it.each(['collapse_to_tile', 'expand_from_tile'])('sends %s to the live window without a server layout write', async (op) => {
    const browser = makeBrowser()
    const input = { widget: 'btc chart', op }
    const before = JSON.stringify(layoutRef)
    const result = await exec(browser).run('widget_action', input, 'tu-tile')
    expect(browser.ask).toHaveBeenCalledWith('tu-tile', 'widget_action', input, { afterRev: 4 })
    expect(result?.content).toBe('widget_action done in the tab')
    expect(JSON.stringify(layoutRef)).toBe(before)
    expect(ops.resizeLayoutWidget).not.toHaveBeenCalled()
    expect(build.queueServerWidgetTurn).not.toHaveBeenCalled()
  })

  it('sends view tools to the tab with the revision to wait for', async () => {
    const browser = makeBrowser()
    const { run } = exec(browser)
    const res = await run('open_surface', { surface: 'settings' }, 'tu1')
    expect(res?.content).toBe('open_surface done in the tab')
    expect(browser.ask).toHaveBeenCalledWith('tu1', 'open_surface', { surface: 'settings' }, { afterRev: 4 })
  })

  it('says the app must be open when there is no tab to ask', async () => {
    const { run } = exec(undefined)
    const res = await run('open_surface', { surface: 'settings' }, 'tu1')
    expect(res?.isError).toBe(true)
    expect(res?.content).toMatch(/Nexow app open/)
  })

  it('edits widget boxes here and views them in the tab', async () => {
    const browser = makeBrowser()
    const { run } = exec(browser)
    const renamed = await run('widget_action', { widget: 'btc chart', op: 'rename', name: 'Bitcoin' }, 'tu1')
    expect(ops.renameLayoutWidget).toHaveBeenCalledWith({}, 'u1', 'a', 'Bitcoin')
    expect(renamed?.content).toBe('Renamed a to Bitcoin.')
    await run('widget_action', { widget: 'btc chart', op: 'maximize' }, 'tu2')
    expect(browser.ask).toHaveBeenCalledWith('tu2', 'widget_action', { widget: 'btc chart', op: 'maximize' }, { afterRev: 4 })
  })

  it('creates a workspace here and then shows it in the tab', async () => {
    const browser = makeBrowser({ switch_screen: 'Now on Crypto2 › Screen 1.' })
    const { run, ctx } = exec(browser)
    const res = await run('manage_workspace', { op: 'create', name: 'Crypto2' }, 'tu1')
    expect(ops.createLayoutWorkspace).toHaveBeenCalled()
    expect(browser.ask).toHaveBeenCalledWith('tu1', 'switch_screen', { screen: 'sc-new', workspace: 'ws-new' }, { afterRev: 5 })
    expect(ctx.screen).toEqual({ workspaceId: 'ws-new', screenId: 'sc-new' })
    expect(res?.content).toMatch(/Created the workspace "Crypto2"/)
  })

  it('deletes a workspace only after the tab confirms', async () => {
    const declinedBrowser = makeBrowser({ __confirm: 'declined' })
    const declined = await exec(declinedBrowser).run('manage_workspace', { op: 'delete', workspace: 'crypto' }, 'tu1')
    expect(declined?.content).toMatch(/declined/)
    expect(ops.deleteLayoutWorkspace).not.toHaveBeenCalled()
    expect(declinedBrowser.ask).toHaveBeenCalledWith('tu1', '__confirm', expect.objectContaining({ action: 'deleteWorkspace', danger: true }))

    const okBrowser = makeBrowser({ __confirm: 'approved' })
    const ok = await exec(okBrowser).run('manage_workspace', { op: 'delete', workspace: 'crypto' }, 'tu2')
    expect(ops.deleteLayoutWorkspace).toHaveBeenCalledWith({}, 'u1', 'ws2', expect.objectContaining({ assertCurrent: expect.any(Function) }))
    expect(ok?.content).toMatch(/Deleted the workspace/)
  })

  it('refuses a consequential op with no tab to confirm it', async () => {
    const res = await exec(undefined).run('manage_screen', { op: 'clear', screen: 'overview' }, 'tu1')
    expect(res?.isError).toBe(true)
    expect(ops.clearLayoutScreen).not.toHaveBeenCalled()
  })

  it('hands closing a screen to the tab (its library capture is browser-only)', async () => {
    const browser = makeBrowser()
    await exec(browser).run('manage_screen', { op: 'close', screen: 'forex' }, 'tu1')
    expect(browser.ask).toHaveBeenCalledWith('tu1', 'manage_screen', { op: 'close', screen: 'forex' }, { afterRev: 4 })
  })
  it('routes an explicit panel resize to the window and leaves the canvas layout untouched',async()=>{
    const browser=makeBrowser()
    const input={op:'resize',widget:'panel:custom:alarm',preset:'wide'}
    await exec(browser).run('widget_action',input,'tu-panel')
    expect(browser.ask).toHaveBeenCalledWith('tu-panel','widget_action',input,{afterRev:4})
    expect(ops.resizeLayoutWidget).not.toHaveBeenCalled()
  })

  it('switch_screen resolves across workspaces and moves the tab', async () => {
    const browser = makeBrowser({ switch_screen: 'Now on Crypto › Desk.' })
    const { run, ctx } = exec(browser)
    const res = await run('switch_screen', { screen: 'desk' }, 'tu1')
    expect(ctx.screen).toEqual({ workspaceId: 'ws2', screenId: 's3' })
    expect(userData.rememberActiveScreen).toHaveBeenCalled()
    expect(res?.content).toMatch(/Now on "Crypto › Desk"/)
  })

  it('build_dashboard queues every build at once and shows the new screen', async () => {
    const browser = makeBrowser()
    const res = await exec(browser).run('build_dashboard', {
      name: 'Crypto desk',
      widgets: [{ prompt: 'BTC price' }, { prompt: 'ETH price', title: 'ETH' }, { prompt: 'Fear and greed', size: 'card' }]
    }, 'tu1')
    expect(userData.createScreen).toHaveBeenCalledWith({}, 'u1', 'ws1', 'Crypto desk')
    expect(build.addWidgetToScreen).toHaveBeenCalledTimes(3)
    expect(build.queueServerWidgetTurn).toHaveBeenCalledTimes(3)
    expect(browser.ask).toHaveBeenCalledWith('tu1', 'switch_screen', { screen: 'new-screen', workspace: 'ws1' }, expect.anything())
    expect(res?.isError).toBeFalsy()
    expect(res?.content).toMatch(/started 3 widget build/)
  })

  it('leaves tools it does not own alone', async () => {
    expect(await exec(makeBrowser()).run('query_database', {}, 'tu1')).toBeNull()
  })
})

describe('revert_last_change', () => {
  function revertDb(prev: Record<string, unknown> | null, writeHits: boolean) {
    const updates: Array<{ table: string, patch: unknown }> = []
    const db = {
      from(table: string) {
        let patch: unknown = null
        const q: Record<string, unknown> = {}
        const chain = () => q
        Object.assign(q, {
          select: chain, eq: chain, neq: chain, not: chain, order: chain,
          update: (p: unknown) => {
            patch = p
            updates.push({ table, patch: p })
            return q
          },
          limit: async () => ({ data: prev ? [prev] : [], error: null }),
          then: (resolve: (v: unknown) => void) => resolve(table === 'workspace_layouts' && patch ? { data: writeHits ? [{ rev: 11 }] : [], error: null } : { data: null, error: null })
        })
        return q
      }
    }
    return { db, updates }
  }

  it('restores the snapshot while the layout is unchanged', async () => {
    const { db, updates } = revertDb({ id: 'run1', layout_before: layout(), layout_after_rev: 10 }, true)
    const res = await exec(makeBrowser(), db).run('revert_last_change', {}, 'tu1')
    expect(res?.content).toMatch(/Restored/)
    expect(updates.some((u) => u.table === 'workspace_layouts')).toBe(true)
    expect(updates.some((u) => u.table === 'copilot_runs')).toBe(true)
  })

  it('refuses when the layout changed since', async () => {
    const { db } = revertDb({ id: 'run1', layout_before: layout(), layout_after_rev: 10 }, false)
    const res = await exec(makeBrowser(), db).run('revert_last_change', {}, 'tu1')
    expect(res?.content).toMatch(/has changed since/)
  })

  it('says when there is nothing to undo', async () => {
    const { db } = revertDb(null, true)
    const res = await exec(makeBrowser(), db).run('revert_last_change', {}, 'tu1')
    expect(res?.content).toMatch(/no layout change/)
  })
})

describe('arrange_canvas', () => {
  const screen = () => ({
    id: 's1', name: 'Overview', locked: false,
    widgets: [{ id: 'a', title: 'Chart', fx: 0, fy: 0, fw: 0.5, fh: 0.5 }],
    boardElements: [{ id: 'n1', kind: 'note', fx: 0.6, fy: 0.1, fw: 0.2, fh: 0.2 }, { id: 'n2', kind: 'note', fx: 0.7, fy: 0.6, fw: 0.2, fh: 0.2 }]
  })

  it('plans and writes inside the single layout transaction, never asking the tab', async () => {
    const s: Record<string, unknown> = screen()
    vi.mocked(userData.updateScreen).mockImplementationOnce((async (_db: unknown, _u: string, id: string, edit: (x: unknown) => unknown) => {
      expect(id).toBe('s1')
      return { screen: s, result: edit(s), rev: 7 }
    }) as never)
    const browser = makeBrowser()
    const { run } = exec(browser)
    const res = await run('arrange_canvas', { op: 'align', ids: ['n1', 'n2'], edge: 'left' }, 'tu9')
    expect(res?.content).toMatch(/Moved 1 box/)
    expect((s.boardElements as Array<{ id: string, fx: number }>)[1]!.fx).toBeCloseTo(0.6)
    expect(s.handArranged).toBe(true)
    expect(browser.ask).not.toHaveBeenCalled()
  })

  it('refuses a locked screen and writes nothing', async () => {
    const s: Record<string, unknown> = { ...screen(), locked: true }
    vi.mocked(userData.updateScreen).mockImplementationOnce((async (_db: unknown, _u: string, _id: string, edit: (x: unknown) => unknown) => ({ screen: s, result: edit(s), rev: 7 })) as never)
    const { run } = exec(makeBrowser())
    await expect(run('arrange_canvas', { op: 'align', ids: ['n1', 'n2'], edge: 'left' }, 'tu9')).rejects.toThrow(/locked/)
    expect(s.handArranged).toBeUndefined()
  })

  it('reports a bad op as an error result without marking the screen', async () => {
    const s: Record<string, unknown> = screen()
    vi.mocked(userData.updateScreen).mockImplementationOnce((async (_db: unknown, _u: string, _id: string, edit: (x: unknown) => unknown) => ({ screen: s, result: edit(s), rev: 7 })) as never)
    const { run } = exec(makeBrowser())
    const res = await run('arrange_canvas', { op: 'wobble' }, 'tu9')
    expect(res?.isError).toBe(true)
    expect(s.handArranged).toBeUndefined()
  })
})

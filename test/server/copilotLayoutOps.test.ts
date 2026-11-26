// @vitest-environment node
//
// Layout edits a server-side Copilot run makes as the single layout writer
// (server/utils/copilotLayoutOps.ts). The guarantees under test:
//
//   * each op is ONE compare-and-set write on workspace_layouts, stamped with the run
//     origin, that finds its screen / widget in ANY workspace of the blob;
//   * the app's refusals hold — last workspace, last screen, locked screens, live
//     shared screens, group members — and a no-op writes nothing;
//   * the write hooks report the pre-write snapshot + rev (revert) and the new rev
//     (the browser's afterRev wait);
//   * closing a screen asks for the browser (its library capture is browser-only).

import { describe, it, expect, beforeEach } from 'vitest'
import {
  applyLayoutBoardOps,
  archiveLayoutWidget,
  clearLayoutScreen,
  closeLayoutScreen,
  createLayoutWorkspace,
  deleteLayoutWorkspace,
  duplicateLayoutScreen,
  insertLayoutCanvasElement,
  LayoutOpNeedsBrowserError,
  moveLayoutScreen,
  moveLayoutWidget,
  renameLayoutScreen,
  renameLayoutWidget,
  renameLayoutWorkspace,
  resizeLayoutWidget,
  setLayoutScreenLock,
  setLayoutScreenZoom,
  setLayoutScreenScroll,
  setLayoutWidgetHidden,
  setLayoutWidgetLock
} from '~~/server/utils/copilotLayoutOps'
import { COPILOT_RUN_ORIGIN, type LayoutBlob } from '~~/server/utils/copilotUserData'

interface LayoutRow { user_id: string, layout: LayoutBlob, rev: number, origin: string | null, updated_at?: string }
interface DocWrite { collection: string, doc_id: string, data: unknown, origin: string }

/** A chainable PostgREST fake over workspace_layouts + user_docs. */
function fakeDb(row: LayoutRow, opts: { onUpdate?: (row: LayoutRow) => void, beforeRead?: () => Promise<void>, docs?: Record<string, unknown> } = {}) {
  const state = { row: structuredClone(row), updates: 0, docWrites: [] as DocWrite[] }
  const db = {
    from(table: string) {
      const filters: Record<string, unknown> = {}
      let patch: Partial<LayoutRow> | null = null
      const q = {
        select() {
          return q
        },
        update(p: Partial<LayoutRow>) {
          patch = p
          return q
        },
        async upsert(rows: DocWrite[]) {
          state.docWrites.push(...structuredClone(rows))
          return { error: null }
        },
        eq(col: string, v: unknown) {
          filters[col] = v
          return q
        },
        async maybeSingle() {
          await opts.beforeRead?.()
          if (table === 'user_docs') {
            const doc = opts.docs?.[`${filters.collection}:${filters.doc_id}`]
            return { data: doc ? { data: structuredClone(doc), deleted: false } : null, error: null }
          }
          const r = state.row.user_id === filters.user_id ? state.row : null
          return { data: r ? structuredClone({ layout: r.layout, rev: r.rev }) : null, error: null }
        },
        then(resolve: (v: unknown) => void) {
          if (!patch) return resolve({ data: [], error: null })
          opts.onUpdate?.(state.row)
          const r = state.row
          if (r.user_id !== filters.user_id || r.rev !== filters.rev) return resolve({ data: [], error: null })
          Object.assign(r, structuredClone(patch))
          state.updates++
          return resolve({ data: [{ rev: r.rev }], error: null })
        }
      }
      return q
    }
  }
  return { db: db as never, state }
}

const USER = 'u1'

function layout(): LayoutBlob {
  return {
    schemaVersion: 1,
    workspaces: [
      {
        id: 'ws1',
        name: 'Trading',
        dashboards: [
          {
            id: 's1',
            name: 'Main',
            widgets: [
              { id: 'w1', title: 'BTC chart', fx: 0, fy: 0, fw: 0.5, fh: 1 },
              { id: 'w2', title: 'Order flow', fx: 0.5, fy: 0, fw: 0.5, fh: 1 }
            ],
            mobileOrder: ['w2', 'w1']
          },
          { id: 's2', name: 'Macro', widgets: [{ id: 'w3', title: 'Calendar', fx: 0, fy: 0, fw: 1, fh: 1 }] },
          { id: 's3', name: 'Shared', collabId: 'c1', collabOwned: true, widgets: [] }
        ]
      },
      {
        id: 'ws2',
        name: 'Research',
        dashboards: [
          {
            id: 's4',
            name: 'Notes',
            locked: true,
            widgets: [
              { id: 'w4', title: 'Journal', fx: 0, fy: 0, fw: 0.4, fh: 0.4, locked: true },
              { id: 'w5', title: 'Tab A', fx: 0.5, fy: 0, fw: 0.4, fh: 0.4, groupId: 'g1', locked: true }
            ],
            groups: [{ id: 'g1', fx: 0.5, fy: 0, fw: 0.4, fh: 0.4, locked: true }]
          }
        ]
      }
    ]
  }
}

const screen = (l: LayoutBlob, id: string) => l.workspaces.flatMap((w) => w.dashboards).find((d) => d.id === id)!
const widget = (l: LayoutBlob, id: string) => l.workspaces.flatMap((w) => w.dashboards).flatMap((d) => d.widgets).find((w) => w.id === id)!

describe('copilotLayoutOps — native board insertion and scrolling', () => {
  it('rechecks a confirmed destructive action after waiting behind another layout writer', async () => {
    let unlock!: () => void
    let started!: () => void
    const waiting = new Promise<void>(resolve => { unlock = resolve })
    const startedRead = new Promise<void>(resolve => { started = resolve })
    let reads = 0
    const fake = fakeDb({ user_id: USER, layout: layout(), rev: 7, origin: null }, { beforeRead: async () => {
      if (reads++ === 0) { started(); await waiting }
    } })
    const first = renameLayoutScreen(fake.db, USER, 's1', 'First write')
    await startedRead
    let current = true
    const close = archiveLayoutWidget(fake.db, USER, 'w1', { assertCurrent: () => { if (!current) throw new Error('cancelled turn') } })
    current = false
    unlock()
    await first
    await expect(close).rejects.toThrow('cancelled turn')
    expect(widget(fake.state.row.layout, 'w1').title).toBe('BTC chart')
    expect(screen(fake.state.row.layout, 's1').name).toBe('First write')
    expect(fake.state.updates).toBe(1)
  })
  it('inserts one styled annotation in one layout write, preserving existing board content and widgets', async () => {
    const source = layout()
    const target = screen(source, 's1')
    target.boardElements = [{ id: 'existing', kind: 'text', content: 'Keep', fx: 0, fy: 0, fw: 0.2, fh: 0.2 }]
    const widgets = structuredClone(target.widgets)
    const otherWorkspace = structuredClone(source.workspaces[1])
    const fake = fakeDb({ user_id: USER, layout: source, rev: 7, origin: 'tab:a' })
    const geometry = { fx: 0.1, fy: 0.2, fw: 0.3, fh: 0.4 }
    const result = await insertLayoutCanvasElement(fake.db, USER, 's1', { kind: 'note', content: 'Plan', color: '#bbf7d0', above: false, geometry })
    expect(fake.state.updates).toBe(1)
    expect(result).toMatchObject({ changed: true, rev: 8, element: { kind: 'note', content: 'Plan', color: '#bbf7d0', above: false, fontSize: 16, ...geometry } })
    expect(screen(fake.state.row.layout, 's1').boardElements).toEqual([target.boardElements[0], result.element])
    expect(screen(fake.state.row.layout, 's1').widgets).toEqual(widgets)
    expect(fake.state.row.layout.workspaces[1]).toEqual(otherWorkspace)
    expect(fake.state.row.origin).toBe(COPILOT_RUN_ORIGIN)
  })

  it('uses normal centered zoom-aware defaults and paints a new annotation above occupied widgets', async () => {
    const source = layout()
    screen(source, 's1').zoom = 0.5
    const fake = fakeDb({ user_id: USER, layout: source, rev: 7, origin: null })
    const { element } = await insertLayoutCanvasElement(fake.db, USER, 's1', { kind: 'rect' })
    expect(element).toMatchObject({ kind: 'rect', above: true, filled: true, content: '', thickness: 2 })
    expect(element.fx + element.fw / 2).toBeCloseTo(1)
    expect(element.fy + element.fh / 2).toBeCloseTo(1)
  })

  it.each(['s4', 's3'])('refuses insertion on locked or live shared screen %s without a layout write', async id => {
    const fake = fakeDb({ user_id: USER, layout: layout(), rev: 7, origin: null })
    await expect(insertLayoutCanvasElement(fake.db, USER, id, { kind: 'text', content: 'Blocked' })).rejects.toThrow(/locked|shared/)
    expect(fake.state.updates).toBe(0)
  })

  it('plans and writes a board batch in one transaction, binding connectors to ids it minted', async () => {
    const fake = fakeDb({ user_id: USER, layout: layout(), rev: 7, origin: null })
    const res = await applyLayoutBoardOps(fake.db, USER, 's1', [
      { op: 'add', kind: 'rect', ref: 'a', x: 0.1, y: 0.1, w: 0.1, h: 0.1 },
      { op: 'add', kind: 'note', ref: 'b', x: 0.5, y: 0.1, w: 0.1, h: 0.1 },
      { op: 'connect', from: 'a', to: 'b' },
      { op: 'focus' }
    ])
    expect(fake.state.updates).toBe(1)
    expect(res).toMatchObject({ changed: true, rev: 8 })
    expect(res.ids).toHaveLength(3)
    const board = screen(fake.state.row.layout, 's1').boardElements!
    const arrow = board.find((e) => e.kind === 'arrow')!
    expect(arrow.from).toEqual({ id: res.ids[0] })
    expect(arrow.to).toEqual({ id: res.ids[1] })
    expect(res.plan.focus).toMatchObject({ added: true })
  })

  it('reads a list- or focus-only batch without writing, and refuses a locked board', async () => {
    const fake = fakeDb({ user_id: USER, layout: layout(), rev: 7, origin: null })
    const res = await applyLayoutBoardOps(fake.db, USER, 's1', [{ op: 'list' }, { op: 'focus', ids: ['all'] }])
    expect(fake.state.updates).toBe(0)
    expect(res.changed).toBe(false)
    expect(res.plan.list).toBeTruthy()
    await expect(applyLayoutBoardOps(fake.db, USER, 's4', [{ op: 'add', kind: 'note' }])).rejects.toThrow(/locked/)
    expect(fake.state.updates).toBe(0)
  })

  it('sets scroll axes once on a locked screen, preserves the other axis and makes repeat calls no-ops', async () => {
    const fake = fakeDb({ user_id: USER, layout: layout(), rev: 7, origin: null })
    expect(await setLayoutScreenScroll(fake.db, USER, 's4', { x: false })).toMatchObject({ changed: true, rev: 8 })
    expect(screen(fake.state.row.layout, 's4')).toMatchObject({ locked: true, allowXScroll: false })
    expect(screen(fake.state.row.layout, 's4').allowYScroll).toBeUndefined()
    expect(await setLayoutScreenScroll(fake.db, USER, 's4', { x: false })).toMatchObject({ changed: false, rev: 8 })
    expect(fake.state.updates).toBe(1)
    await expect(setLayoutScreenScroll(fake.db, USER, 's3', { y: false })).rejects.toThrow(/shared/)
    expect(fake.state.updates).toBe(1)
  })
})

describe('copilotLayoutOps — workspaces', () => {
  let fake: ReturnType<typeof fakeDb>
  beforeEach(() => {
    fake = fakeDb({ user_id: USER, layout: layout(), rev: 7, origin: 'tab:a' })
  })

  it('creates a workspace with one empty screen in ONE stamped write, and reports the new rev', async () => {
    const out = await createLayoutWorkspace(fake.db, USER, { name: '  Crypto  desk ', icon: 'Crypto' })
    expect(out).toMatchObject({ rev: 8, changed: true, name: 'Crypto desk' })
    expect(fake.state.updates).toBe(1)
    expect(fake.state.row.origin).toBe(COPILOT_RUN_ORIGIN)
    const ws = fake.state.row.layout.workspaces.at(-1)!
    expect(ws).toMatchObject({ id: out.workspaceId, name: 'Crypto desk', icon: 'Cr' })
    expect(ws.dashboards).toEqual([{ id: out.screenId, name: 'Screen 1', widgets: [] }])
  })

  it('names an unnamed workspace like the app does', async () => {
    const out = await createLayoutWorkspace(fake.db, USER)
    expect(out.name).toBe('Workspace 3')
  })

  it('renames, keeps the old name for a blank one, and clears the icon with null', async () => {
    fake.state.row.layout.workspaces[0]!.icon = 'T'
    const out = await renameLayoutWorkspace(fake.db, USER, 'ws1', { name: ' ', icon: null })
    expect(out).toMatchObject({ changed: true, name: 'Trading' })
    expect(fake.state.row.layout.workspaces[0]!.icon).toBeUndefined()
    const again = await renameLayoutWorkspace(fake.db, USER, 'ws1', { name: 'Trading' })
    expect(again.changed).toBe(false)
    expect(fake.state.updates).toBe(1)
  })

  it('deletes a workspace but refuses the last one, a live shared screen and the Shared workspace', async () => {
    await expect(deleteLayoutWorkspace(fake.db, USER, 'ws1')).rejects.toThrow(/live shared screen "Shared"/)
    await expect(deleteLayoutWorkspace(fake.db, USER, 'collab:shared')).rejects.toThrow(/Shared workspace/)
    const out = await deleteLayoutWorkspace(fake.db, USER, 'ws2')
    expect(out).toMatchObject({ changed: true, name: 'Research', screenCount: 1, widgetCount: 2 })
    expect(fake.state.row.layout.workspaces.map((w) => w.id)).toEqual(['ws1'])
    fake.state.row.layout.workspaces[0]!.dashboards = fake.state.row.layout.workspaces[0]!.dashboards.filter((d) => !d.collabId)
    await expect(deleteLayoutWorkspace(fake.db, USER, 'ws1')).rejects.toThrow(/only workspace/)
  })
})

describe('copilotLayoutOps — screens', () => {
  let fake: ReturnType<typeof fakeDb>
  beforeEach(() => {
    fake = fakeDb({ user_id: USER, layout: layout(), rev: 7, origin: 'tab:a' })
  })

  it('renames a screen in another workspace and refuses a live shared one', async () => {
    const out = await renameLayoutScreen(fake.db, USER, 's4', 'Journal')
    expect(out).toMatchObject({ changed: true, name: 'Journal', rev: 8 })
    expect(screen(fake.state.row.layout, 's4').name).toBe('Journal')
    await expect(renameLayoutScreen(fake.db, USER, 's3', 'x')).rejects.toThrow(/live shared session/)
    await expect(renameLayoutScreen(fake.db, USER, 'nope', 'x')).rejects.toThrow(/no longer exists/)
  })

  it('asks for the browser to close a screen and refuses duplication', async () => {
    await expect(closeLayoutScreen(fake.db, USER, 's1')).rejects.toBeInstanceOf(LayoutOpNeedsBrowserError)
    await expect(duplicateLayoutScreen(fake.db, USER, 's1')).rejects.toThrow(/not supported/)
    expect(fake.state.updates).toBe(0)
  })

  it('moves a screen to another workspace, but never empties a workspace', async () => {
    const out = await moveLayoutScreen(fake.db, USER, 's2', 'ws2')
    expect(out).toMatchObject({ changed: true, screenName: 'Macro', workspaceName: 'Research' })
    expect(fake.state.row.layout.workspaces[1]!.dashboards.map((d) => d.id)).toEqual(['s4', 's2'])
    await expect(moveLayoutScreen(fake.db, USER, 's4', 'ws1')).resolves.toMatchObject({ changed: true })
    // ws2 now holds only s2 again.
    await expect(moveLayoutScreen(fake.db, USER, 's2', 'ws1')).rejects.toThrow(/only screen/)
    const same = await moveLayoutScreen(fake.db, USER, 's1', 'ws1')
    expect(same.changed).toBe(false)
  })

  it('locking a screen cascades to every widget and group; unlocking reverses it', async () => {
    await setLayoutScreenLock(fake.db, USER, 's1', true)
    const s1 = screen(fake.state.row.layout, 's1')
    expect(s1.locked).toBe(true)
    expect(s1.widgets.every((w) => w.locked)).toBe(true)
    await setLayoutScreenLock(fake.db, USER, 's4', false)
    const s4 = screen(fake.state.row.layout, 's4')
    expect([s4.locked, ...s4.widgets.map((w) => w.locked), ...s4.groups!.map((g) => g.locked)]).toEqual([false, false, false, false])
    const again = await setLayoutScreenLock(fake.db, USER, 's4', false)
    expect(again.changed).toBe(false)
  })

  it('clears a screen (widgets + groups + phone order) and refuses a locked one', async () => {
    const out = await clearLayoutScreen(fake.db, USER, 's1')
    expect(out).toMatchObject({ changed: true, removed: 2 })
    const s1 = screen(fake.state.row.layout, 's1')
    expect(s1.widgets).toEqual([])
    expect(s1.mobileOrder).toBeUndefined()
    await expect(clearLayoutScreen(fake.db, USER, 's4')).rejects.toThrow(/locked/)
    expect((await clearLayoutScreen(fake.db, USER, 's1')).changed).toBe(false)
  })

  it('zooms with the app clamp, reading percentages too, even on a locked screen', async () => {
    expect((await setLayoutScreenZoom(fake.db, USER, 's4', 150)).zoom).toBe(1.5)
    expect(screen(fake.state.row.layout, 's4').zoom).toBe(1.5)
    expect((await setLayoutScreenZoom(fake.db, USER, 's4', Number.NaN)).zoom).toBe(1)
    expect((await setLayoutScreenZoom(fake.db, USER, 's1', 0.04)).zoom).toBe(0.1)
    // Past the max reads as a percentage; the max itself is 400%, not 4%.
    expect((await setLayoutScreenZoom(fake.db, USER, 's1', 250)).zoom).toBe(2.5)
    expect((await setLayoutScreenZoom(fake.db, USER, 's1', 4)).zoom).toBe(4)
  })
})

describe('copilotLayoutOps — widgets', () => {
  let fake: ReturnType<typeof fakeDb>
  beforeEach(() => {
    fake = fakeDb(
      { user_id: USER, layout: layout(), rev: 7, origin: 'tab:a' },
      { docs: { 'widget:w1': { widgetId: 'w1', versions: [], activeVersionId: null, meta: { title: 'BTC chart', tags: ['x'] } } } }
    )
  })

  it('renames the box and files the name on the record, but never a placeholder', async () => {
    const out = await renameLayoutWidget(fake.db, USER, 'w1', 'Bitcoin')
    expect(out).toMatchObject({ changed: true, title: 'Bitcoin', recordTitled: true })
    expect(widget(fake.state.row.layout, 'w1').title).toBe('Bitcoin')
    expect(fake.state.docWrites).toHaveLength(1)
    expect(fake.state.docWrites[0]).toMatchObject({ collection: 'widget', doc_id: 'w1', origin: COPILOT_RUN_ORIGIN })
    expect((fake.state.docWrites[0]!.data as { meta: unknown }).meta).toEqual({ title: 'Bitcoin', tags: ['x'], description: '', category: '' })
    const placeholder = await renameLayoutWidget(fake.db, USER, 'w1', 'Widget 4')
    expect(placeholder.recordTitled).toBe(false)
    expect(fake.state.docWrites).toHaveLength(1)
    await expect(renameLayoutWidget(fake.db, USER, 'w4', 'x')).rejects.toThrow(/locked/)
    await expect(renameLayoutWidget(fake.db, USER, 'w1', '   ')).rejects.toThrow(/non-empty/)
  })

  it('archives a box (records untouched) and refuses group members and locked screens', async () => {
    const out = await archiveLayoutWidget(fake.db, USER, 'w2')
    expect(out).toMatchObject({ changed: true, screenId: 's1', title: 'Order flow' })
    const s1 = screen(fake.state.row.layout, 's1')
    expect(s1.widgets.map((w) => w.id)).toEqual(['w1'])
    expect(s1.mobileOrder).toEqual(['w1'])
    expect(fake.state.docWrites).toEqual([])
    await expect(archiveLayoutWidget(fake.db, USER, 'w4')).rejects.toThrow(/locked/)
    await setLayoutScreenLock(fake.db, USER, 's4', false)
    await expect(archiveLayoutWidget(fake.db, USER, 'w5')).rejects.toThrow(/inside a group/)
    await expect(archiveLayoutWidget(fake.db, USER, 'gone')).rejects.toThrow(/no screen/)
  })

  it('moves a widget across workspaces into a free slot', async () => {
    await setLayoutScreenLock(fake.db, USER, 's4', false)
    const out = await moveLayoutWidget(fake.db, USER, 'w2', 's4')
    expect(out).toMatchObject({ changed: true, title: 'Order flow', screenName: 'Notes', workspaceName: 'Research' })
    const s1 = screen(fake.state.row.layout, 's1')
    const s4 = screen(fake.state.row.layout, 's4')
    expect(s1.widgets.map((w) => w.id)).toEqual(['w1'])
    expect(s1.mobileOrder).toEqual(['w1'])
    const moved = s4.widgets.find((w) => w.id === 'w2')!
    expect(moved.fx + moved.fw).toBeLessThanOrEqual(1.0001)
    expect((await moveLayoutWidget(fake.db, USER, 'w2', 's4')).changed).toBe(false)
  })

  it('refuses moving onto or off a locked screen', async () => {
    await expect(moveLayoutWidget(fake.db, USER, 'w1', 's4')).rejects.toThrow(/locked/)
  })

  it('resizes to a preset in place, shoves the neighbour aside and marks the screen hand-arranged', async () => {
    const out = await resizeLayoutWidget(fake.db, USER, 'w1', 'hero')
    expect(out).toMatchObject({ changed: true, preset: 'hero' })
    const s1 = screen(fake.state.row.layout, 's1')
    const w1 = s1.widgets.find((w) => w.id === 'w1')!
    const w2 = s1.widgets.find((w) => w.id === 'w2')!
    expect([w1.fx, w1.fy]).toEqual([0, 0])
    expect(w1.fw).toBeCloseTo(0.6, 2)
    expect(w1.fh).toBeCloseTo(0.62, 2)
    // The hero box now reaches into w2's column: w2 was pushed clear of it.
    const clear = w2.fx >= w1.fx + w1.fw - 1e-3 || w2.fy >= w1.fy + w1.fh - 1e-3
    expect(clear).toBe(true)
    expect(s1.handArranged).toBe(true)
    expect((await resizeLayoutWidget(fake.db, USER, 'w1', 'hero')).changed).toBe(false)
    await expect(resizeLayoutWidget(fake.db, USER, 'w1', 'giant' as never)).rejects.toThrow(/Unknown size/)
  })

  it('a widget lock is refused while the screen lock owns it; hide works on a locked screen', async () => {
    await expect(setLayoutWidgetLock(fake.db, USER, 'w4', false)).rejects.toThrow(/unlock the screen/)
    expect((await setLayoutWidgetLock(fake.db, USER, 'w1', true)).changed).toBe(true)
    expect(widget(fake.state.row.layout, 'w1').locked).toBe(true)
    expect((await setLayoutWidgetHidden(fake.db, USER, 'w4', true)).changed).toBe(true)
    expect(widget(fake.state.row.layout, 'w4').hidden).toBe(true)
    expect((await setLayoutWidgetHidden(fake.db, USER, 'w4', true)).changed).toBe(false)
  })
})

describe('copilotLayoutOps — write hooks and races', () => {
  it('reports the pre-write snapshot + rev and the new rev, only for a write that landed', async () => {
    const fake = fakeDb({ user_id: USER, layout: layout(), rev: 7, origin: 'tab:a' })
    const before: { rev: number, name: string }[] = []
    const after: number[] = []
    const hooks = {
      onBeforeWrite: (s: { layout: LayoutBlob, rev: number }) => before.push({ rev: s.rev, name: s.layout.workspaces[0]!.dashboards[0]!.name }),
      onWrite: (rev: number) => after.push(rev)
    }
    await renameLayoutScreen(fake.db, USER, 's1', 'Desk', { hooks })
    await renameLayoutScreen(fake.db, USER, 's1', 'Desk', { hooks })
    expect(before).toEqual([{ rev: 7, name: 'Main' }])
    expect(after).toEqual([8])
  })

  it('re-applies the op to the fresh blob after a lost race and snapshots THAT blob', async () => {
    let raced = false
    const fake = fakeDb({ user_id: USER, layout: layout(), rev: 7, origin: 'tab:a' }, {
      onUpdate: (row) => {
        if (raced) return
        raced = true
        // Another device renamed the second screen in between.
        row.layout.workspaces[0]!.dashboards[1]!.name = 'Macro desk'
        row.rev = 8
      }
    })
    const snaps: number[] = []
    const out = await archiveLayoutWidget(fake.db, USER, 'w1', { hooks: { onBeforeWrite: (s) => snaps.push(s.rev) } })
    expect(out.rev).toBe(9)
    expect(snaps).toEqual([8])
    expect(screen(fake.state.row.layout, 's2').name).toBe('Macro desk')
    expect(screen(fake.state.row.layout, 's1').widgets.map((w) => w.id)).toEqual(['w2'])
  })
})

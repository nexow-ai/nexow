// @vitest-environment node
//
// The server-side Copilot's view of the canvas (server/utils/copilotUserData.ts).
// The layout's one home is the workspace_layouts row; the legacy user_docs
// 'workspaces'/'screen' collections stopped being written at that cutover, and reading
// them made a background run answer "No active screen — this account has no workspace
// yet" over a canvas full of widgets. The guarantees under test:
//
//   * screens and widgets are read from workspace_layouts, never from user_docs;
//   * a screen edit rewrites only that screen, under compare-and-set on `rev`, stamped
//     with the run origin so open tabs adopt it — and a lost race re-applies the edit
//     to the fresh blob instead of clobbering the other device's write;
//   * live-collaboration screens (geometry elsewhere) are refused, not half-edited.

import { describe, it, expect, beforeEach } from 'vitest'
import {
  COPILOT_RUN_ORIGIN,
  createScreen,
  listAllWidgets,
  readScreen,
  readWorkspaceTree,
  resolveActiveScreen,
  updateScreen,
  withLayoutClient,
  type LayoutBlob
} from '~~/server/utils/copilotUserData'

interface LayoutRow { user_id: string, layout: LayoutBlob, rev: number, origin: string | null, updated_at?: string }

/** A chainable PostgREST fake over workspace_layouts (+ an always-empty user_docs). */
function fakeDb(row: LayoutRow | null, opts: { onUpdate?: (row: LayoutRow) => void } = {}) {
  const state = { row: row ? structuredClone(row) : null, updates: 0, userDocReads: 0 }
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
        eq(col: string, v: unknown) {
          filters[col] = v
          return q
        },
        async maybeSingle() {
          if (table === 'user_docs') {
            state.userDocReads++
            return { data: null, error: null }
          }
          const r = state.row && state.row.user_id === filters.user_id ? state.row : null
          return { data: r ? structuredClone({ layout: r.layout, rev: r.rev }) : null, error: null }
        },
        then(resolve: (v: unknown) => void) {
          if (table === 'user_docs') {
            state.userDocReads++
            return resolve({ data: [], error: null })
          }
          if (!patch) return resolve({ data: [], error: null })
          // A concurrent writer may land between our read and this conditional update.
          opts.onUpdate?.(state.row!)
          const r = state.row
          if (!r || r.user_id !== filters.user_id || r.rev !== filters.rev) return resolve({ data: [], error: null })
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
          { id: 's1', name: 'Main', widgets: [{ id: 'w1', title: 'BTC chart', fx: 0, fy: 0, fw: 0.5, fh: 1 }, { id: 'w2', title: 'Order flow', fx: 0.5, fy: 0, fw: 0.5, fh: 1 }] },
          { id: 's2', name: 'Macro', widgets: [{ id: 'w3', title: 'Calendar', fx: 0, fy: 0, fw: 1, fh: 1 }] },
          { id: 's3', name: 'Shared', collabId: 'c1', collabOwned: true, widgets: [] }
        ]
      }
    ]
  }
}

describe('copilotUserData — layout source', () => {
  let fake: ReturnType<typeof fakeDb>
  beforeEach(() => {
    fake = fakeDb({ user_id: USER, layout: layout(), rev: 7, origin: 'tab:a' })
  })

  it('reads the workspace tree and screens from workspace_layouts', async () => {
    const tree = await readWorkspaceTree(fake.db, USER)
    expect(tree?.workspaces).toEqual([{ id: 'ws1', name: 'Trading', dashboardIds: ['s1', 's2', 's3'] }])
    expect((await readScreen(fake.db, USER, 's2'))?.widgets.map((w) => w.title)).toEqual(['Calendar'])
    const all = await listAllWidgets(fake.db, USER)
    expect(all.map((x) => `${x.screenId}:${x.widget.id}`)).toEqual(['s1:w1', 's1:w2', 's2:w3'])
  })

  it('resolves an active screen for an account whose legacy user_docs are empty', async () => {
    // The reported failure: user_docs has no 'workspaces'/'screen' rows (post-cutover
    // account) — the run must still find the screen the user is looking at.
    expect(await resolveActiveScreen(fake.db, USER, { activeScreenId: 's2' })).toEqual({ workspaceId: 'ws1', screenId: 's2' })
    expect(await resolveActiveScreen(fake.db, USER, {})).toEqual({ workspaceId: 'ws1', screenId: 's1' })
  })

  it('answers "no workspace" only when the account has no layout row', async () => {
    const empty = fakeDb(null)
    expect(await resolveActiveScreen(empty.db, USER, {})).toBeNull()
    await expect(createScreen(empty.db, USER, 'ws1', 'X')).rejects.toThrow(/no workspace yet/)
  })

  it('edits one screen under CAS, bumps rev and stamps the run origin', async () => {
    const { result } = await updateScreen(fake.db, USER, 's1', (s) => {
      s.widgets[0]!.title = 'BTC 1m'
      return s.widgets.length
    })
    expect(result).toBe(2)
    const row = fake.state.row!
    expect(row.rev).toBe(8)
    expect(row.origin).toBe(COPILOT_RUN_ORIGIN)
    expect(row.layout.workspaces[0]!.dashboards[0]!.widgets[0]!.title).toBe('BTC 1m')
    // Every other screen rides through untouched.
    expect(row.layout.workspaces[0]!.dashboards[1]).toEqual(layout().workspaces[0]!.dashboards[1])
  })

  it('re-applies the edit on the fresh blob when another device wins the race', async () => {
    let raced = false
    const racy = fakeDb({ user_id: USER, layout: layout(), rev: 7, origin: 'tab:a' }, {
      onUpdate(row) {
        if (raced) return
        raced = true
        // Another tab renames a widget on a DIFFERENT screen and pushes rev 8.
        row.layout.workspaces[0]!.dashboards[1]!.widgets[0]!.title = 'Calendar (edited on phone)'
        row.rev = 8
        row.origin = 'tab:phone'
      }
    })
    await updateScreen(racy.db, USER, 's1', (s) => {
      s.widgets = s.widgets.filter((w) => w.id !== 'w2')
    })
    const row = racy.state.row!
    expect(row.rev).toBe(9)
    expect(row.layout.workspaces[0]!.dashboards[0]!.widgets.map((w) => w.id)).toEqual(['w1'])
    // The phone's write survived.
    expect(row.layout.workspaces[0]!.dashboards[1]!.widgets[0]!.title).toBe('Calendar (edited on phone)')
  })

  it('refuses to edit a live-collaboration screen', async () => {
    await expect(updateScreen(fake.db, USER, 's3', () => {})).rejects.toThrow(/live shared session/)
    expect(fake.state.updates).toBe(0)
  })

  it('creates a screen inside the layout blob', async () => {
    const screen = await createScreen(fake.db, USER, 'ws1', 'Crypto')
    const ws = fake.state.row!.layout.workspaces[0]!
    expect(ws.dashboards.map((d) => d.name)).toEqual(['Main', 'Macro', 'Shared', 'Crypto'])
    expect(ws.dashboards[3]).toEqual({ id: screen.id, name: 'Crypto', widgets: [] })
    expect(fake.state.row!.rev).toBe(8)
  })

  it('routes only the layout row through the user client (withLayoutClient)', async () => {
    const service = fakeDb(null)
    const user = fakeDb({ user_id: USER, layout: layout(), rev: 7, origin: 'tab:a' })
    const db = withLayoutClient(service.db, user.db)
    expect((await readWorkspaceTree(db, USER))?.workspaces[0]?.dashboardIds).toEqual(['s1', 's2', 's3'])
    await updateScreen(db, USER, 's1', (s) => {
      s.widgets[0]!.title = 'via user session'
    })
    expect(user.state.row!.layout.workspaces[0]!.dashboards[0]!.widgets[0]!.title).toBe('via user session')
    // Everything else still goes to the service client.
    await resolveActiveScreen(db, USER, {})
    expect(service.state.userDocReads).toBeGreaterThan(0)
    expect(user.state.userDocReads).toBe(0)
  })

  it('never reads the legacy user_docs layout collections', async () => {
    await readWorkspaceTree(fake.db, USER)
    await listAllWidgets(fake.db, USER)
    await updateScreen(fake.db, USER, 's1', () => {})
    expect(fake.state.userDocReads).toBe(0)
  })
})

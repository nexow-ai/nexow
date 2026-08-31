// @vitest-environment node
import { describe, it, expect } from 'vitest'
import { addVersion, createWidgetRecord, getWidgetRecord, newId } from '~/widgets/db'
import { addLink, addLinkVersion, getAllLinks } from '~/widgets/db/linkDb'
import {
  activeWidgetCode,
  captureScreenPayload,
  captureWorkspacePayload,
  countWidgets,
  linksWithin,
  payloadConnectors
} from '~/marketplace/capture'
import type { Dashboard, Workspace } from '~/composables/widgets/useDashboards'

// Capturing joins the two halves of a screen: geometry from the workspace tree and
// CODE from IndexedDB. A widget that never generated code isn't worth shipping, and
// anything left dangling by dropping it (groups, links) has to go too — a captured
// payload is always internally consistent.

function box(id: string, over: Partial<Dashboard['widgets'][number]> = {}) {
  return { id, title: `W ${id}`, fx: 0, fy: 0, fw: 0.5, fh: 0.5, ...over }
}

function dashboard(over: Partial<Dashboard> = {}): Dashboard {
  return { id: newId(), name: 'Desk', widgets: [], ...over }
}

/** A widget record with real code, as a live canvas widget would have. */
async function withCode(code: string): Promise<string> {
  const id = newId()
  await addVersion(id, { prompt: 'p', code })
  return id
}

describe('activeWidgetCode', () => {
  it('returns the active version, falling back to the newest', async () => {
    const id = newId()
    await addVersion(id, { prompt: 'p', code: 'first' })
    const second = await addVersion(id, { prompt: 'p', code: 'second' })
    const record = await getWidgetRecord(id)
    expect(activeWidgetCode(record)).toBe('second')
    expect(record!.activeVersionId).toBe(second.id)

    await createWidgetRecord('orphan', [], null)
    expect(activeWidgetCode(await getWidgetRecord('orphan'))).toBe('')
    expect(activeWidgetCode(undefined)).toBe('')
  })
})

describe('captureScreenPayload', () => {
  it('captures each widget with its published code and geometry', async () => {
    const a = await withCode('export function render(){/*a*/}')
    const b = await withCode('export function render(){/*b*/}')
    const screen = dashboard({
      name: 'BTC desk',
      widgets: [box(a, { fx: 0.1, fw: 0.4 }), box(b, { locked: true, hidden: true })],
      allowXScroll: true
    })

    const payload = await captureScreenPayload(screen, [])
    expect(payload!.title).toBe('BTC desk')
    expect(payload!.allowXScroll).toBe(true)
    expect(payload!.widgets).toHaveLength(2)
    expect(payload!.widgets[0]).toMatchObject({ ref: a, fx: 0.1, fw: 0.4, code: 'export function render(){/*a*/}' })
    expect(payload!.widgets[1]).toMatchObject({ locked: true, hidden: true })
  })

  it('skips widgets that never generated code', async () => {
    const real = await withCode('code')
    const empty = newId()
    const payload = await captureScreenPayload(dashboard({ widgets: [box(real), box(empty)] }), [])
    expect(payload!.widgets.map((w) => w.ref)).toEqual([real])
  })

  it('returns null for a screen with nothing runnable on it', async () => {
    expect(await captureScreenPayload(dashboard({ widgets: [box(newId())] }), [])).toBeNull()
    expect(await captureScreenPayload(dashboard(), [])).toBeNull()
  })

  it('captures a group and prunes members that were skipped', async () => {
    const kept = await withCode('code')
    const dropped = newId()
    const groupId = newId()
    const screen = dashboard({
      widgets: [box(kept, { groupId }), box(dropped, { groupId })],
      groups: [
        {
          id: groupId,
          fx: 0,
          fy: 0,
          fw: 1,
          fh: 1,
          title: 'Book',
          layout: 'tabs',
          memberIds: [kept, dropped],
          activeWidgetId: dropped
        }
      ]
    })

    const payload = await captureScreenPayload(screen, [])
    expect(payload!.groups).toHaveLength(1)
    expect(payload!.groups[0]!.memberRefs).toEqual([kept])
    // The active member didn't survive, so the pointer moves to one that did.
    expect(payload!.groups[0]!.activeMemberRef).toBe(kept)
  })

  it('frees a widget whose whole group was pruned', async () => {
    const orphan = await withCode('code')
    const screen = dashboard({
      widgets: [orphan].map((id) => box(id, { groupId: 'ghost-group' })),
      groups: []
    })
    const payload = await captureScreenPayload(screen, [])
    expect(payload!.widgets[0]!.groupRef).toBeUndefined()
  })

  it('keeps only the links whose two endpoints travel with the screen', async () => {
    const a = await withCode('code a')
    const b = await withCode('code b')
    const elsewhere = await withCode('code c')

    const inside = await addLink({ sourceWidgetId: a, targetWidgetId: b, title: 'a→b', bidirectional: true })
    await addLinkVersion(inside.id, { prompt: 'p', code: 'connect(()=>{})' })
    const crossing = await addLink({ sourceWidgetId: a, targetWidgetId: elsewhere, title: 'a→c' })
    await addLinkVersion(crossing.id, { prompt: 'p', code: 'connect(()=>{})' })
    // A link that never generated code has nothing to publish.
    await addLink({ sourceWidgetId: b, targetWidgetId: a, title: 'codeless' })

    const payload = await captureScreenPayload(
      dashboard({ widgets: [box(a), box(b)] }),
      await getAllLinks()
    )

    expect(payload!.links).toHaveLength(1)
    expect(payload!.links[0]).toMatchObject({
      sourceRef: a,
      targetRef: b,
      title: 'a→b',
      code: 'connect(()=>{})',
      enabled: true,
      bidirectional: true
    })
  })
})

describe('captureScreenPayload — board elements', () => {
  it('captures whiteboard annotations field-by-field alongside the widgets', async () => {
    const a = await withCode('export function render(){/*a*/}')
    const screen = dashboard({
      widgets: [box(a)],
      boardElements: [
        { id: 'be1', kind: 'rect', fx: 0.1, fy: 0.1, fw: 0.3, fh: 0.2, content: 'Zone', color: '#ef4444', above: true, locked: true },
        { id: 'be2', kind: 'arrow', fx: 0.5, fy: 0.5, fw: 0.2, fh: 0.1, dir: 'du', thickness: 4 },
        { id: 'be3', kind: 'image', fx: 0.2, fy: 0.2, fw: 0.25, fh: 0.2, src: 'https://cdn.example/pic.png' },
        { id: 'be4', kind: 'video', fx: 0.6, fy: 0.3, fw: 0.3, fh: 0.2, src: 'https://cdn.example/clip.mp4' }
      ]
    })
    const payload = await captureScreenPayload(screen, [])
    expect(payload!.boardElements).toEqual([
      { id: 'be1', kind: 'rect', fx: 0.1, fy: 0.1, fw: 0.3, fh: 0.2, content: 'Zone', color: '#ef4444', above: true },
      { id: 'be2', kind: 'arrow', fx: 0.5, fy: 0.5, fw: 0.2, fh: 0.1, dir: 'du', thickness: 4 },
      { id: 'be3', kind: 'image', fx: 0.2, fy: 0.2, fw: 0.25, fh: 0.2, src: 'https://cdn.example/pic.png' },
      { id: 'be4', kind: 'video', fx: 0.6, fy: 0.3, fw: 0.3, fh: 0.2, src: 'https://cdn.example/clip.mp4' }
    ])
  })

  it('keeps a screen with only annotations (no runnable widgets)', async () => {
    const screen = dashboard({
      boardElements: [{ id: 'be1', kind: 'note', fx: 0, fy: 0, fw: 0.2, fh: 0.2, content: 'hello' }]
    })
    const payload = await captureScreenPayload(screen, [])
    expect(payload).not.toBeNull()
    expect(payload!.widgets).toEqual([])
    expect(payload!.boardElements!.length).toBe(1)
  })
})

describe('linksWithin', () => {
  it('is a pure endpoint filter over the passed link list', () => {
    const links = [
      {
        id: 'l1',
        sourceWidgetId: 'a',
        targetWidgetId: 'b',
        title: 'keep',
        enabled: false,
        bidirectional: false,
        versions: [{ id: 'v1', prompt: '', code: 'c', createdAt: 1 }],
        activeVersionId: 'v1',
        createdAt: 1,
        updatedAt: 1
      }
    ]
    expect(linksWithin(links, new Set(['a', 'b']))).toHaveLength(1)
    expect(linksWithin(links, new Set(['a']))).toHaveLength(0)
    expect(linksWithin(links, new Set(['a', 'b']))[0]!.enabled).toBe(false)
  })
})

describe('captureWorkspacePayload', () => {
  it('captures every screen that has something on it, and nothing else', async () => {
    const a = await withCode('code a')
    const b = await withCode('code b')
    const workspace: Workspace = {
      id: newId(),
      name: 'Trading',
      icon: 'TR',
      activeDashboardId: 'x',
      dashboards: [
        dashboard({ name: 'One', widgets: [box(a)] }),
        dashboard({ name: 'Blank', widgets: [] }),
        dashboard({ name: 'Two', widgets: [box(b)] })
      ]
    }

    const payload = await captureWorkspacePayload(workspace)
    expect(payload).toMatchObject({ title: 'Trading', icon: 'TR' })
    expect(payload!.screens.map((s) => s.title)).toEqual(['One', 'Two'])
    expect(countWidgets(payload!.screens)).toBe(2)
  })

  it('returns null when no screen has anything runnable', async () => {
    const workspace: Workspace = {
      id: newId(),
      name: 'Empty',
      activeDashboardId: 'x',
      dashboards: [dashboard({ widgets: [] })]
    }
    expect(await captureWorkspacePayload(workspace)).toBeNull()
  })
})

describe('payloadConnectors', () => {
  it('collects the venues every widget in the payload references, deduplicated', () => {
    const screens = [
      {
        title: 'One',
        widgets: [
          { ref: 'a', title: 'A', fx: 0, fy: 0, fw: 1, fh: 1, code: 'binance' },
          { ref: 'b', title: 'B', fx: 0, fy: 0, fw: 1, fh: 1, code: 'binance kraken' }
        ],
        groups: [],
        links: []
      }
    ]
    const scan = (code: string) => code.split(' ').filter(Boolean)
    expect(payloadConnectors(screens, scan).sort()).toEqual(['binance', 'kraken'])
  })
})

// A published screen carried one `code` string per widget, so a multi-file widget was
// installed as index.js importing files that never travelled.
describe('captureScreenPayload — file trees', () => {
  it('carries a multi-file widget\'s tree and no files key for a single-file one', async () => {
    const entry = "import { a } from './lib/a.js'\nexport function render(){}"
    const multi = newId()
    await addVersion(multi, { prompt: 'p', code: entry, files: [{ path: 'index.js', code: entry }, { path: 'lib/a.js', code: 'export const a = 1' }] })
    const single = await withCode('export function render(){}')
    const payload = (await captureScreenPayload(dashboard({ widgets: [box(multi), box(single)] }), []))!
    const byRef = new Map(payload.widgets.map((w) => [w.ref, w]))
    expect(byRef.get(multi)!.code).toBe(entry)
    expect(byRef.get(multi)!.files?.map((f) => f.path)).toEqual(['index.js', 'lib/a.js'])
    expect(byRef.get(single)).not.toHaveProperty('files')
  })
})

// The connector facet of a published screen is what tells a buyer which venues the screen
// will reach. A venue named only in a helper module counts exactly as much as one in the
// entry — the same privacy boundary scannableCode exists for.
describe('payloadConnectors — scans every file', () => {
  it('finds a provider referenced only in a helper module', () => {
    const entry = "import { load } from './lib/data.js'\nexport function render(ctx){ load(ctx) }"
    const screen = {
      title: 'Desk',
      widgets: [{
        ref: 'w1', title: 'P', fx: 0, fy: 0, fw: 0.5, fh: 0.5,
        code: entry,
        files: [
          { path: 'index.js', code: entry },
          { path: 'lib/data.js', code: "export const load = (ctx) => ctx.data.history({ provider: 'oanda' })" }
        ]
      }],
      groups: [],
      links: []
    }
    const scan = (code: string) => [...code.matchAll(/provider\s*:\s*'([\w-]+)'/g)].map((m) => m[1]!)
    expect(payloadConnectors([screen], scan)).toEqual(['oanda'])
  })
})

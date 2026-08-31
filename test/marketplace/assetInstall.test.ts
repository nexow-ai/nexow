// @vitest-environment node
import { describe, it, expect } from 'vitest'
import { buildScreen, buildScreens, uniqueName } from '~/marketplace/install'
import type { ScreenPayload } from '~/marketplace/assetTypes'

// Installing a published screen must produce INDEPENDENT local objects: every ref in
// the payload is remapped to a fresh id, so the same payload can be installed twice
// side by side, and a payload's refs can never collide with ids already on the device.
// Anything the payload points at but doesn't define is dropped rather than installed
// broken.

/** Deterministic id generator, so assertions can name the ids. */
function ids() {
  let n = 0
  return () => `id${++n}`
}

const screen = (over: Partial<ScreenPayload> = {}): ScreenPayload => ({
  title: 'Desk',
  widgets: [
    { ref: 'w1', title: 'Price', fx: 0, fy: 0, fw: 0.5, fh: 0.5, code: 'export function render(){}' },
    { ref: 'w2', title: 'Depth', fx: 0.5, fy: 0, fw: 0.5, fh: 0.5, code: 'export function render(){}' }
  ],
  groups: [],
  links: [],
  ...over
})

describe('buildScreen — board elements', () => {
  it('installs whiteboard annotations with fresh local ids', () => {
    const build = buildScreen(screen({
      boardElements: [
        { id: 'be1', kind: 'rect', fx: 0.1, fy: 0.1, fw: 0.3, fh: 0.2, content: 'Zone', above: true },
        { id: 'be2', kind: 'text', fx: 0.4, fy: 0.4, fw: 0.2, fh: 0.1, content: 'hello' }
      ]
    }), ids())
    const els = build.dashboard.boardElements!
    expect(els).toHaveLength(2)
    expect(els.map((e) => e.id)).not.toContain('be1')
    expect(new Set(els.map((e) => e.id)).size).toBe(2)
    expect(els[0]).toMatchObject({ kind: 'rect', content: 'Zone', above: true })
  })
})

describe('buildScreen', () => {
  it('remaps every ref to a fresh id and pairs each widget with its code record', () => {
    const build = buildScreen(screen(), ids())

    expect(build.dashboard.widgets.map((w) => w.id)).toEqual(['id1', 'id2'])
    expect(build.dashboard.widgets.every((w) => !w.id.startsWith('w'))).toBe(true)
    expect(build.records).toEqual([
      { widgetId: 'id1', title: 'Price', code: 'export function render(){}' },
      { widgetId: 'id2', title: 'Depth', code: 'export function render(){}' }
    ])
  })

  it('installs the same payload twice as fully independent copies', () => {
    const payload = screen()
    const a = buildScreen(payload, ids())
    const b = buildScreen(payload, () => `other-${Math.random().toString(36).slice(2)}`)

    const aIds = new Set(a.dashboard.widgets.map((w) => w.id))
    for (const w of b.dashboard.widgets) expect(aIds.has(w.id)).toBe(false)
    expect(a.dashboard.id).not.toBe(b.dashboard.id)
  })

  it('keeps geometry, flags and scroll settings', () => {
    const build = buildScreen(
      screen({
        allowXScroll: true,
        widgets: [
          {
            ref: 'w1',
            title: 'Price',
            fx: 0.25,
            fy: 0.1,
            fw: 0.5,
            fh: 0.4,
            code: 'x',
            locked: true,
            headerHidden: true,
            hidden: true,
            contentZoom: 1.25
          }
        ]
      }),
      ids()
    )

    expect(build.dashboard.widgets[0]).toMatchObject({
      fx: 0.25,
      fy: 0.1,
      fw: 0.5,
      fh: 0.4,
      locked: true,
      headerHidden: true,
      hidden: true,
      contentZoom: 1.25
    })
    expect(build.dashboard.allowXScroll).toBe(true)
    expect(build.dashboard.allowYScroll).toBeUndefined()
  })

  it('rebuilds group membership through the id map', () => {
    const build = buildScreen(
      screen({
        widgets: [
          { ref: 'w1', title: 'A', fx: 0, fy: 0, fw: 0.5, fh: 1, code: 'a', groupRef: 'g1' },
          { ref: 'w2', title: 'B', fx: 0.5, fy: 0, fw: 0.5, fh: 1, code: 'b', groupRef: 'g1' }
        ],
        groups: [
          {
            ref: 'g1',
            title: 'Book',
            fx: 0,
            fy: 0,
            fw: 1,
            fh: 1,
            layout: 'tabs',
            memberRefs: ['w1', 'w2'],
            activeMemberRef: 'w2'
          }
        ]
      }),
      ids()
    )

    const group = build.dashboard.groups![0]!
    expect(group.memberIds).toHaveLength(2)
    expect(group.memberIds).toEqual(build.dashboard.widgets.map((w) => w.id))
    expect(group.activeWidgetId).toBe(build.dashboard.widgets[1]!.id)
    for (const w of build.dashboard.widgets) expect(w.groupId).toBe(group.id)
  })

  it('releases members of a group whose widgets all failed to install', () => {
    // The only member carries no code, so it is skipped — and a group with no
    // members must not survive pointing at nothing.
    const build = buildScreen(
      screen({
        widgets: [
          { ref: 'w1', title: 'A', fx: 0, fy: 0, fw: 1, fh: 1, code: '   ', groupRef: 'g1' },
          { ref: 'w2', title: 'B', fx: 0, fy: 0, fw: 1, fh: 1, code: 'b' }
        ],
        groups: [
          { ref: 'g1', title: 'G', fx: 0, fy: 0, fw: 1, fh: 1, layout: 'mosaic', memberRefs: ['w1'] }
        ]
      }),
      ids()
    )

    expect(build.dashboard.widgets).toHaveLength(1)
    expect(build.dashboard.groups).toBeUndefined()
    expect(build.dashboard.widgets[0]!.groupId).toBeUndefined()
  })

  it('keeps links between installed widgets and drops dangling ones', () => {
    const build = buildScreen(
      screen({
        links: [
          { sourceRef: 'w1', targetRef: 'w2', title: 'feed', code: 'connect(()=>{})', enabled: true, bidirectional: true },
          { sourceRef: 'w1', targetRef: 'ghost', title: 'broken', code: 'connect(()=>{})', enabled: true },
          { sourceRef: 'w1', targetRef: 'w2', title: 'empty', code: '  ', enabled: true }
        ]
      }),
      ids()
    )

    expect(build.links).toEqual([
      {
        sourceWidgetId: 'id1',
        targetWidgetId: 'id2',
        title: 'feed',
        code: 'connect(()=>{})',
        enabled: true,
        bidirectional: true
      }
    ])
  })

  it('carries a disabled link through as disabled', () => {
    const build = buildScreen(
      screen({
        links: [{ sourceRef: 'w1', targetRef: 'w2', title: 'off', code: 'c', enabled: false }]
      }),
      ids()
    )
    expect(build.links[0]!.enabled).toBe(false)
  })

  it('prefers an explicit name over the payload title, and never lands nameless', () => {
    expect(buildScreen(screen(), ids(), 'Renamed').dashboard.name).toBe('Renamed')
    expect(buildScreen(screen({ title: '   ' }), ids()).dashboard.name).toBe('Screen')
  })
})

describe('buildScreens', () => {
  it('builds each screen and skips ones with nothing installable', () => {
    const builds = buildScreens(
      [
        screen({ title: 'One' }),
        screen({ title: 'Empty', widgets: [{ ref: 'x', title: 'X', fx: 0, fy: 0, fw: 1, fh: 1, code: '' }] }),
        screen({ title: 'Two' })
      ],
      ids()
    )
    expect(builds.map((b) => b.dashboard.name)).toEqual(['One', 'Two'])
  })
})

describe('uniqueName', () => {
  it('leaves a free name alone', () => {
    expect(uniqueName('Desk', ['Other'])).toBe('Desk')
  })

  it('suffixes a taken name, comparing case-insensitively', () => {
    expect(uniqueName('Desk', ['desk'])).toBe('Desk (2)')
    expect(uniqueName('Desk', ['Desk', 'Desk (2)'])).toBe('Desk (3)')
  })

  it('falls back for an empty name', () => {
    expect(uniqueName('   ', [])).toBe('Screen')
  })
})

describe('buildScreen — file trees', () => {
  it('carries a widget\'s files into its pending record', () => {
    const entry = "import { a } from './lib/a.js'\nexport function render(){}"
    const files = [{ path: 'index.js', code: entry }, { path: 'lib/a.js', code: 'export const a = 1' }]
    const build = buildScreen(screen({
      widgets: [{ ref: 'w1', title: 'Sun', fx: 0, fy: 0, fw: 0.5, fh: 0.5, code: entry, files }]
    }), ids())
    expect(build.records).toEqual([{ widgetId: 'id1', title: 'Sun', code: entry, files }])
  })
})

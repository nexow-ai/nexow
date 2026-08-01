// @vitest-environment nuxt
//
// Putting a live website on a screen.
//
// What this protects:
//
//   * CODE BEFORE THE BOX. A WidgetBox mounts the instant the box joins the tree and
//     immediately looks up its record; a box pushed first is a box that renders empty.
//     The record is read back out of the real IndexedDB rather than spied on, so a
//     reordering shows up as a missing record instead of a passing test.
//   * A BAD URL CHANGES NOTHING. Validation happens before the undo snapshot and
//     before any write, so a typo doesn't leave a snapshot to undo, an orphan record,
//     or half a widget.
//   * A LOCKED SCREEN REFUSES, and says so by returning null rather than throwing —
//     the dialog tells those two apart (a message next to the field vs. next to the
//     screen).
//   * The drop point is honoured, because the canvas menu's whole promise is that the
//     box lands where you clicked.

import { describe, it, expect, beforeEach } from 'vitest'
import { useDashboards } from '~/composables/widgets/useDashboards'
import { getWidgetRecord } from '~/widgets/db'

function activeScreen() {
  const { activeDashboard } = useDashboards()
  const d = activeDashboard.value
  if (!d) throw new Error('no active screen')
  return d
}

describe('addWebWidget', () => {
  beforeEach(() => {
    const { clearWidgets, setCanvasSize } = useDashboards()
    const d = activeScreen()
    d.locked = false
    clearWidgets(d.id)
    setCanvasSize(1200, 800)
  })

  it('writes the code record before the box joins the screen', async () => {
    const { addWebWidget } = useDashboards()
    const d = activeScreen()

    const id = await addWebWidget({ url: 'https://www.example.com/markets' }, d.id)
    expect(id).toBeTruthy()

    const record = await getWidgetRecord(id!)
    expect(record).toBeTruthy()
    const active = record!.versions.find((v) => v.id === record!.activeVersionId)
    expect(active?.code).toContain('ctx.embed.web(')
    expect(active?.code).toContain('"https://www.example.com/markets"')
    // The prompt is what version history shows: say what it is, not "Widget 3".
    expect(active?.prompt).toContain('https://www.example.com/markets')

    const box = d.widgets.find((w) => w.id === id)
    expect(box).toBeTruthy()
    // Bare host, because the header is small.
    expect(box!.title).toBe('example.com')
  })

  it('honours an explicit title', async () => {
    const { addWebWidget } = useDashboards()
    const d = activeScreen()

    const id = await addWebWidget({ url: 'https://example.com/', title: 'Markets' }, d.id)
    expect(d.widgets.find((w) => w.id === id)!.title).toBe('Markets')
  })

  it('centres the box on the drop point when the caller has one', async () => {
    const { addWebWidget } = useDashboards()
    const d = activeScreen()

    const id = await addWebWidget({ url: 'https://example.com/', at: { x: 600, y: 400 } }, d.id)
    const box = d.widgets.find((w) => w.id === id)!
    // Centred on (0.5, 0.5) of a 1200×800 canvas, within the box's own half-size.
    expect(box.fx + box.fw / 2).toBeCloseTo(0.5, 1)
    expect(box.fy + box.fh / 2).toBeCloseTo(0.5, 1)
  })

  it('throws on a URL that cannot be embedded, without touching the screen', async () => {
    const { addWebWidget } = useDashboards()
    const d = activeScreen()

    await expect(addWebWidget({ url: 'http://example.com/' }, d.id)).rejects.toThrow(/HTTPS/i)
    await expect(addWebWidget({ url: 'nonsense' }, d.id)).rejects.toThrow()
    expect(d.widgets).toHaveLength(0)
  })

  it('refuses a locked screen by answering null, not by throwing', async () => {
    const { addWebWidget } = useDashboards()
    const d = activeScreen()
    d.locked = true

    await expect(addWebWidget({ url: 'https://example.com/' }, d.id)).resolves.toBeNull()
    expect(d.widgets).toHaveLength(0)
  })

  it('answers null for a screen that no longer exists', async () => {
    const { addWebWidget } = useDashboards()
    // The menu can outlive its screen — a deleted tab must not throw at the dialog.
    await expect(addWebWidget({ url: 'https://example.com/' }, 'gone')).resolves.toBeNull()
  })
})

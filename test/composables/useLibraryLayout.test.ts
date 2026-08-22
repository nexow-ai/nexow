import { describe, expect, it } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import { defineComponent, h, nextTick } from 'vue'

// useLibraryLayout is the ONE responsive rule the widgets panel obeys: a slim
// column is a list of lines, a wide one is a grid of cards. The metadata column
// appears at the same width the cards do.

interface Probe {
  showMeta: () => boolean
  layout: () => 'row' | 'tile'
  cols: () => number
  gridClass: () => string
  nestedGridClass: () => string
  setWidth: (px: number) => void
}

async function mountLayout(): Promise<Probe> {
  let probe!: Probe
  const Harness = defineComponent({
    setup() {
      // Desktop viewport: below the small-screen breakpoint widthFor() ignores the
      // stored width and returns the viewport instead (phones are full-width overlays).
      useState('nexow-panels-small-screen').value = false
      useState('nexow-panels-viewport-w').value = 1600
      const { setWidth } = usePanelBehavior()
      const l = useLibraryLayout()
      probe = {
        showMeta: () => l.showMeta.value,
        layout: () => l.layout.value,
        cols: () => l.cols.value,
        gridClass: () => l.gridClass.value,
        nestedGridClass: () => l.nestedGridClass.value,
        setWidth: (px) => setWidth('library', px)
      }
      return () => h('div')
    }
  })
  await mountSuspended(Harness)
  return probe
}

describe('useLibraryLayout', () => {
  it('keeps a narrow panel as a single-column list', async () => {
    const p = await mountLayout()
    p.setWidth(320)
    await nextTick()

    expect(p.layout()).toBe('row')
    expect(p.cols()).toBe(1)
    expect(p.showMeta()).toBe(false)
    expect(p.gridClass()).toBe('flex flex-col')
    expect(p.nestedGridClass()).toBe('flex flex-col')
  })

  // An off-by-one here is a column that appears while the title is still being
  // squeezed, or a card grid that starts one pixel too early. Pin both sides.
  it('switches to tiles and adds the metadata column at the same threshold', async () => {
    const p = await mountLayout()

    for (const [width, expected] of [
      [419, { layout: 'row', cols: 1, meta: false }] as const,
      [420, { layout: 'tile', cols: 2, meta: true }] as const,
      [639, { layout: 'tile', cols: 2, meta: true }] as const,
      [640, { layout: 'tile', cols: 3, meta: true }] as const,
      [879, { layout: 'tile', cols: 3, meta: true }] as const,
      [880, { layout: 'tile', cols: 4, meta: true }] as const,
      [960, { layout: 'tile', cols: 4, meta: true }] as const
    ]) {
      p.setWidth(width)
      await nextTick()
      expect(p.layout(), `${width}px layout`).toBe(expected.layout)
      expect(p.cols(), `${width}px cols`).toBe(expected.cols)
      expect(p.showMeta(), `${width}px meta`).toBe(expected.meta)
    }
  })

  it('names the grid class for the live column count', async () => {
    const p = await mountLayout()
    p.setWidth(500)
    await nextTick()

    expect(p.gridClass()).toBe('grid items-stretch gap-2 grid-cols-2')
    // Nested lists sit inside the On canvas indent, so they drop one column —
    // except at two, where dropping would collapse back to a list.
    expect(p.nestedGridClass()).toBe('grid items-stretch gap-2 grid-cols-2')

    p.setWidth(700)
    await nextTick()
    expect(p.gridClass()).toBe('grid items-stretch gap-2 grid-cols-3')
    expect(p.nestedGridClass()).toBe('grid items-stretch gap-2 grid-cols-2')
  })

  it('drops back to a list when the panel is narrowed', async () => {
    const p = await mountLayout()
    p.setWidth(700)
    await nextTick()
    expect(p.layout()).toBe('tile')

    p.setWidth(300)
    await nextTick()
    expect(p.layout()).toBe('row')
    expect(p.showMeta()).toBe(false)
  })

  // On a phone the panel is a full-viewport overlay, so it can be wider than any
  // desktop column — the rule has to follow the real width, not the stored one.
  it('follows the viewport width on small screens', async () => {
    const p = await mountLayout()
    p.setWidth(320)
    useState('nexow-panels-small-screen').value = true
    useState('nexow-panels-viewport-w').value = 430
    await nextTick()

    expect(p.layout()).toBe('tile')
    expect(p.showMeta()).toBe(true)

    // Restore, so a later file in this worker doesn't inherit a phone viewport.
    useState('nexow-panels-small-screen').value = false
  })
})

import { describe, expect, it } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import { defineComponent, h, nextTick } from 'vue'

// useLibraryLayout is the ONE responsive rule the widgets panel obeys: a slim
// column is a list of lines, a wide one is a grid of cards. The metadata column
// appears at the same width the cards do. Widgets themselves are phone cards at
// every width: two columns at least, one more per ~150px.

interface Probe {
  showMeta: () => boolean
  layout: () => 'row' | 'tile'
  cols: () => number
  gridClass: () => string
  phoneCols: () => number
  phoneGridClass: () => string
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
        phoneCols: () => l.phoneCols.value,
        phoneGridClass: () => l.phoneGridClass.value,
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

    p.setWidth(700)
    await nextTick()
    expect(p.gridClass()).toBe('grid items-stretch gap-2 grid-cols-3')
  })

  // Widgets never fall back to a list: even the slimmest panel shows two phone
  // cards side by side, and a wide one fits one more per ~150px, up to six.
  it('lays widgets out as phone cards at every width', async () => {
    const p = await mountLayout()

    for (const [width, cols] of [[240, 2], [320, 2], [470, 3], [640, 4], [780, 5], [960, 6]] as const) {
      p.setWidth(width)
      await nextTick()
      expect(p.phoneCols(), `${width}px phone cols`).toBe(cols)
    }
    expect(p.phoneGridClass()).toBe('grid items-start gap-2 grid-cols-6')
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

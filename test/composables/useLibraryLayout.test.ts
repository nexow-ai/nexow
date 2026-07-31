import { describe, expect, it } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import { defineComponent, h, nextTick } from 'vue'

// useLibraryLayout is the ONE responsive rule the whole widgets panel obeys: items
// are list strips while the panel is a narrow column and card tiles once it is wide
// enough for them to read. Driven purely by the panel's persisted width, so resizing
// the panel — not a toggle — is what changes the shape.

interface Probe {
  cols: () => number
  layout: () => 'row' | 'tile'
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
        cols: () => l.cols.value,
        layout: () => l.layout.value,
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
  it('is a single-column list at the panel default width', async () => {
    const p = await mountLayout()
    p.setWidth(320)
    await nextTick()
    expect(p.cols()).toBe(1)
    expect(p.layout()).toBe('row')
    expect(p.gridClass()).toBe('flex flex-col gap-1')
  })

  it('becomes a card grid, adding columns as the panel is widened', async () => {
    const p = await mountLayout()

    p.setWidth(420)
    await nextTick()
    expect(p.layout()).toBe('tile')
    expect(p.gridClass()).toContain('grid-cols-2')

    p.setWidth(640)
    await nextTick()
    expect(p.gridClass()).toContain('grid-cols-3')

    p.setWidth(900)
    await nextTick()
    expect(p.gridClass()).toContain('grid-cols-4')
  })

  it('drops back to the list when the panel is narrowed again', async () => {
    const p = await mountLayout()
    p.setWidth(700)
    await nextTick()
    expect(p.layout()).toBe('tile')

    p.setWidth(300)
    await nextTick()
    expect(p.layout()).toBe('row')
    expect(p.gridClass()).toBe('flex flex-col gap-1')
  })

  it('gives indented lists (the On canvas tree) one column less, never below two', async () => {
    const p = await mountLayout()

    p.setWidth(900)
    await nextTick()
    expect(p.nestedGridClass()).toContain('grid-cols-3')

    p.setWidth(420)
    await nextTick()
    expect(p.nestedGridClass()).toContain('grid-cols-2')

    p.setWidth(300)
    await nextTick()
    expect(p.nestedGridClass()).toBe('flex flex-col gap-1')
  })
})

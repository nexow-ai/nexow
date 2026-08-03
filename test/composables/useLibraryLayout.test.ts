import { describe, expect, it } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import { defineComponent, h, nextTick } from 'vue'

// useLibraryLayout is the ONE responsive rule the widgets panel obeys. The item
// SHAPE no longer moves with the width — every tab renders the same dense line —
// so what is left is the columns: the middle metadata column appears once the
// panel is wide enough to carry it without squeezing the title.

interface Probe {
  showMeta: () => boolean
  listClass: () => string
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
        listClass: () => l.listClass,
        setWidth: (px) => setWidth('library', px)
      }
      return () => h('div')
    }
  })
  await mountSuspended(Harness)
  return probe
}

describe('useLibraryLayout', () => {
  it('keeps the metadata column out of a narrow panel', async () => {
    const p = await mountLayout()
    p.setWidth(320)
    await nextTick()

    expect(p.showMeta()).toBe(false)
  })

  // An off-by-one here is a column that appears while the title is still being
  // squeezed, so pin both sides of the step.
  it('adds the metadata column exactly at its threshold', async () => {
    const p = await mountLayout()

    for (const [width, expected] of [
      [419, false],
      [420, true],
      [960, true]
    ] as const) {
      p.setWidth(width)
      await nextTick()
      expect(p.showMeta(), `${width}px`).toBe(expected)
    }
  })

  it('drops the column again when the panel is narrowed', async () => {
    const p = await mountLayout()
    p.setWidth(700)
    await nextTick()
    expect(p.showMeta()).toBe(true)

    p.setWidth(300)
    await nextTick()
    expect(p.showMeta()).toBe(false)
  })

  // The lines carry their own hover tint and no border, so the container must not
  // space them out — a gap between them breaks the list into cards again.
  it('stacks the lines with no gap', async () => {
    const p = await mountLayout()

    expect(p.listClass()).toBe('flex flex-col')
  })

  // On a phone the panel is a full-viewport overlay, so it can be wider than any
  // desktop column — the rule has to follow the real width, not the stored one.
  it('follows the viewport width on small screens', async () => {
    const p = await mountLayout()
    p.setWidth(320)
    useState('nexow-panels-small-screen').value = true
    useState('nexow-panels-viewport-w').value = 430
    await nextTick()

    expect(p.showMeta()).toBe(true)

    // Restore, so a later file in this worker doesn't inherit a phone viewport.
    useState('nexow-panels-small-screen').value = false
  })
})

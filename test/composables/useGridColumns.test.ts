// @vitest-environment nuxt
//
// useGridColumns turns a container's width into a column count. The point of this suite is
// HOW it learns the width: reading `clientWidth` from a watcher that fires the moment the
// grid is inserted forces a style + layout pass over the freshly built cards (measured at
// 233 ms on the Marketplace's first open), so with a ResizeObserver available it must
// never read layout itself — the observer reports the size, in the rendering step.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { defineComponent, h, nextTick, ref, type Ref } from 'vue'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import { useGridColumns, type GridColumnsOptions } from '~/composables/marketplace/useGridColumns'

type RoCallback = (entries: { contentRect: { width: number } }[]) => void

class FakeResizeObserver {
  static instances: FakeResizeObserver[] = []
  observed = new Set<Element>()
  constructor(public cb: RoCallback) { FakeResizeObserver.instances.push(this) }
  observe(el: Element) { this.observed.add(el) }
  unobserve(el: Element) { this.observed.delete(el) }
  disconnect() { this.observed.clear() }
  report(width: number) { this.cb([{ contentRect: { width } }]) }
}

let clientWidthReads = 0
let restore: (() => void) | null = null

beforeEach(() => {
  FakeResizeObserver.instances = []
  clientWidthReads = 0
  // happy-dom defines clientWidth on HTMLElement.prototype itself, so a stub on
  // Element.prototype would be shadowed and every "never reads" assertion would pass
  // vacuously. The sanity test below proves this stub really intercepts.
  const proto = HTMLElement.prototype
  const orig = Object.getOwnPropertyDescriptor(proto, 'clientWidth')
  Object.defineProperty(proto, 'clientWidth', {
    configurable: true,
    get() { clientWidthReads += 1; return 600 }
  })
  restore = () => {
    if (orig) Object.defineProperty(proto, 'clientWidth', orig)
    else delete (proto as unknown as Record<string, unknown>).clientWidth
  }
})

afterEach(() => {
  restore?.()
  vi.unstubAllGlobals()
})

it('test double: the clientWidth stub intercepts reads (so "never reads" means something)', () => {
  const el = document.createElement('div')
  expect(el.clientWidth).toBe(600)
  expect(clientWidthReads).toBe(1)
})

/** Mounts a component that owns a grid element and exposes the composable's result. */
async function mountGrid(options: GridColumnsOptions = {}, show: Ref<boolean> = ref(true)) {
  let columns!: Ref<number>
  const el = ref<HTMLElement | null>(null)
  const Comp = defineComponent({
    setup() {
      ;({ columns } = useGridColumns(el, options))
      return () => (show.value ? h('div', { ref: el, class: 'grid' }) : h('span'))
    }
  })
  const wrapper = await mountSuspended(Comp)
  await nextTick()
  return { wrapper, columns: () => columns.value, show }
}

describe('useGridColumns with a ResizeObserver', () => {
  beforeEach(() => { vi.stubGlobal('ResizeObserver', FakeResizeObserver) })

  it('never reads clientWidth — the size comes from the observer', async () => {
    const { columns } = await mountGrid({ minCardPx: 240, gapPx: 6 })
    expect(clientWidthReads).toBe(0)

    FakeResizeObserver.instances[0]!.report(600)
    await nextTick()
    // floor((600 + 6) / (240 + 6)) = 2
    expect(columns()).toBe(2)
    expect(clientWidthReads).toBe(0)
  })

  it('observes the grid element and follows its width as it changes', async () => {
    const { columns } = await mountGrid({ minCardPx: 240, gapPx: 6 })
    const ro = FakeResizeObserver.instances[0]!
    expect(ro.observed.size).toBe(1)

    ro.report(250)
    await nextTick()
    expect(columns()).toBe(1)
    ro.report(900)
    await nextTick()
    expect(columns()).toBe(3) // capped at MAX_TILE_SPAN
    ro.report(5000)
    await nextTick()
    expect(columns()).toBe(3)
  })

  it('keeps the last width when the grid element is swapped, instead of dropping to one column', async () => {
    const show = ref(true)
    const { columns } = await mountGrid({ minCardPx: 240, gapPx: 6 }, show)
    const ro = FakeResizeObserver.instances[0]!
    ro.report(900)
    await nextTick()
    expect(columns()).toBe(3)

    show.value = false // the grid element goes away…
    await nextTick()
    expect(columns()).toBe(3) // …and the last known width survives until a new one is reported
    expect(ro.observed.size).toBe(0)

    show.value = true
    await nextTick()
    expect(ro.observed.size).toBe(1)
    expect(columns()).toBe(3)
    expect(clientWidthReads).toBe(0)
  })
})

describe('useGridColumns without a ResizeObserver', () => {
  beforeEach(() => { vi.stubGlobal('ResizeObserver', undefined) })

  it('still measures once, so it does not assume a single column forever', async () => {
    const { columns } = await mountGrid({ minCardPx: 240, gapPx: 6 })
    expect(clientWidthReads).toBeGreaterThan(0)
    expect(columns()).toBe(2) // clientWidth stub = 600
  })
})

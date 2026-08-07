import { describe, it, expect, beforeEach } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import BoardElementBox from '~/components/dashboard/BoardElementBox.vue'
import { CANVAS_CONTEXT_KEY } from '~/composables/widgets/useCanvasContext'
import { useDashboards, type Dashboard } from '~/composables/widgets/useDashboards'
import type { BoardElement } from '~/utils/dashboard/boardElement'
import type { Rect } from '~/utils/dashboard/layout'

// A board element renders from its canvas fractions on the free layout, and from
// the flow rect while the canvas is reflowing (a phone). The second case is the
// one that keeps media inserted on a phone visible ON that phone.
function photo(): BoardElement {
  return { id: 'photo', kind: 'image', fx: 0.1, fy: 0.2, fw: 0.3, fh: 0.25, src: 'https://x/y.png' }
}

async function mount(opts: { element?: BoardElement; reflowRect?: Rect } = {}) {
  const { addDashboard } = useDashboards()
  const dashboard: Dashboard = addDashboard()
  const element = opts.element ?? photo()
  dashboard.boardElements = [element]

  const wrapper = await mountSuspended(BoardElementBox, {
    props: { element, dashboardId: dashboard.id, selected: true },
    global: {
      provide: {
        [CANVAS_CONTEXT_KEY]: {
          size: ref({ w: 1000, h: 800 }),
          contentSize: ref({ w: 1000, h: 800 }),
          allowXScroll: ref(false),
          allowYScroll: ref(false),
          topLevelItems: ref([]),
          reflow: ref(!!opts.reflowRect),
          reflowRects: ref(new Map(opts.reflowRect ? [[element.id, opts.reflowRect]] : [])),
          toContentPoint: () => null,
          edgeAutoScroll: () => {}
        }
      }
    }
  })
  return { wrapper, element, dashboard }
}

/** Let the drag's rAF-coalesced write land (or prove that none was queued). */
function nextFrames(): Promise<void> {
  return new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())))
}

describe('BoardElementBox', () => {
  beforeEach(() => {
    useDashboards().dashboards.value.splice(0)
  })

  it('renders at the pixel geometry derived from fractions * canvas size', async () => {
    const { wrapper } = await mount()
    const style = wrapper.find('div.group\\/board').attributes('style') ?? ''
    expect(style).toContain('left: 100px')
    expect(style).toContain('top: 160px')
    expect(style).toContain('width: 300px')
    expect(style).toContain('height: 200px')
  })

  it('renders from its flow rect while the canvas reflows', async () => {
    const { wrapper } = await mount({ reflowRect: { x: 0, y: 480, w: 366, h: 240 } })
    const style = wrapper.find('div.group\\/board').attributes('style') ?? ''
    expect(style).toContain('left: 0px')
    expect(style).toContain('top: 480px')
    expect(style).toContain('width: 366px')
    expect(style).toContain('height: 240px')
  })

  it('drags on the free canvas, writing its canvas fractions', async () => {
    const { wrapper, element } = await mount()
    const root = wrapper.find('div.group\\/board')

    await root.trigger('pointerdown', { button: 0, clientX: 200, clientY: 200 })
    await root.trigger('pointermove', { clientX: 300, clientY: 280 })
    await nextFrames()

    expect(element.fx).toBeCloseTo(0.2, 5) // +100px over a 1000px canvas
    expect(element.fy).toBeCloseTo(0.3, 5) // +80px over an 800px canvas
  })

  it('refuses to drag while stacked, so a phone gesture never moves it on a desktop', async () => {
    const { wrapper, element } = await mount({ reflowRect: { x: 0, y: 480, w: 366, h: 240 } })
    const root = wrapper.find('div.group\\/board')

    await root.trigger('pointerdown', { button: 0, clientX: 200, clientY: 200 })
    await root.trigger('pointermove', { clientX: 300, clientY: 280 })
    await nextFrames()

    expect(element.fx).toBe(0.1)
    expect(element.fy).toBe(0.2)
    expect(root.classes()).not.toContain('cursor-move')
  })

  it('hides the resize grips while stacked — the flow owns the size', async () => {
    const free = await mount()
    expect(free.wrapper.findAll('[data-board-grip]').length).toBeGreaterThan(0)

    const stacked = await mount({ reflowRect: { x: 0, y: 480, w: 366, h: 240 } })
    expect(stacked.wrapper.findAll('[data-board-grip]')).toHaveLength(0)
  })
})

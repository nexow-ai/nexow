import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { computed, nextTick } from 'vue'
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

async function mount(opts: { element?: BoardElement; reflowRect?: Rect; zoom?: number; others?: BoardElement[]; identityPoint?: boolean } = {}) {
  const { addDashboard } = useDashboards()
  const dashboard: Dashboard = addDashboard()
  const element = opts.element ?? photo()
  dashboard.boardElements = [element, ...(opts.others ?? [])]
  // The live list (reactive through the store), as DashboardCanvas provides it.
  const board = computed(() => useDashboards().dashboards.value.find((d) => d.id === dashboard.id)?.boardElements ?? [])
  const boxes = computed(() => new Map(board.value.map((e) => [e.id, e])))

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
          zoom: ref(opts.zoom ?? 1),
          view: ref({ x: 0, y: 0, w: 1000, h: 800 }),
          boardElements: board,
          boardBoxes: boxes,
          // Client px = content px when asked (no scroll, no zoom), else unconvertible.
          toContentPoint: opts.identityPoint ? (x: number, y: number) => ({ x, y }) : () => null,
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

  it('follows the pointer at any zoom: screen px are divided by the zoom', async () => {
    const { wrapper, element } = await mount({ zoom: 0.5 })
    const root = wrapper.find('div.group\\/board')

    await root.trigger('pointerdown', { button: 0, clientX: 200, clientY: 200 })
    await root.trigger('pointermove', { clientX: 250, clientY: 240 })
    await nextFrames()

    expect(element.fx).toBeCloseTo(0.2, 5) // 50 screen px at 50% = 100 content px
    expect(element.fy).toBeCloseTo(0.3, 5)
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

  it('offers four labelled edge strips and four corner dots to resize', async () => {
    const { wrapper } = await mount()
    const edges = wrapper.findAll('[data-board-grip][role="separator"]')
    expect(edges.map((g) => g.attributes('aria-orientation'))).toEqual(['horizontal', 'vertical', 'horizontal', 'vertical'])
    expect(edges.every((g) => !!g.attributes('aria-label'))).toBe(true)
    expect(wrapper.findAll('[data-board-grip].grip-corner')).toHaveLength(4)
  })

  it('hides the resize grips while stacked — the flow owns the size', async () => {
    const free = await mount()
    expect(free.wrapper.findAll('[data-board-grip]').length).toBeGreaterThan(0)

    const stacked = await mount({ reflowRect: { x: 0, y: 480, w: 366, h: 240 } })
    expect(stacked.wrapper.findAll('[data-board-grip]')).toHaveLength(0)
  })

  it('draws a bound arrow between its boxes and re-routes when one moves', async () => {
    const a: BoardElement = { id: 'a', kind: 'rect', fx: 0.1, fy: 0.1, fw: 0.1, fh: 0.1 }
    const b: BoardElement = { id: 'b', kind: 'rect', fx: 0.6, fy: 0.1, fw: 0.1, fh: 0.1 }
    const arrow: BoardElement = { id: 'ar', kind: 'arrow', fx: 0, fy: 0, fw: 0.05, fh: 0.05, from: { id: 'a' }, to: { id: 'b' } }
    const { wrapper, dashboard } = await mount({ element: arrow, others: [a, b] })
    const left = () => Number.parseFloat(/left: ([\d.-]+)px/.exec(wrapper.find('div.group\\/board').attributes('style') ?? '')![1]!)
    const width = () => Number.parseFloat(/width: ([\d.-]+)px/.exec(wrapper.find('div.group\\/board').attributes('style') ?? '')![1]!)
    // From a's right edge (200px) to b's left edge (600px), plus stroke room.
    expect(left()).toBeLessThan(200)
    expect(left() + width()).toBeGreaterThan(600)
    expect(wrapper.find('path[marker-end]').exists()).toBe(true)

    useDashboards().updateBoardElement(dashboard.id, 'b', { fx: 0.8 })
    await nextTick()
    expect(left() + width()).toBeGreaterThan(800)
  })

  it('will not drag a bound arrow — its boxes own its geometry', async () => {
    const a: BoardElement = { id: 'a', kind: 'rect', fx: 0.1, fy: 0.1, fw: 0.1, fh: 0.1 }
    const b: BoardElement = { id: 'b', kind: 'rect', fx: 0.6, fy: 0.1, fw: 0.1, fh: 0.1 }
    const arrow: BoardElement = { id: 'ar', kind: 'arrow', fx: 0.3, fy: 0.3, fw: 0.05, fh: 0.05, from: { id: 'a' }, to: { id: 'b' } }
    const { wrapper, element } = await mount({ element: arrow, others: [a, b] })
    const root = wrapper.find('div.group\\/board')
    await root.trigger('pointerdown', { button: 0, clientX: 200, clientY: 200 })
    await root.trigger('pointermove', { clientX: 300, clientY: 280 })
    await nextFrames()
    expect(element.fx).toBe(0.3)
  })

  it('drags what sits inside a frame along with it', async () => {
    const frame: BoardElement = { id: 'f', kind: 'frame', fx: 0.1, fy: 0.1, fw: 0.5, fh: 0.5 }
    const inside: BoardElement = { id: 'in', kind: 'note', fx: 0.2, fy: 0.2, fw: 0.1, fh: 0.1 }
    const outside: BoardElement = { id: 'out', kind: 'note', fx: 0.7, fy: 0.7, fw: 0.1, fh: 0.1 }
    const { wrapper } = await mount({ element: frame, others: [inside, outside] })
    const root = wrapper.find('div.group\\/board')
    await root.trigger('pointerdown', { button: 0, clientX: 200, clientY: 200 })
    await root.trigger('pointermove', { clientX: 300, clientY: 280 })
    await nextFrames()
    expect(frame.fx).toBeCloseTo(0.2, 5)
    expect(inside.fx).toBeCloseTo(0.3, 5)
    expect(inside.fy).toBeCloseTo(0.3, 5)
    expect(outside.fx).toBe(0.7)
  })

  it('ticks a checklist item in place', async () => {
    const list: BoardElement = { id: 'cl', kind: 'checklist', fx: 0.1, fy: 0.1, fw: 0.3, fh: 0.3, content: '- [ ] one\n- [ ] two' }
    const { wrapper, element } = await mount({ element: list })
    const boxes = wrapper.findAll('button[aria-pressed]')
    expect(boxes).toHaveLength(2)
    await boxes[1]!.trigger('click')
    expect(element.content).toBe('- [ ] one\n- [x] two')
  })

  it('turns a rotated element and offers the rotate handle', async () => {
    const { wrapper } = await mount({ element: { ...photo(), rotation: 30 } })
    expect(wrapper.find('div.group\\/board').attributes('style')).toContain('rotate(30deg)')
    expect(wrapper.find('[data-board-grip][role="slider"]').exists()).toBe(true)
  })

  it('resizes a turned box along its own axes, keeping the opposite edge in place', async () => {
    // Turned 90°: its own x axis points down the screen.
    const { wrapper, element } = await mount({ element: { ...photo(), rotation: 90 }, identityPoint: true })
    const right = wrapper.findAll('[data-board-grip][aria-orientation="vertical"]')[0]!
    await right.trigger('pointerdown', { button: 0, clientX: 500, clientY: 500 })
    await right.trigger('pointermove', { clientX: 500, clientY: 580 })
    await nextFrames()
    expect(element.fw).toBeCloseTo(0.38, 5) // +80px along its own x = down the screen
    expect(element.fh).toBeCloseTo(0.25, 5)
    // The centre moved 40px down the screen, so the left (top on screen) edge stayed put.
    expect((element.fx + element.fw / 2) * 1000).toBeCloseTo(250, 3)
    expect((element.fy + element.fh / 2) * 800).toBeCloseTo(260 + 40, 3)
  })

  it('draws a pen stroke from its points, hit on the stroke only', async () => {
    const { wrapper } = await mount({ element: { id: 'ink', kind: 'draw', fx: 0.1, fy: 0.1, fw: 0.2, fh: 0.1, points: [0, 0, 0.5, 1, 1, 0], thickness: 3 } })
    expect(wrapper.find('div.group\\/board').classes()).toContain('pointer-events-none')
    const paths = wrapper.findAll('svg path')
    expect(paths.some((p) => p.attributes('d') === 'M0,0 Q100,80 150,40 L200,0')).toBe(true)
  })

  it('draws the new shapes as a path', async () => {
    const { wrapper } = await mount({ element: { id: 'd', kind: 'diamond', fx: 0.1, fy: 0.1, fw: 0.2, fh: 0.2 } })
    expect(wrapper.find('svg path').attributes('d')).toMatch(/^M/)
  })

  it('re-attaches a line end dragged onto another box', async () => {
    const a: BoardElement = { id: 'a', kind: 'rect', fx: 0.1, fy: 0.1, fw: 0.1, fh: 0.1 }
    const b: BoardElement = { id: 'b', kind: 'rect', fx: 0.6, fy: 0.1, fw: 0.1, fh: 0.1 }
    const c: BoardElement = { id: 'c', kind: 'rect', fx: 0.6, fy: 0.6, fw: 0.1, fh: 0.1 }
    const arrow: BoardElement = { id: 'ar', kind: 'arrow', fx: 0, fy: 0, fw: 0.05, fh: 0.05, from: { id: 'a' }, to: { id: 'b' } }
    const { wrapper, element } = await mount({ element: arrow, others: [a, b, c], identityPoint: true })
    const handles = wrapper.findAll('[data-board-grip][role="button"]')
    const to = handles[1]!
    // c spans 600–700 × 480–560 px on the 1000×800 canvas.
    await to.trigger('pointerdown', { button: 0, clientX: 600, clientY: 100, pointerId: 1 })
    await to.trigger('pointermove', { clientX: 640, clientY: 300, pointerId: 1 })
    await to.trigger('pointermove', { clientX: 650, clientY: 520, pointerId: 1 })
    await to.trigger('pointerup', { clientX: 650, clientY: 520, pointerId: 1 })
    expect(element.to).toEqual({ id: 'c' })
    expect(element.from).toEqual({ id: 'a' })
  })

  it('turns a legacy line into a bound one on the first end drag, keeping its other end', async () => {
    const line: BoardElement = { id: 'l', kind: 'line', fx: 0.1, fy: 0.1, fw: 0.2, fh: 0.1, dir: 'h' }
    const { wrapper, element } = await mount({ element: line, identityPoint: true })
    const from = wrapper.findAll('[data-board-grip][role="button"]')[0]!
    await from.trigger('pointerdown', { button: 0, clientX: 110, clientY: 120, pointerId: 1 })
    await from.trigger('pointermove', { clientX: 50, clientY: 400, pointerId: 1 })
    await from.trigger('pointerup', { clientX: 50, clientY: 400, pointerId: 1 })
    expect(element.from).toEqual({ x: 0.05, y: 0.5 })
    expect(element.to).toMatchObject({ x: expect.any(Number), y: expect.any(Number) })
    expect((element.to as { x: number }).x).toBeGreaterThan(0.25)
  })
})

// The floating style toolbar of a selected element: every button writes through the
// dashboard store, so it persists, syncs and undoes with the rest of the layout.
describe('BoardElementBox toolbar', () => {
  beforeEach(() => {
    useDashboards().dashboards.value.splice(0)
  })

  const btn = (wrapper: Awaited<ReturnType<typeof mount>>['wrapper'], label: string) => wrapper.find(`button[aria-label="${label}"]`)
  const elementsOf = (id: string) => useDashboards().dashboards.value.find((d) => d.id === id)?.boardElements ?? []
  /** Mount with the store's reactive element as the prop, as DashboardCanvas passes it,
   *  so a write through the store re-renders the toolbar. */
  async function mountLive(opts: Parameters<typeof mount>[0] = {}) {
    const m = await mount(opts)
    const element = elementsOf(m.dashboard.id).find((e) => e.id === m.element.id)!
    await m.wrapper.setProps({ element })
    return { ...m, element }
  }

  it('steps the text size and colours a text element, but offers no stroke controls', async () => {
    const { wrapper, element } = await mountLive({ element: { id: 'tx', kind: 'text', fx: 0.1, fy: 0.1, fw: 0.2, fh: 0.1, content: 'hi', fontSize: 16 } })
    await btn(wrapper, 'Bigger text').trigger('click')
    expect(element.fontSize).toBe(18)
    await btn(wrapper, 'Smaller text').trigger('click')
    await btn(wrapper, 'Smaller text').trigger('click')
    expect(element.fontSize).toBe(14)
    const swatches = wrapper.findAll('button[aria-label="Color"]')
    expect(swatches).toHaveLength(7)
    await swatches[1]!.trigger('click')
    expect(element.color).toBe('#ef4444')
    expect(btn(wrapper, 'Thicker stroke').exists()).toBe(false)
    expect(btn(wrapper, 'Toggle fill').exists()).toBe(false)
  })

  it('offers paper colours on a sticky note', async () => {
    const { wrapper } = await mountLive({ element: { id: 'n', kind: 'note', fx: 0.1, fy: 0.1, fw: 0.2, fh: 0.2 } })
    expect(wrapper.findAll('button[aria-label="Color"]')).toHaveLength(6)
  })

  it('fills a shape and steps its stroke within bounds', async () => {
    const { wrapper, element } = await mountLive({ element: { id: 'sh', kind: 'rect', fx: 0.1, fy: 0.1, fw: 0.2, fh: 0.2, thickness: 11 } as BoardElement })
    await btn(wrapper, 'Toggle fill').trigger('click')
    expect(element.filled).toBe(true)
    await btn(wrapper, 'Thicker stroke').trigger('click')
    await btn(wrapper, 'Thicker stroke').trigger('click')
    expect(element.thickness).toBe(12)
    await btn(wrapper, 'Thinner stroke').trigger('click')
    expect(element.thickness).toBe(11)
  })

  it('turns a free line and cycles its arrowheads', async () => {
    const { wrapper, element } = await mountLive({ element: { id: 'ln', kind: 'arrow', fx: 0.1, fy: 0.1, fw: 0.2, fh: 0.1 } as BoardElement })
    expect(btn(wrapper, 'Route: straight, elbow, curve').exists()).toBe(false)
    await btn(wrapper, 'Rotate').trigger('click')
    expect(element.dir).toBe('dd')
    await btn(wrapper, 'Arrowheads').trigger('click')
    expect(element.head).toBe('start')
  })

  it('sets a link card URL from its field', async () => {
    const { wrapper, element } = await mountLive({ element: { id: 'lk', kind: 'link', fx: 0.1, fy: 0.1, fw: 0.2, fh: 0.1, content: 'mine' } as BoardElement })
    const input = wrapper.find('input[type="url"]')
    await input.setValue(' https://example.com ')
    expect(element.src).toBe('https://example.com')
  })

  it('gives media a replace button instead of text controls', async () => {
    const { wrapper } = await mountLive()
    expect(btn(wrapper, 'Replace').exists()).toBe(true)
    expect(btn(wrapper, 'Bigger text').exists()).toBe(false)
    expect(wrapper.findAll('button[aria-label="Color"]')).toHaveLength(0)
  })

  it('reorders, lifts above widgets, locks and unlocks', async () => {
    const other: BoardElement = { id: 'other', kind: 'text', fx: 0.5, fy: 0.5, fw: 0.1, fh: 0.1 }
    const { wrapper, element, dashboard } = await mountLive({ others: [other] })
    await btn(wrapper, 'Bring to front').trigger('click')
    expect(elementsOf(dashboard.id).map((e) => e.id)).toEqual(['other', 'photo'])
    await btn(wrapper, 'Send to back').trigger('click')
    expect(elementsOf(dashboard.id).map((e) => e.id)).toEqual(['photo', 'other'])
    await btn(wrapper, 'Bring above widgets').trigger('click')
    expect(element.above).toBe(true)
    expect(btn(wrapper, 'Send under widgets').exists()).toBe(true)
    await btn(wrapper, 'Lock element').trigger('click')
    expect(element.locked).toBe(true)
    // A locked element's toolbar holds only the way back.
    expect(wrapper.findAll('[data-board-tool] button')).toHaveLength(1)
    await btn(wrapper, 'Unlock element').trigger('click')
    expect(element.locked).toBe(false)
  })

  it('deletes the element', async () => {
    const { wrapper, dashboard } = await mountLive()
    await btn(wrapper, 'Delete element').trigger('click')
    expect(elementsOf(dashboard.id)).toHaveLength(0)
  })

  it('hides while several elements are selected or the screen is locked', async () => {
    const { wrapper } = await mountLive()
    expect(wrapper.find('[data-board-tool]').exists()).toBe(true)
    await wrapper.setProps({ solo: false })
    expect(wrapper.find('[data-board-tool]').exists()).toBe(false)
    await wrapper.setProps({ solo: true, locked: true })
    expect(wrapper.find('[data-board-tool]').exists()).toBe(false)
  })
})

// An uploaded clip: quick play over the frame, a chrome row for loop / mute / the native
// bar, and a pause as soon as the element is deselected.
describe('BoardElementBox video', () => {
  const clip: BoardElement = { id: 'clip', kind: 'video', fx: 0.1, fy: 0.1, fw: 0.3, fh: 0.3, src: 'https://x/clip.mp4' }
  let play: ReturnType<typeof vi.spyOn>
  let pause: ReturnType<typeof vi.spyOn>

  beforeEach(() => {
    useDashboards().dashboards.value.splice(0)
    play = vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue()
    pause = vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {})
  })
  afterEach(() => vi.restoreAllMocks())

  it('plays from the quick button and follows the clip into its pause label', async () => {
    const { wrapper } = await mount({ element: clip })
    expect(wrapper.find('video').attributes('src')).toBe('https://x/clip.mp4')
    await wrapper.find('button[data-board-tool][aria-label="Play"]').trigger('click')
    expect(play).toHaveBeenCalledTimes(1)
    await wrapper.find('video').trigger('play')
    expect(wrapper.find('button[data-board-tool][aria-label="Pause"]').exists()).toBe(true)
    // The toolbar's play button reads the same state.
    expect(wrapper.find('[data-board-tool] button[aria-label="Pause"]').exists()).toBe(true)
  })

  it('plays on double-click', async () => {
    const { wrapper } = await mount({ element: clip })
    await wrapper.find('div.group\\/board').trigger('dblclick')
    expect(play).toHaveBeenCalledTimes(1)
  })

  it('loops and mutes from its chrome', async () => {
    const { wrapper } = await mount({ element: clip })
    await wrapper.find('button[aria-label="Loop"]').trigger('click')
    expect(wrapper.find('button[aria-label="Stop looping"]').attributes('aria-pressed')).toBe('true')
    expect((wrapper.find('video').element as HTMLVideoElement).loop).toBe(true)
    await wrapper.find('button[aria-label="Mute"]').trigger('click')
    expect(wrapper.find('button[aria-label="Unmute"]').attributes('aria-pressed')).toBe('true')
    expect((wrapper.find('video').element as HTMLVideoElement).muted).toBe(true)
  })

  it('opens the native bar in place of its own chrome', async () => {
    const { wrapper } = await mount({ element: clip })
    expect(wrapper.find('video').attributes('controls')).toBeUndefined()
    await wrapper.find('button[aria-label="Controls"]').trigger('click')
    expect(wrapper.find('video').attributes('controls')).toBeDefined()
    expect(wrapper.find('button[data-board-tool][aria-label="Play"]').exists()).toBe(false)
  })

  it('pauses and folds the native bar when deselected', async () => {
    const { wrapper } = await mount({ element: clip })
    await wrapper.find('button[aria-label="Controls"]').trigger('click')
    await wrapper.setProps({ selected: false })
    expect(pause).toHaveBeenCalled()
    expect(wrapper.find('video').attributes('controls')).toBeUndefined()
  })
})

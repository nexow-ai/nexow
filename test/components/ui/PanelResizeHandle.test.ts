// The seam between the canvas and a side panel. Panels live on the RIGHT, so
// dragging the grip leftwards WIDENS the panel — a naive `startWidth + delta`
// would make the panel shrink as you pull it open.
//
// The other reason this component exists is the full-screen layer it teleports
// while dragging: without it the widget iframes swallow the pointer the moment
// the cursor leaves the panel, and the drag appears to "lose focus" mid-gesture.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { ref, type Ref } from 'vue'
import { mockNuxtImport, mountSuspended } from '@nuxt/test-utils/runtime'
import PanelResizeHandle from '~/components/ui/PanelResizeHandle.vue'

interface HandleState {
  width: number
  isResizing: Ref<boolean>
  setWidth: ReturnType<typeof vi.fn>
}

const { state } = vi.hoisted(() => ({
  state: { width: 320, setWidth: vi.fn() } as unknown as HandleState
}))
state.isResizing = ref(false)

mockNuxtImport('usePanelBehavior', () => () => ({
  widthFor: () => state.width,
  setWidth: state.setWidth,
  isResizing: state.isResizing
}))

const mounted: { unmount: () => void }[] = []

beforeEach(() => {
  state.width = 320
  state.isResizing.value = false
  vi.clearAllMocks()
})

afterEach(() => {
  for (const wrapper of mounted.splice(0)) {
    try {
      wrapper.unmount()
    } catch {
      // Already unmounted by the case itself.
    }
  }
  document.body.innerHTML = ''
})

async function mount() {
  const wrapper = await mountSuspended(PanelResizeHandle, {
    props: { panelId: 'library' },
    attachTo: document.body
  })
  mounted.push(wrapper)
  return wrapper
}

const grip = (w: Awaited<ReturnType<typeof mount>>) => w.find('[role="separator"]')

function pointer(type: string, clientX: number) {
  const e = new Event(type, { bubbles: true, cancelable: true }) as Event & { clientX: number }
  e.clientX = clientX
  return e
}

/** Start a drag at x, returning a mover for subsequent positions. */
async function startDrag(w: Awaited<ReturnType<typeof mount>>, x = 500) {
  await grip(w).trigger('pointerdown', { clientX: x })
  return (to: number) => window.dispatchEvent(pointer('pointermove', to))
}

// The handle is rAF-throttled (see useWidgetDrag.ts's flushFrame pattern), so
// setWidth fires on the next frame rather than synchronously during pointermove.
function flushFrame() {
  return new Promise<void>((resolve) => requestAnimationFrame(() => resolve()))
}

/** The teleported drag shield, if any. */
const shield = () => document.querySelector('.fixed.inset-0.cursor-col-resize')

describe('PanelResizeHandle', () => {
  it('announces itself as a vertical separator', async () => {
    const wrapper = await mount()

    expect(grip(wrapper).attributes('aria-orientation')).toBe('vertical')
    expect(grip(wrapper).classes()).toContain('cursor-col-resize')
  })

  describe('dragging', () => {
    // Panels are on the right: pulling the seam LEFT makes the panel wider.
    it('widens the panel as the grip moves left', async () => {
      const wrapper = await mount()
      const move = await startDrag(wrapper, 500)

      move(440)
      await flushFrame()
      expect(state.setWidth).toHaveBeenCalledWith('library', 380)
    })

    it('narrows the panel as the grip moves right', async () => {
      const wrapper = await mount()
      const move = await startDrag(wrapper, 500)

      move(560)
      await flushFrame()
      expect(state.setWidth).toHaveBeenCalledWith('library', 260)
    })

    // Every move is measured from where the drag STARTED, not from the last
    // position — accumulating deltas would drift as the pointer is sampled.
    // Flushed individually: moves within the same frame coalesce to one write
    // (see the rAF-throttling test below), so this checks the per-frame math.
    it('measures every move against the start of the gesture', async () => {
      const wrapper = await mount()
      const move = await startDrag(wrapper, 500)

      move(480)
      await flushFrame()
      move(460)
      await flushFrame()
      move(490)
      await flushFrame()

      expect(state.setWidth.mock.calls.map(c => c[1])).toEqual([340, 360, 330])
    })

    // High-rate pointer devices can fire several moves per frame; only the
    // latest should reach setWidth once the frame flushes.
    it('coalesces multiple moves within the same frame into one write', async () => {
      const wrapper = await mount()
      const move = await startDrag(wrapper, 500)

      move(480)
      move(460)
      move(490)
      await flushFrame()

      expect(state.setWidth).toHaveBeenCalledTimes(1)
      expect(state.setWidth).toHaveBeenCalledWith('library', 330)
    })

    // Text selection during a drag leaves the page highlighted afterwards.
    it('suppresses the browser\'s own drag behaviour', async () => {
      const wrapper = await mount()
      const e = pointer('pointerdown', 500)
      grip(wrapper).element.dispatchEvent(e)

      expect(e.defaultPrevented).toBe(true)
    })

    it('stops resizing once the pointer is released', async () => {
      const wrapper = await mount()
      const move = await startDrag(wrapper, 500)

      window.dispatchEvent(pointer('pointerup', 400))
      state.setWidth.mockClear()
      move(300)

      expect(state.setWidth).not.toHaveBeenCalled()
    })

    // A pointercancel (a phone's scroll takeover, a lost capture) has to end the
    // drag too, or the panel keeps following a pointer that is gone.
    it('stops resizing on a cancelled gesture', async () => {
      const wrapper = await mount()
      const move = await startDrag(wrapper, 500)

      window.dispatchEvent(pointer('pointercancel', 400))
      state.setWidth.mockClear()
      move(300)

      expect(state.setWidth).not.toHaveBeenCalled()
    })

    // A handle torn down mid-drag (the panel closed) must not leave window
    // listeners resizing a panel that is gone.
    it('stops resizing when the handle goes away mid-drag', async () => {
      const wrapper = await mount()
      const move = await startDrag(wrapper, 500)

      wrapper.unmount()
      state.setWidth.mockClear()
      move(300)

      expect(state.setWidth).not.toHaveBeenCalled()
      expect(state.isResizing.value).toBe(false)
    })
  })

  describe('the drag shield', () => {
    // Without it the widget iframes eat the pointer as soon as it leaves the
    // panel, and the drag reads as having lost focus.
    it('covers the iframes only while dragging', async () => {
      const wrapper = await mount()
      expect(shield()).toBeNull()

      await startDrag(wrapper)
      expect(shield()).toBeTruthy()

      window.dispatchEvent(pointer('pointerup', 400))
      await wrapper.vm.$nextTick()
      expect(shield()).toBeNull()
    })

    // The app-wide flag is what suspends other pointer work (canvas drags,
    // hover previews) for the duration.
    it('raises the app-wide resizing flag for the duration', async () => {
      const wrapper = await mount()
      expect(state.isResizing.value).toBe(false)

      await startDrag(wrapper)
      expect(state.isResizing.value).toBe(true)

      window.dispatchEvent(pointer('pointerup', 400))
      expect(state.isResizing.value).toBe(false)
    })

    it('highlights the grip while it is being dragged', async () => {
      const wrapper = await mount()
      expect(wrapper.find('.text-dimmed').exists()).toBe(true)

      await startDrag(wrapper)
      expect(wrapper.find('.text-default').exists()).toBe(true)
    })
  })

  // A stray pointerup with no drag in progress must not clear a flag someone
  // else raised.
  it('ignores a release it never started', async () => {
    await mount()
    state.isResizing.value = true

    window.dispatchEvent(pointer('pointerup', 400))

    expect(state.isResizing.value).toBe(true)
  })
})

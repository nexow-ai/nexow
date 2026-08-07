// The ghost flyer: a widget thumbnail arcs from its canvas box into the Library
// toggle after the first version renders. Mounted once, globally, and teleported
// to <body>.
//
// What is worth pinning is the CLEANUP contract rather than the pixels. The
// request is shared state: if it is not cleared the flyer stays on screen
// forever, and if it is only cleared on the happy path then a cancelled
// animation (a screen switch mid-flight) strands it. Both paths have to end with
// clearRequest, and the target pulse has to fire so the Library button
// acknowledges what just landed in it.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { ref, type Ref } from 'vue'
import { mockNuxtImport, mountSuspended } from '@nuxt/test-utils/runtime'
import GhostFly from '~/components/widgets/GhostFly.vue'
import type { WidgetFlyRequest } from '~/composables/widgets/useWidgetFly'

interface FlyState {
  request: Ref<WidgetFlyRequest | null>
  clearRequest: ReturnType<typeof vi.fn>
  pulseTarget: ReturnType<typeof vi.fn>
}

const { state } = vi.hoisted(() => ({
  state: { clearRequest: vi.fn(), pulseTarget: vi.fn() } as unknown as FlyState
}))
state.request = ref<WidgetFlyRequest | null>(null)

mockNuxtImport('useWidgetFly', () => () => ({
  request: state.request,
  clearRequest: state.clearRequest,
  pulseTarget: state.pulseTarget
}))

/** A stand-in for the WAAPI animation the flyer drives. */
interface FakeAnim {
  keyframes: Keyframe[]
  options: KeyframeAnimationOptions
  finished: Promise<void>
  settle: () => void
  cancel: () => void
}

const anims: FakeAnim[] = []

function installAnimate() {
  Element.prototype.animate = function (keyframes: Keyframe[], options: KeyframeAnimationOptions) {
    let settle!: () => void
    let fail!: () => void
    const finished = new Promise<void>((resolve, reject) => {
      settle = resolve
      fail = () => reject(new Error('cancelled'))
    })
    // Nothing awaits a rejection until the component does; keep node quiet.
    finished.catch(() => {})
    const anim: FakeAnim = { keyframes, options, finished, settle, cancel: fail }
    anims.push(anim)
    return anim as unknown as Animation
  } as typeof Element.prototype.animate
}

const request = (over: Partial<WidgetFlyRequest> = {}): WidgetFlyRequest => ({
  dataUrl: 'data:image/png;base64,AAA',
  from: { x: 100, y: 400 },
  to: { x: 900, y: 60 },
  ...over
}) as WidgetFlyRequest

const mounted: { unmount: () => void }[] = []

beforeEach(() => {
  anims.length = 0
  state.request.value = null
  vi.clearAllMocks()
  installAnimate()
})

afterEach(() => {
  for (const wrapper of mounted.splice(0)) wrapper.unmount()
  document.body.innerHTML = ''
})

async function mount() {
  const wrapper = await mountSuspended(GhostFly, { attachTo: document.body })
  mounted.push(wrapper)
  return wrapper
}

/** Raise a request and wait for the flight to be under way. */
async function fly(req = request()) {
  const wrapper = await mount()
  state.request.value = req
  await vi.waitFor(() => expect(anims).toHaveLength(1))
  return wrapper
}

const ghost = () => document.querySelector('.widget-ghost-fly')

describe('GhostFly', () => {
  it('renders nothing until something asks to fly', async () => {
    await mount()

    expect(ghost()).toBeNull()
    expect(anims).toHaveLength(0)
  })

  it('shows the captured thumbnail at the widget it came from', async () => {
    await fly(request({ from: { x: 120, y: 340 } }))

    expect(document.querySelector('img')?.getAttribute('src')).toBe('data:image/png;base64,AAA')
    expect((ghost() as HTMLElement).style.left).toBe('120px')
    expect((ghost() as HTMLElement).style.top).toBe('340px')
  })

  // It is decoration over the canvas; catching a click would block the widget
  // underneath at exactly the moment the user is reaching for it.
  it('never intercepts a pointer', async () => {
    await fly()

    expect(ghost()!.classList).toContain('pointer-events-none')
  })

  describe('the arc', () => {
    it('flies from the widget to the target', async () => {
      await fly(request({ from: { x: 100, y: 400 }, to: { x: 900, y: 60 } }))
      const [first, , last] = anims[0]!.keyframes

      expect(first).toMatchObject({ left: '100px', top: '400px' })
      expect(last).toMatchObject({ left: '900px', top: '60px' })
    })

    // A lofted toss, not a straight line: the peak sits above the HIGHER of the
    // two endpoints, so the arc reads as a throw whichever way it travels.
    it('peaks above the higher endpoint', async () => {
      await fly(request({ from: { x: 100, y: 400 }, to: { x: 900, y: 60 } }))
      const mid = anims[0]!.keyframes[1]!

      expect(mid).toMatchObject({ left: '500px', top: '0px', offset: 0.55 })
    })

    it('peaks above the start when the target is lower', async () => {
      await fly(request({ from: { x: 0, y: 100 }, to: { x: 200, y: 500 } }))

      expect(anims[0]!.keyframes[1]).toMatchObject({ top: '40px' })
    })

    // It shrinks into the button and fades out — landing at full size would look
    // like it stopped rather than arrived.
    it('shrinks and fades as it lands', async () => {
      await fly()
      const last = anims[0]!.keyframes.at(-1)!

      expect(last.transform).toContain('scale(0.24)')
      expect(last.opacity).toBe(0)
    })

    it('holds its landing pose rather than snapping back', async () => {
      await fly()

      expect(anims[0]!.options.fill).toBe('forwards')
      expect(anims[0]!.options.duration).toBe(720)
    })
  })

  describe('cleanup', () => {
    // The request is shared state; leaving it set strands the ghost on screen.
    it('clears the request and pulses the target when it lands', async () => {
      await fly()
      anims[0]!.settle()
      await vi.waitFor(() => expect(state.clearRequest).toHaveBeenCalled())

      expect(state.pulseTarget).toHaveBeenCalled()
    })

    // A screen switch mid-flight cancels the animation; clearing only on success
    // would leave the flyer up for the rest of the session.
    it('still cleans up when the animation is cancelled', async () => {
      await fly()
      anims[0]!.cancel()
      await vi.waitFor(() => expect(state.clearRequest).toHaveBeenCalled())

      expect(state.pulseTarget).toHaveBeenCalled()
    })

    it('flies again for the next widget', async () => {
      await fly()
      anims[0]!.settle()
      await vi.waitFor(() => expect(state.clearRequest).toHaveBeenCalled())

      state.request.value = null
      await vi.waitFor(() => expect(ghost()).toBeNull())
      state.request.value = request({ from: { x: 5, y: 5 } })
      await vi.waitFor(() => expect(anims).toHaveLength(2))
    })
  })
})

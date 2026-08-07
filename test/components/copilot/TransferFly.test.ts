// The Copilot flyer: a widget screenshot or a data chip arcs into the prompt.
//
// The load-bearing difference from its sibling (widgets/GhostFly) is
// `onComplete`. That callback is what actually STAGES the attachment on the
// prompt — the animation is decoration, the callback is the transfer. So it has
// to fire on every path: a completed flight, a cancelled one, and the case where
// there is no element to animate at all. Miss any of those and the user watches
// a screenshot fly into a composer that never receives it.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { ref, type Ref } from 'vue'
import { mockNuxtImport, mountSuspended } from '@nuxt/test-utils/runtime'
import TransferFly from '~/components/copilot/TransferFly.vue'
import type { CopilotTransferRequest } from '~/composables/copilot/useCopilotTransfer'

interface FlyState {
  request: Ref<CopilotTransferRequest | null>
  clearRequest: ReturnType<typeof vi.fn>
  pulsePrompt: ReturnType<typeof vi.fn>
}

const { state } = vi.hoisted(() => ({
  state: { clearRequest: vi.fn(), pulsePrompt: vi.fn() } as unknown as FlyState
}))
state.request = ref<CopilotTransferRequest | null>(null)

mockNuxtImport('useCopilotTransfer', () => () => ({
  request: state.request,
  clearRequest: state.clearRequest,
  pulsePrompt: state.pulsePrompt
}))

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
    finished.catch(() => {})
    const anim: FakeAnim = { keyframes, options, finished, settle, cancel: fail }
    anims.push(anim)
    return anim as unknown as Animation
  } as typeof Element.prototype.animate
}

const onComplete = vi.fn()

const request = (over: Partial<CopilotTransferRequest> = {}): CopilotTransferRequest => ({
  kind: 'image',
  dataUrl: 'data:image/png;base64,AAA',
  from: { x: 100, y: 400 },
  to: { x: 800, y: 700 },
  onComplete,
  ...over
}) as CopilotTransferRequest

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
  const wrapper = await mountSuspended(TransferFly, { attachTo: document.body })
  mounted.push(wrapper)
  return wrapper
}

async function fly(req = request()) {
  const wrapper = await mount()
  state.request.value = req
  await vi.waitFor(() => expect(anims).toHaveLength(1))
  return wrapper
}

const flyer = () => document.querySelector('.copilot-transfer-fly')

describe('TransferFly', () => {
  it('renders nothing until something is transferred', async () => {
    await mount()

    expect(flyer()).toBeNull()
  })

  describe('what flies', () => {
    it('shows the screenshot for an image transfer', async () => {
      await fly()

      expect(document.querySelector('img')?.getAttribute('src')).toBe('data:image/png;base64,AAA')
    })

    // A data transfer has no picture; a braces chip says "structured data" where
    // a broken <img> would say nothing.
    it('shows a data chip for anything else', async () => {
      await fly(request({ kind: 'data', dataUrl: undefined }))

      expect(document.querySelector('img')).toBeNull()
      expect(document.querySelector('[name="i-lucide-braces"]')).toBeTruthy()
    })

    // An image transfer whose capture failed must not render a broken image.
    it('falls back to the chip when an image transfer has no capture', async () => {
      await fly(request({ dataUrl: '' }))

      expect(document.querySelector('img')).toBeNull()
      expect(document.querySelector('[name="i-lucide-braces"]')).toBeTruthy()
    })

    it('never intercepts a pointer', async () => {
      await fly()

      expect(flyer()!.classList).toContain('pointer-events-none')
    })
  })

  describe('the arc', () => {
    it('flies from the widget to the prompt', async () => {
      await fly(request({ from: { x: 100, y: 400 }, to: { x: 800, y: 700 } }))
      const [first, , last] = anims[0]!.keyframes

      expect(first).toMatchObject({ left: '100px', top: '400px' })
      expect(last).toMatchObject({ left: '800px', top: '700px' })
    })

    // The prompt sits at the bottom of the screen, so a straight line would read
    // as a drop; the peak above the higher endpoint keeps it a toss.
    it('peaks above the higher endpoint', async () => {
      await fly(request({ from: { x: 100, y: 400 }, to: { x: 800, y: 700 } }))

      expect(anims[0]!.keyframes[1]).toMatchObject({ left: '450px', top: '352px', offset: 0.55 })
    })

    it('shrinks into the prompt and fades', async () => {
      await fly()
      const last = anims[0]!.keyframes.at(-1)!

      expect(last.transform).toContain('scale(0.32)')
      expect(last.opacity).toBe(0)
    })

    it('holds its landing pose', async () => {
      await fly()

      expect(anims[0]!.options).toMatchObject({ duration: 700, fill: 'forwards' })
    })

    // The element is positioned by style rather than by a bound attribute, so the
    // first frame has to be written before the animation starts or it flashes at
    // the origin.
    it('places the flyer before it starts moving', async () => {
      await fly(request({ from: { x: 120, y: 340 } }))
      const el = flyer() as HTMLElement

      expect(el.style.left).toBe('120px')
      expect(el.style.top).toBe('340px')
    })
  })

  describe('staging the attachment', () => {
    // onComplete is the transfer; the animation is decoration.
    it('stages it and pulses the prompt when the flight lands', async () => {
      await fly()
      anims[0]!.settle()
      await vi.waitFor(() => expect(onComplete).toHaveBeenCalled())

      expect(state.pulsePrompt).toHaveBeenCalled()
      expect(state.clearRequest).toHaveBeenCalled()
    })

    // A panel closing mid-flight cancels the animation — the attachment the user
    // asked for must still arrive.
    it('stages it even when the animation is cancelled', async () => {
      await fly()
      anims[0]!.cancel()
      await vi.waitFor(() => expect(onComplete).toHaveBeenCalled())

      expect(state.clearRequest).toHaveBeenCalled()
    })

    it('transfers again for the next request', async () => {
      await fly()
      anims[0]!.settle()
      await vi.waitFor(() => expect(onComplete).toHaveBeenCalled())

      state.request.value = null
      await vi.waitFor(() => expect(flyer()).toBeNull())
      state.request.value = request()
      await vi.waitFor(() => expect(anims).toHaveLength(2))
    })
  })
})

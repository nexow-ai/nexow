// The card that travels from a clicked link into the widget it becomes.
//
// What has to be pinned here is the COMPLETION contract, not the pixels. Unlike
// the other two flyers, this one is load-bearing: its onComplete is what reveals
// the destination box, which useSiteLaunch deliberately hid before the flight
// started. Every exit path — landed, aborted, cancelled, no element, no WAAPI —
// must still complete, or the user is left with a permanently invisible widget
// they cannot see, click, or explain.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { ref, type Ref } from 'vue'
import { mockNuxtImport, mountSuspended } from '@nuxt/test-utils/runtime'
import SiteLaunchFly from '~/components/widgets/SiteLaunchFly.vue'
import type { SiteFlyRequest } from '~/composables/motion/useSiteFly'

interface FlyState {
  request: Ref<SiteFlyRequest | null>
  waitForDestination: ReturnType<typeof vi.fn>
  complete: ReturnType<typeof vi.fn>
  clearRequest: ReturnType<typeof vi.fn>
}

const { state } = vi.hoisted(() => ({
  state: {
    waitForDestination: vi.fn(),
    complete: vi.fn(),
    clearRequest: vi.fn()
  } as unknown as FlyState
}))
state.request = ref<SiteFlyRequest | null>(null)

mockNuxtImport('useSiteFly', () => () => ({
  request: state.request,
  waitForDestination: state.waitForDestination,
  complete: state.complete,
  clearRequest: state.clearRequest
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

/** Settle every animation raised so far, and any raised as a consequence. */
async function settleAll(times = 6) {
  for (let i = 0; i < times; i++) {
    for (const a of [...anims]) a.settle()
    await Promise.resolve()
    await new Promise((r) => setTimeout(r, 0))
  }
}

const request = (over: Partial<SiteFlyRequest> = {}): SiteFlyRequest => ({
  id: 'f1',
  from: { x: 100, y: 400, w: 180, h: 20 },
  label: 'Read the story',
  host: 'example.com',
  iconUrl: 'https://example.com/favicon.ico',
  mode: 'open',
  ...over
})

const DEST = { to: { x: 600, y: 80, w: 520, h: 380 }, radius: 12 }

const mounted: { unmount: () => void }[] = []

beforeEach(() => {
  anims.length = 0
  state.request.value = null
  vi.clearAllMocks()
  state.waitForDestination.mockResolvedValue(DEST)
  installAnimate()
})

afterEach(() => {
  for (const w of mounted.splice(0)) w.unmount()
  document.body.innerHTML = ''
})

async function mount() {
  const wrapper = await mountSuspended(SiteLaunchFly, { attachTo: document.body })
  mounted.push(wrapper)
  return wrapper
}

async function fly(req = request()) {
  const wrapper = await mount()
  state.request.value = req
  await vi.waitFor(() => expect(anims.length).toBeGreaterThan(0))
  return wrapper
}

const card = () => document.querySelector('.site-launch-fly') as HTMLElement | null

describe('SiteLaunchFly', () => {
  it('renders nothing until a link is clicked', async () => {
    await mount()
    expect(card()).toBeNull()
    expect(anims).toHaveLength(0)
  })

  it('starts exactly on the link it came from, showing that link', async () => {
    await fly()
    const el = card()!
    // Covering the real link at its real rect is what makes the substitution
    // invisible — a centred or fixed-size chip would visibly jump.
    expect(el.style.left).toBe('100px')
    expect(el.style.top).toBe('400px')
    expect(el.style.width).toBe('180px')
    expect(el.style.height).toBe('20px')
    expect(el.textContent).toContain('Read the story')
    expect(el.textContent).toContain('example.com')
  })

  it('never intercepts a pointer', async () => {
    await fly()
    expect(card()!.classList).toContain('pointer-events-none')
  })

  // The first frame has to be the transcript exactly as it was: a filled, bordered
  // chip appearing over the user's own text reads as "a button showed up", not as
  // "this link is on its way to the canvas".
  it('opens as bare text — no fill, no border, no shadow', async () => {
    await fly()
    const el = card()!
    expect(el.className).not.toMatch(/\bbg-|\bborder\b|\bring-/)
    expect(el.style.boxShadow).toBe('')
    // The box exists, but only as something to fade up on the way over.
    const panel = el.querySelector('.bg-elevated') as HTMLElement
    expect(panel).not.toBeNull()
    expect(panel.className).toContain('opacity-0')
  })

  it('wears the clicked link\'s own type when the click could be measured', async () => {
    await fly(request({ text: { font: 'italic 700 19px/1.4 Georgia', color: 'rgb(1, 2, 3)', textDecorationLine: 'underline' } }))
    const label = [...card()!.querySelectorAll('div')].find(d => (d.textContent || '').includes('Read the story')) as HTMLElement
    expect(label.style.font).toContain('19px')
    expect(label.style.color).toBe('rgb(1, 2, 3)')
    expect(label.style.textDecorationLine).toBe('underline')
  })

  it('falls back to our own link type for a click inside a sandbox', async () => {
    // A widget's link lives in another document; its paint can't be read from here.
    await fly(request({ text: null }))
    const label = [...card()!.querySelectorAll('div')].find(d => (d.textContent || '').includes('Read the story')) as HTMLElement
    expect(label.className).toContain('text-primary')
    expect(label.style.font).toBe('')
  })

  it('morphs rect-to-rect, landing exactly on the destination box', async () => {
    await fly()
    await settleAll()
    const morph = anims.find((a) => a.options.duration === 420)!
    const first = morph.keyframes[0]!
    const last = morph.keyframes[morph.keyframes.length - 1]!

    expect(first).toMatchObject({ left: '100px', top: '400px', width: '180px', height: '20px' })
    expect(last).toMatchObject({ left: '600px', top: '80px', width: '520px', height: '380px' })
    // The landed radius matches the box's, so the handoff isn't a shape change.
    expect(last).toMatchObject({ borderRadius: '12px' })
  })

  it('carries two easing curves on one timeline', async () => {
    await fly()
    await settleAll()
    const morph = anims.find((a) => a.options.duration === 420)!
    // No effect-level easing: the rect track and the lift/shadow track each use
    // their own preceding keyframe's curve.
    expect(morph.options.easing).toBeUndefined()
    expect(morph.keyframes[0]!.easing).toBe('cubic-bezier(0.22, 1, 0.36, 1)')
    expect(morph.keyframes[1]!.easing).toBe('cubic-bezier(0.33, 0, 0.67, 1)')
  })

  it('reveals the destination box BEFORE fading out, so the two overlap', async () => {
    await fly()
    await settleAll()
    expect(state.complete).toHaveBeenCalledWith('f1')
    await vi.waitFor(() => expect(state.clearRequest).toHaveBeenCalled())
  })

  it('completes when the destination never arrives — the box must not stay hidden', async () => {
    state.waitForDestination.mockResolvedValue(null)
    await fly()
    await settleAll()
    expect(state.complete).toHaveBeenCalledWith('f1')
    await vi.waitFor(() => expect(state.clearRequest).toHaveBeenCalled())
  })

  it('completes when the animation is cancelled mid-flight', async () => {
    await fly()
    for (const a of [...anims]) a.cancel()
    await settleAll()
    expect(state.complete).toHaveBeenCalledWith('f1')
  })

  it('completes when the browser has no WAAPI at all', async () => {
    // @ts-expect-error deliberately removing the API to exercise the fallback
    Element.prototype.animate = undefined
    await mount()
    state.request.value = request()
    await vi.waitFor(() => expect(state.complete).toHaveBeenCalledWith('f1'))
  })

  it('completes on unmount so a torn-down flight never strands its box', async () => {
    state.waitForDestination.mockReturnValue(new Promise(() => {}))
    const wrapper = await fly()
    wrapper.unmount()
    mounted.length = 0
    expect(state.complete).toHaveBeenCalledWith('f1')
  })

  describe('the dedupe bounce', () => {
    it('is shorter and never forms a card', async () => {
      await fly(request({ mode: 'focus' }))
      await settleAll()
      const bounce = anims.find((a) => a.options.duration === 280)
      expect(bounce).toBeTruthy()
      expect(anims.some((a) => a.options.duration === 420)).toBe(false)
      // Fades out rather than resolving into a box, because the box is already there.
      expect(bounce!.keyframes[bounce!.keyframes.length - 1]).toMatchObject({ opacity: 0 })
    })
  })
})

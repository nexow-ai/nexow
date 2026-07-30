import { describe, it, expect, beforeEach } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import OnboardingRobot from '~/components/account/OnboardingRobot.vue'

/** Motion allowed by default; individual tests opt into reduced motion. */
function setReducedMotion(reduced: boolean) {
  window.matchMedia = ((q: string) => ({
    matches: reduced && q.includes('prefers-reduced-motion'),
    media: q,
    addEventListener() {},
    removeEventListener() {},
    addListener() {},
    removeListener() {},
    dispatchEvent: () => false
  })) as unknown as typeof window.matchMedia
}

beforeEach(() => setReducedMotion(false))

/** NEXO is a puppet: the parent sets `state` and the robot must actually change.
 *  These assert the expression is STATE, not just motion — the bits that must
 *  survive prefers-reduced-motion (where every animation is switched off). */
describe('OnboardingRobot', () => {
  it('renders one inline SVG carrying the state class', async () => {
    const wrapper = await mountSuspended(OnboardingRobot, { props: { state: 'talking' } })
    const svg = wrapper.find('svg.nexo')
    expect(svg.exists()).toBe(true)
    expect(svg.classes()).toContain('is-talking')
  })

  it('wears the accent it is given, and falls back to the theme primary', async () => {
    const themed = await mountSuspended(OnboardingRobot, { props: { accent: '#8b5cf6' } })
    expect(themed.find('svg').attributes('style')).toContain('#8b5cf6')

    const plain = await mountSuspended(OnboardingRobot, { props: { accent: null } })
    expect(plain.find('svg').attributes('style')).toContain('var(--ui-primary)')
  })

  it('swaps the waveform mouth for a smile when happy', async () => {
    const talking = await mountSuspended(OnboardingRobot, { props: { state: 'talking' } })
    expect(talking.findAll('.mouth-bar').length).toBe(5)
    expect(talking.find('.smile').exists()).toBe(false)

    const happy = await mountSuspended(OnboardingRobot, { props: { state: 'happy' } })
    expect(happy.find('.smile').exists()).toBe(true)
    expect(happy.findAll('.mouth-bar').length).toBe(0)
  })

  it('only carries a direction while pointing, so idle never leans', async () => {
    const pointing = await mountSuspended(OnboardingRobot, {
      props: { state: 'pointing', dir: 'left' }
    })
    expect(pointing.find('svg').classes()).toContain('dir-left')

    const idle = await mountSuspended(OnboardingRobot, { props: { state: 'idle', dir: 'left' } })
    expect(idle.find('svg').classes()).not.toContain('dir-left')
  })

  it('is labelled for assistive tech rather than announced as raw markup', async () => {
    const wrapper = await mountSuspended(OnboardingRobot)
    const svg = wrapper.find('svg')
    expect(svg.attributes('role')).toBe('img')
    expect(svg.attributes('aria-label')).toBeTruthy()
  })

  it('lights its ears and cocks its head while listening', async () => {
    const wrapper = await mountSuspended(OnboardingRobot, { props: { state: 'listening' } })
    expect(wrapper.find('svg').classes()).toContain('is-listening')
    // The two side knobs are what light up; they must still be in the drawing.
    expect(wrapper.findAll('.knob').length).toBe(2)
  })

  it('carries a catchlight in each eye — the detail that reads as alive', async () => {
    const wrapper = await mountSuspended(OnboardingRobot)
    expect(wrapper.findAll('.catchlight').length).toBe(2)
    expect(wrapper.findAll('.gaze').length).toBe(2)
  })
})

describe('OnboardingRobot — pointer tracking', () => {
  it('follows the pointer via CSS vars, not by re-rendering', async () => {
    const wrapper = await mountSuspended(OnboardingRobot, { props: { size: 200 } })
    const svg = wrapper.find('svg').element as SVGSVGElement

    // happy-dom reports a zero-size rect, so feed a real one: the component divides
    // by width/height and must not be fed a degenerate box.
    svg.getBoundingClientRect = () => ({
      x: 100, y: 100, left: 100, top: 100, right: 300, bottom: 340,
      width: 200, height: 240, toJSON: () => ({})
    }) as DOMRect

    window.dispatchEvent(new PointerEvent('pointermove', { clientX: 400, clientY: 300 }))
    await new Promise(r => requestAnimationFrame(() => r(null)))
    await wrapper.vm.$nextTick()

    const style = wrapper.find('svg').attributes('style') ?? ''
    const lx = Number(/--lx:\s*([-\d.]+)/.exec(style)?.[1])
    expect(lx).toBeGreaterThan(0) // pointer is to the right → look right
    expect(lx).toBeLessThanOrEqual(1) // and clamped, so the eyes never leave the head
  })

  it('approaches the stops smoothly and never exceeds them', async () => {
    const wrapper = await mountSuspended(OnboardingRobot)
    const svg = wrapper.find('svg').element as SVGSVGElement
    svg.getBoundingClientRect = () => ({
      x: 500, y: 500, left: 500, top: 500, right: 600, bottom: 620,
      width: 100, height: 120, toJSON: () => ({})
    }) as DOMRect

    window.dispatchEvent(new PointerEvent('pointermove', { clientX: -9000, clientY: -9000 }))
    await new Promise(r => requestAnimationFrame(() => r(null)))
    await wrapper.vm.$nextTick()

    const style = wrapper.find('svg').attributes('style') ?? ''
    const lx = Number(/--lx:\s*([-\d.]+)/.exec(style)?.[1])
    const ly = Number(/--ly:\s*([-\d.]+)/.exec(style)?.[1])
    // A pointer way off screen must not push the eyes past the stops — the CSS
    // multiplies these, so an unbounded value would slide the pupils out of the
    // head. (tanh is asymptotic in maths but saturates to exactly 1 in float64 for
    // |x| > ~19, which an absurd coordinate like this reaches; bounded is the
    // guarantee, and proportionality is pinned by the next test.)
    for (const v of [lx, ly]) {
      expect(v).toBeLessThan(-0.9)
      expect(v).toBeGreaterThanOrEqual(-1)
    }
  })

  it('stays proportional near the face instead of jumping to the stop', async () => {
    const wrapper = await mountSuspended(OnboardingRobot)
    const svg = wrapper.find('svg').element as SVGSVGElement
    // Centre at x=700 in a 1024-wide happy-dom viewport.
    svg.getBoundingClientRect = () => ({
      x: 650, y: 400, left: 650, top: 400, right: 750, bottom: 520,
      width: 100, height: 120, toJSON: () => ({})
    }) as DOMRect

    async function lookAt(clientX: number) {
      window.dispatchEvent(new PointerEvent('pointermove', { clientX, clientY: 436 }))
      await new Promise(r => requestAnimationFrame(() => r(null)))
      await wrapper.vm.$nextTick()
      const style = wrapper.find('svg').attributes('style') ?? ''
      return Number(/--lx:\s*([-\d.]+)/.exec(style)?.[1])
    }

    const near = await lookAt(760) // ~60px right of the face
    const mid = await lookAt(900) // ~200px right
    // A nearby pointer must produce a SMALL deflection, and further must be more —
    // the earlier robot-size-relative scale saturated by ~240px and lost this.
    expect(near).toBeGreaterThan(0)
    expect(near).toBeLessThan(0.5)
    expect(mid).toBeGreaterThan(near)
  })

  it('does not track the pointer when motion is reduced', async () => {
    setReducedMotion(true)
    const wrapper = await mountSuspended(OnboardingRobot)
    const svg = wrapper.find('svg').element as SVGSVGElement
    svg.getBoundingClientRect = () => ({
      x: 0, y: 0, left: 0, top: 0, right: 100, bottom: 120,
      width: 100, height: 120, toJSON: () => ({})
    }) as DOMRect

    window.dispatchEvent(new PointerEvent('pointermove', { clientX: 900, clientY: 900 }))
    await new Promise(r => requestAnimationFrame(() => r(null)))
    await wrapper.vm.$nextTick()

    const style = wrapper.find('svg').attributes('style') ?? ''
    expect(style).toContain('--lx: 0')
  })

  it('does not track when told it is decorative', async () => {
    const wrapper = await mountSuspended(OnboardingRobot, { props: { interactive: false } })
    expect(wrapper.find('svg').classes()).not.toContain('is-interactive')

    const svg = wrapper.find('svg').element as SVGSVGElement
    svg.getBoundingClientRect = () => ({
      x: 0, y: 0, left: 0, top: 0, right: 100, bottom: 120,
      width: 100, height: 120, toJSON: () => ({})
    }) as DOMRect
    window.dispatchEvent(new PointerEvent('pointermove', { clientX: 900, clientY: 900 }))
    await new Promise(r => requestAnimationFrame(() => r(null)))
    await wrapper.vm.$nextTick()

    expect(wrapper.find('svg').attributes('style') ?? '').toContain('--lx: 0')
  })
})

describe('OnboardingRobot — boop', () => {
  it('reacts to a poke and returns to itself', async () => {
    const wrapper = await mountSuspended(OnboardingRobot, { props: { state: 'idle' } })

    await wrapper.find('svg').trigger('click')
    expect(wrapper.emitted('boop')).toBeTruthy()
    expect(wrapper.find('svg').classes()).toContain('is-booped')
    // A poke makes it smile, whatever it was doing before.
    expect(wrapper.find('.smile').exists()).toBe(true)

    await new Promise(r => setTimeout(r, 700))
    expect(wrapper.find('svg').classes()).not.toContain('is-booped')
  })

  it('still reports the poke under reduced motion, without animating', async () => {
    setReducedMotion(true)
    const wrapper = await mountSuspended(OnboardingRobot)
    await wrapper.find('svg').trigger('click')
    expect(wrapper.emitted('boop')).toBeTruthy()
    expect(wrapper.find('svg').classes()).not.toContain('is-booped')
  })

  it('ignores pokes when decorative', async () => {
    const wrapper = await mountSuspended(OnboardingRobot, { props: { interactive: false } })
    await wrapper.find('svg').trigger('click')
    expect(wrapper.emitted('boop')).toBeFalsy()
  })
})

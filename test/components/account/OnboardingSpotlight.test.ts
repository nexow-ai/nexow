import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import OnboardingSpotlight from '~/components/account/OnboardingSpotlight.vue'
import { TOUR_STOPS } from '~/onboarding/script'

// The bubble teleports to <body>, so assertions read the document, not the wrapper.
const body = () => document.body

function stopById(id: string) {
  const stop = TOUR_STOPS.find(s => s.id === id)
  if (!stop) throw new Error(`no tour stop "${id}"`)
  return stop
}

// Tracked so each test tears its component down: the spotlight schedules anchor
// re-measures across a ~640ms settle window, and leaving those pending past the
// end of a test fires them into a torn-down environment.
const mounted: { unmount: () => void }[] = []

async function mountStop(id: string, extra: Record<string, unknown> = {}) {
  const wrapper = await mountSuspended(OnboardingSpotlight, {
    props: { stop: stopById(id), index: 0, total: TOUR_STOPS.length, name: 'Alex', accent: null, ...extra }
  })
  mounted.push(wrapper)
  return wrapper
}

/** The tour renders instantly under reduced motion, which keeps these deterministic
 *  (no waiting on the typewriter) while exercising the same code path. */
beforeEach(() => {
  window.matchMedia = ((q: string) => ({
    matches: q.includes('prefers-reduced-motion'),
    media: q,
    addEventListener() {},
    removeEventListener() {},
    addListener() {},
    removeListener() {},
    dispatchEvent: () => false
  })) as unknown as typeof window.matchMedia
  useState('nexow-panels-small-screen', () => false).value = false
})

afterEach(() => {
  while (mounted.length) mounted.pop()!.unmount()
  body().innerHTML = ''
})

describe('OnboardingSpotlight', () => {
  it('narrates the stop and exposes the full line to assistive tech', async () => {
    await mountStop('canvas')
    await new Promise(r => setTimeout(r, 30))

    expect(body().querySelector('.tour-title')?.textContent).toContain('Your canvas')

    // The animated copy is decoration…
    const animated = body().querySelector('.tour-body')
    expect(animated?.getAttribute('aria-hidden')).toBe('true')

    // …and the live region carries the whole line, without waiting on typing.
    const live = body().querySelector('[aria-live="polite"]')
    expect(live?.textContent).toContain('This is the canvas, Alex')
  })

  it('is a labelled modal dialog that can take focus', async () => {
    await mountStop('canvas')
    const bubble = body().querySelector('.tour-bubble')
    expect(bubble?.getAttribute('role')).toBe('dialog')
    expect(bubble?.getAttribute('aria-modal')).toBe('true')
    expect(bubble?.getAttribute('tabindex')).toBe('-1')
    expect(bubble?.getAttribute('aria-label')).toBeTruthy()
  })

  // No shipped stop asks anymore, but the spotlight keeps the machinery — pin it
  // with a synthetic asking stop so it still works the day a stop wants it back.
  it('holds Next until an asking stop has been answered', async () => {
    const askingStop = { ...stopById('library'), ask: ['charts', 'feeds', 'surprise'] as const }
    const wrapper = await mountStop('library', { stop: askingStop })
    await new Promise(r => setTimeout(r, 30))

    const nextBtn = () => [...body().querySelectorAll('.tour-actions button')].at(-1) as HTMLButtonElement
    expect(nextBtn().disabled).toBe(true)

    const chips = body().querySelectorAll('.tour-chip')
    expect(chips.length).toBe(3)
    ;(chips[0] as HTMLElement).click()
    await new Promise(r => setTimeout(r, 30))

    expect(wrapper.emitted('pick')?.[0]).toEqual(['charts'])
    expect(nextBtn().disabled).toBe(false)
  })

  it('lets Next through immediately on a stop that asks nothing', async () => {
    await mountStop('copilot')
    await new Promise(r => setTimeout(r, 30))
    const next = [...body().querySelectorAll('.tour-actions button')].at(-1) as HTMLButtonElement
    expect(next.disabled).toBe(false)
  })

  it('becomes a bottom sheet with no darkening on phones', async () => {
    useState('nexow-panels-small-screen', () => false).value = true
    await mountStop('library')
    await new Promise(r => setTimeout(r, 30))

    expect(body().querySelector('.tour')?.classList.contains('tour--phone')).toBe(true)
    // The panel a phone stop opens fills the screen — dimming it would hide the
    // very thing being described.
    expect(body().querySelector('.tour-hole')).toBeNull()
    // The sheet is not absolutely positioned by the desktop placement maths.
    expect(body().querySelector('.tour-bubble')?.getAttribute('style') ?? '').not.toContain('left:')
  })

  it('keeps the desktop cutout when not on a phone', async () => {
    await mountStop('library')
    expect(body().querySelector('.tour')?.classList.contains('tour--phone')).toBe(false)
    expect(body().querySelector('.tour-hole')).not.toBeNull()
  })

  // The tip toast's Try walk-throughs reuse the spotlight with their own copy.
  it('takes title, body and finish-label overrides', async () => {
    await mountStop('canvas', {
      total: 1,
      title: 'Lock the dashboard',
      body: 'This is the lock.',
      finishLabel: 'Got it'
    })
    await new Promise(r => setTimeout(r, 30))

    expect(body().querySelector('.tour-title')?.textContent).toBe('Lock the dashboard')
    expect(body().querySelector('.tour-bubble')?.getAttribute('aria-label')).toBe('Lock the dashboard')
    expect(body().querySelector('[aria-live="polite"]')?.textContent).toBe('This is the lock.')
    const buttons = [...body().querySelectorAll('.tour-actions button')]
    expect(buttons.at(-1)?.textContent).toContain('Got it')
  })

  it('drops the progress dots and Skip on a one-stop walk-through', async () => {
    await mountStop('canvas', { total: 1 })
    expect(body().querySelector('.tour-dots')).toBeNull()
    expect(body().querySelector('.tour-text-btn')).toBeNull()
  })

  it('keeps them on a multi-stop one', async () => {
    await mountStop('canvas')
    expect(body().querySelector('.tour-dots')).not.toBeNull()
    expect(body().querySelector('.tour-text-btn')).not.toBeNull()
  })

  it('spotlights the first anchor that is actually on screen', async () => {
    // Screens and workspaces off to the side keep their DOM, so "the first widget
    // header" is often translated out of view — the next fallback must win then.
    const place = (rect: Partial<DOMRect>) => {
      const el = document.createElement('div')
      el.className = 'demo-anchor'
      el.getBoundingClientRect = () => ({ top: 0, left: 0, width: 0, height: 0, right: 0, bottom: 0, x: 0, y: 0, toJSON: () => ({}), ...rect }) as DOMRect
      document.body.appendChild(el)
      return el
    }
    place({ top: 100, left: -2000, width: 200, height: 40, right: -1800, bottom: 140 })
    place({ top: 120, left: 300, width: 200, height: 40, right: 500, bottom: 160 })

    await mountStop('canvas', { stop: { ...stopById('canvas'), anchor: ['.missing', '.demo-anchor'] } })
    await new Promise(r => setTimeout(r, 30))

    const ring = body().querySelector<HTMLElement>('.tour-ring')
    expect(ring).not.toBeNull()
    // The cutout pads the anchor by 6px on every side.
    expect(ring!.style.left).toBe('294px')
    expect(ring!.style.top).toBe('114px')
  })

  it("parks an 'auto' bubble on the anchor's roomiest side", async () => {
    // A toolbar the user docked on the right edge: below it is wrong, the room
    // is to the left.
    const el = document.createElement('div')
    el.className = 'edge-anchor'
    const left = window.innerWidth - 40
    el.getBoundingClientRect = () => ({ top: 300, left, width: 32, height: 32, right: left + 32, bottom: 332, x: left, y: 300, toJSON: () => ({}) }) as DOMRect
    document.body.appendChild(el)

    await mountStop('canvas', { stop: { ...stopById('canvas'), anchor: '.edge-anchor', side: 'auto' } })
    await new Promise(r => setTimeout(r, 30))

    // Beside it (vertically centred on it), not below it.
    const bubble = body().querySelector<HTMLElement>('.tour-bubble')!
    expect(Number.parseFloat(bubble.style.top)).toBeLessThan(332)
    expect(Number.parseFloat(bubble.style.left)).toBeLessThan(left)
  })
})

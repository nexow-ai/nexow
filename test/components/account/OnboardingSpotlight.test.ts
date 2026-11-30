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

// Tracked so each test tears its component down: the spotlight re-measures its
// anchor on an interval while mounted, and leaving that running past the end of a
// test fires it into a torn-down environment.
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
    expect(live?.textContent).toContain('Hey Alex, this is your canvas!')
  })

  it('is a labelled modal dialog that can take focus', async () => {
    await mountStop('canvas')
    const bubble = body().querySelector('.tour-bubble')
    expect(bubble?.getAttribute('role')).toBe('dialog')
    expect(bubble?.getAttribute('aria-modal')).toBe('true')
    expect(bubble?.getAttribute('tabindex')).toBe('-1')
    expect(bubble?.getAttribute('aria-label')).toBeTruthy()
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

  it('drops the progress bar and Skip on a one-stop walk-through', async () => {
    await mountStop('canvas', { total: 1 })
    expect(body().querySelector('.tour-progress')).toBeNull()
    expect(body().querySelector('.tour-text-btn')).toBeNull()
  })

  it('keeps them on a multi-stop one', async () => {
    await mountStop('canvas', { index: 2 })
    const progress = body().querySelector('[role="progressbar"]')
    expect(progress?.getAttribute('aria-valuenow')).toBe('3')
    expect(progress?.getAttribute('aria-valuemax')).toBe(String(TOUR_STOPS.length))
    expect(body().querySelector('.tour-text-btn')).not.toBeNull()
  })

  it("shows the user's own combo for the stop's shortcut, customised or not", async () => {
    const { setCombo, resetOne } = useShortcutConfig()
    setCombo('toggle-library', 'alt_9')
    try {
      await mountStop('library')
      // UKbd renders a key per combo part (stubbed here as an element carrying `value`).
      const keys = [...body().querySelectorAll('.tour-kbd [value]')].map(k => k.getAttribute('value'))
      expect(keys).toEqual(['alt', '9'])
    }
    finally { resetOne('toggle-library') }
  })

  // The zoom lives on <html>, so rects and innerWidth are visual px while the
  // left/top we write get scaled again. Unconverted, a zoomed-in app parked the
  // bubble — and its Next button — past the bottom of the window.
  it('keeps the ring on its anchor and the bubble on screen under UI zoom', async () => {
    const zoom = useState<number>('nexow-ui-zoom')
    zoom.value = 1.25
    // A known bubble size (the test DOM lays nothing out), so the clamp is checkable.
    const RealRO = window.ResizeObserver
    window.ResizeObserver = class {
      constructor(private cb: ResizeObserverCallback) {}
      observe(el: HTMLElement) {
        Object.defineProperty(el, 'offsetWidth', { value: 340 })
        Object.defineProperty(el, 'offsetHeight', { value: 240 })
        this.cb([{ target: el } as unknown as ResizeObserverEntry], this as unknown as ResizeObserver)
      }
      unobserve() {}
      disconnect() {}
    } as unknown as typeof ResizeObserver
    try {
      // A dock in the bottom-right corner, in visual (zoomed) px.
      const el = document.createElement('div')
      el.className = 'zoom-anchor'
      const left = window.innerWidth - 60
      const top = window.innerHeight - 60
      el.getBoundingClientRect = () => ({ top, left, width: 40, height: 40, right: left + 40, bottom: top + 40, x: left, y: top, toJSON: () => ({}) }) as DOMRect
      document.body.appendChild(el)

      await mountStop('canvas', { stop: { ...stopById('canvas'), anchor: '.zoom-anchor', side: 'right' } })
      await new Promise(r => setTimeout(r, 30))

      const ring = body().querySelector<HTMLElement>('.tour-ring')!
      expect(ring.style.left).toBe(`${left / 1.25 - 6}px`)
      const bubble = body().querySelector<HTMLElement>('.tour-bubble')!
      expect(Number.parseFloat(bubble.style.top) + 240).toBeLessThanOrEqual(window.innerHeight / 1.25)
      expect(Number.parseFloat(bubble.style.left) + 340).toBeLessThanOrEqual(window.innerWidth / 1.25)
    }
    finally {
      zoom.value = 1
      window.ResizeObserver = RealRO
    }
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

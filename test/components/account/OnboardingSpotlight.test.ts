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

async function mountStop(id: string, extra: Record<string, unknown> = {}) {
  return mountSuspended(OnboardingSpotlight, {
    props: { stop: stopById(id), index: 0, total: TOUR_STOPS.length, name: 'Alex', accent: null, ...extra }
  })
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

  it('holds Next until an asking stop has been answered', async () => {
    const wrapper = await mountStop('library')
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
})

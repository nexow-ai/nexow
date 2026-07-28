import { describe, it, expect, beforeAll } from 'vitest'
import { defineComponent, h, nextTick, type Ref } from 'vue'
import { mountSuspended } from '@nuxt/test-utils/runtime'

// happy-dom's matchMedia always reports matches=false and never fires `change`,
// so the composable's whole point — flipping as the device turns — is invisible
// under it. Stand in a tiny evaluator for the two queries it actually asks, plus
// a listener registry so a simulated rotation can notify like a real browser.
// Installed before the module is imported, since it reads matchMedia on first use.
interface Viewport { w: number; h: number; coarse: boolean }

const viewport: Viewport = { w: 1440, h: 900, coarse: false }
const lists: { query: string; notify: () => void }[] = []

function evaluate(query: string): boolean {
  if (query.includes('orientation: portrait')) return viewport.h >= viewport.w
  // '(max-width: 767px), (pointer: coarse) and (max-height: 559px)'
  return viewport.w <= 767 || (viewport.coarse && viewport.h <= 559)
}

/** Move the device, then let every media query re-evaluate and announce itself. */
async function setViewport(next: Viewport) {
  Object.assign(viewport, next)
  for (const l of lists) l.notify()
  await nextTick()
}

beforeAll(() => {
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    writable: true,
    value: (query: string) => {
      const handlers = new Set<() => void>()
      const list = {
        get matches() { return evaluate(query) },
        media: query,
        addEventListener: (_: string, fn: () => void) => { handlers.add(fn) },
        removeEventListener: (_: string, fn: () => void) => { handlers.delete(fn) }
      }
      lists.push({ query, notify: () => handlers.forEach((fn) => fn()) })
      return list
    }
  })
})

const { usePhoneLayout, isPhoneViewport } = await import('~/composables/ui-chrome/usePhoneLayout')

interface Probe {
  isPhone: Ref<boolean>
  orientation: Ref<'portrait' | 'landscape'>
  viewportRevision: Ref<number>
}

async function mountProbe(): Promise<Probe> {
  let probe!: Probe
  const Harness = defineComponent({
    setup() {
      probe = usePhoneLayout()
      return () => h('div')
    }
  })
  await mountSuspended(Harness)
  await nextTick()
  return probe
}

describe('usePhoneLayout', () => {
  it('tracks a phone through a rotation instead of losing it in landscape', async () => {
    await setViewport({ w: 390, h: 844, coarse: true })
    const p = await mountProbe()
    expect(p.isPhone.value).toBe(true)
    expect(p.orientation.value).toBe('portrait')

    // The bug this exists for: 844px wide passes every max-width test, but it is
    // still the same phone and still only ~390px tall.
    const revBefore = p.viewportRevision.value
    await setViewport({ w: 844, h: 390, coarse: true })
    expect(p.isPhone.value).toBe(true)
    expect(p.orientation.value).toBe('landscape')
    expect(p.viewportRevision.value).toBeGreaterThan(revBefore)
  })

  it('does not mistake a tablet or a desktop window for a phone', async () => {
    const p = await mountProbe()

    await setViewport({ w: 1180, h: 820, coarse: true }) // tablet, landscape
    expect(p.isPhone.value).toBe(false)

    await setViewport({ w: 820, h: 1180, coarse: true }) // tablet, portrait
    expect(p.isPhone.value).toBe(false)

    await setViewport({ w: 1440, h: 900, coarse: false }) // desktop
    expect(p.isPhone.value).toBe(false)
  })

  it('treats a narrow desktop window as a phone layout too', async () => {
    const p = await mountProbe()
    await setViewport({ w: 700, h: 900, coarse: false })
    expect(p.isPhone.value).toBe(true)
  })

  it('isPhoneViewport answers the same question without a component', async () => {
    await setViewport({ w: 844, h: 390, coarse: true })
    expect(isPhoneViewport()).toBe(true)
    await setViewport({ w: 1440, h: 900, coarse: false })
    expect(isPhoneViewport()).toBe(false)
  })
})

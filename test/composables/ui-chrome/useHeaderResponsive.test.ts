// The header's staged degradation. As the bar narrows the SCREEN TABS give way first
// (titles → letters → a "+N" popover), and the chrome is only sacrificed once the
// strip is down to its working minimum: wordmark → and, last of all, the sidebar
// panel buttons, which hide real one-tap controls behind a hamburger and so wait for
// a width that genuinely isn't there. That ordering, and the four guards around it,
// are what this file protects:
//
//   * before the first client measurement everything renders EXPANDED (byte-identical
//     to the SSR markup, so there is no hydration flash);
//   * hysteresis: dragging the window edge across a stage boundary must not oscillate;
//   * widening releases ONE stage per tick, so the chrome doesn't snap back;
//   * an interaction lock freezes the applied layout, so an open popover's anchor
//     never unmounts under the pointer;
//   * `fit()` always keeps the ACTIVE tab visible, even when it has to evict from the
//     tail, and shows a single over-wide tab alone rather than widening the header.
//
// The two width sources are deliberately independent (see the file header of the
// source): the stage decision runs off the header's padding-box, the tab fit off the
// flex-1 nav's own live width. The fakes below keep them independent too, which is
// the only way to drive the arithmetic without a layout engine.

import { describe, it, expect, afterEach, beforeAll, vi } from 'vitest'
import { nextTick, reactive } from 'vue'
import { mockNuxtImport } from '@nuxt/test-utils/runtime'

const colorModeState = reactive({ value: 'light', preference: 'system' })
mockNuxtImport('useColorMode', () => () => colorModeState)

import { useHeaderResponsive, type HeaderResponsiveApi } from '~/composables/ui-chrome/useHeaderResponsive'
import { useAppearance } from '~/composables/settings/useAppearance'
import { useDashboards } from '~/composables/widgets/useDashboards'
import { useScreenTabLabels } from '~/composables/ui-chrome/useTabLabels'

// The fake header's live geometry. `clientW` drives the STAGE decision; `navW` drives
// the TAB FIT — separate on purpose, exactly as in the real DOM.
const view = { clientW: 1000, navW: 500 }

// With no padding, `available` === clientW and the chrome measures 500px wide
// (nav.left = 200 on the left, clientW − nav.right = 300 on the right), so the tab
// region is clientW − 500. The full wordmark saves 120 − 28 = 92 when it downgrades.
// The strip's working minimum is a 32px letter tab + the 48px "+N" chip + the 28px
// add button + 2 × 4px gaps = 116px, which puts the stage boundaries at clientW 616
// (→ 0) and 524 (→ 1); below 524 the panel buttons merge (→ 2).
const SIDEBAR_W = 300
const BRAND_W = 120
const BTN_W = 28

function rect(left: number, right: number): DOMRect {
  return {
    left, right, width: right - left, top: 0, bottom: 48, height: 48, x: left, y: 0,
    toJSON: () => ({})
  } as DOMRect
}

const header = document.createElement('header')
const nav = document.createElement('nav')
const sidebar = document.createElement('div')
const brand = document.createElement('div')
const sidebarBtn = document.createElement('button')

Object.defineProperty(header, 'clientWidth', { configurable: true, get: () => view.clientW })
header.getBoundingClientRect = () => rect(0, view.clientW)
Object.defineProperty(nav, 'clientWidth', { configurable: true, get: () => view.navW })
nav.getBoundingClientRect = () => rect(200, view.clientW - 300)
nav.style.columnGap = '4px'
sidebar.getBoundingClientRect = () => rect(0, SIDEBAR_W)
sidebarBtn.getBoundingClientRect = () => rect(0, BTN_W)
sidebar.appendChild(sidebarBtn)
brand.getBoundingClientRect = () => rect(0, BRAND_W)
document.body.appendChild(header)

let api: HeaderResponsiveApi
let ids: string[] = []

const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))

/** Change the geometry and take a synchronous measurement, then let the watchers run. */
async function resize(next: Partial<typeof view>) {
  Object.assign(view, next)
  api.registerHeaderEl(header) // registerHeaderEl measures synchronously
  await nextTick()
}

function widths(map: Record<string, number>) {
  api.reportTabWidths(new Map(Object.entries(map)))
}

const evenWidths = () => Object.fromEntries(ids.map(id => [id, 100]))

beforeAll(async () => {
  const boards = useDashboards()
  const appearance = useAppearance()
  // The full wordmark is the only brand mode stage 2 downgrades.
  appearance.prefs.value.logo = 'full'
  // Four screens, so the strip has something to overflow.
  while (boards.dashboards.value.length < 4) boards.addDashboard()
  ids = boards.dashboards.value.map(d => d.id)
  boards.setActive(ids[0]!)

  api = useHeaderResponsive()
  await nextTick()
})

describe('before the first measurement', () => {
  // Must stay first: `measured` is a one-way latch.
  it('renders fully expanded, identical to the server markup', () => {
    expect(api.measured.value).toBe(false)
    expect(api.compact.value).toBe(false)
    expect(api.sidebarCollapsed.value).toBe(false)
    expect(api.brandMode.value).toBe('full')
    expect(api.tabLayout.value.visibleIds).toEqual(ids)
    expect(api.tabLayout.value.overflowIds).toEqual([])
    expect(api.tabLayout.value.showOverflow).toBe(false)
  })
})

describe('staged degradation', () => {
  beforeAll(() => {
    api.reportChromeEls({ brand, sidebar, tabsNav: nav })
    widths(evenWidths())
  })

  it('collapses nothing while the header is wide', async () => {
    await resize({ clientW: 1000, navW: 500 })
    expect(api.measured.value).toBe(true)
    expect(api.compact.value).toBe(false)
    expect(api.sidebarCollapsed.value).toBe(false)
    expect(api.brandMode.value).toBe('full')
    expect(api.tabLayout.value.showOverflow).toBe(false)
  })

  // The header the user actually complained about: a strip too crowded for four
  // titles must NOT cost them the panel buttons — the tabs overflow instead.
  it('overflows the tabs before it touches any chrome', async () => {
    await resize({ clientW: 700, navW: 200 })
    expect(api.sidebarCollapsed.value).toBe(false)
    expect(api.compact.value).toBe(false)
    expect(api.brandMode.value).toBe('full')
    // budget = 200 − 28 (add) − 48 (+N chip) − 4 (gap) = 120 → one 100px tab fits.
    expect(api.tabLayout.value.visibleIds).toEqual([ids[0]])
    expect(api.tabLayout.value.showOverflow).toBe(true)
  })

  it('gives up the wordmark once the strip is down to its minimum', async () => {
    await resize({ clientW: 600, navW: 100 })
    expect(api.brandMode.value).toBe('short')
    expect(api.compact.value).toBe(true)
    // Stage 1 only — every panel button is still one tap away.
    expect(api.sidebarCollapsed.value).toBe(false)
  })

  it('merges the panel buttons last, only once even that is not enough', async () => {
    await resize({ clientW: 500, navW: 60 })
    expect(api.sidebarCollapsed.value).toBe(true)
    expect(api.brandMode.value).toBe('short')
  })

  it('never upgrades a brand mode the user did not choose', async () => {
    const appearance = useAppearance()
    appearance.prefs.value.logo = 'none'
    await nextTick()
    expect(api.brandMode.value).toBe('none')

    appearance.prefs.value.logo = 'full'
    await nextTick()
    expect(api.brandMode.value).toBe('short') // still collapsed at stage 2
  })
})

describe('the tab fit', () => {
  it('keeps the ACTIVE tab visible, evicting from the tail to make room', async () => {
    useDashboards().setActive(ids[3]!)
    await resize({ clientW: 600, navW: 300 })
    expect(api.tabLayout.value.visibleIds).toEqual([ids[0], ids[3]])
    expect(api.tabLayout.value.overflowIds).toEqual([ids[1], ids[2]])
  })

  it('shows a single over-wide tab alone rather than widening the header', async () => {
    useDashboards().setActive(ids[1]!)
    // Only three tabs are reported; the fourth falls back to the MEDIAN of these.
    widths({ [ids[0]!]: 1000, [ids[1]!]: 1000, [ids[2]!]: 1000 })
    await resize({ clientW: 600, navW: 300 })
    expect(api.tabLayout.value.visibleIds).toEqual([ids[1]])
    expect(api.tabLayout.value.showOverflow).toBe(true)
  })

  it('falls back to a nominal width when nothing has been measured yet', async () => {
    useDashboards().setActive(ids[0]!)
    widths({})
    await resize({ clientW: 600, navW: 300 })
    // 120px each → only one fits inside the 220px budget (a second needs 124 more).
    expect(api.tabLayout.value.visibleIds).toEqual([ids[0]])
  })

  it('copies the reported widths, so a caller mutating its map cannot reshuffle the strip', async () => {
    const map = new Map(ids.map(id => [id, 100]))
    api.reportTabWidths(map)
    await resize({ clientW: 1000, navW: 500 })
    expect(api.tabLayout.value.showOverflow).toBe(false)

    map.set(ids[0]!, 4000)
    await resize({ clientW: 1000, navW: 500 })
    expect(api.tabLayout.value.showOverflow).toBe(false)

    // …and honours it once it is actually reported.
    api.reportTabWidths(map)
    await resize({ clientW: 1000, navW: 500 })
    expect(api.tabLayout.value.showOverflow).toBe(true)
    widths(evenWidths())
  })

  it('hides titles instead of overflowing when icon-only widths all fit', async () => {
    widths(evenWidths())
    await resize({ clientW: 600, navW: 300 })
    expect(api.tabLayout.value.showOverflow).toBe(true)
    expect(api.tabLayout.value.iconOnly).toBe(false)

    api.reportTabCompactWidths(new Map(ids.map(id => [id, 32])))
    await nextTick()
    // 4 × 32px + 3 × 4px gaps + 28px add = 168 ≤ 300, so every screen stays.
    expect(api.tabLayout.value.showOverflow).toBe(false)
    expect(api.tabLayout.value.iconOnly).toBe(true)
    expect(api.tabLayout.value.visibleIds).toEqual(ids)

    api.reportTabCompactWidths(new Map())
    await nextTick()
  })
})

// The user can override that measurement from a screen tab's own right-click
// menu, in either direction. It is a module-level pref, so every case here puts
// it back to 'auto' before leaving.
describe('the screen-tab label mode', () => {
  let mode: ReturnType<typeof useScreenTabLabels>['mode']

  beforeAll(() => {
    mode = useScreenTabLabels().mode
    api.reportChromeEls({ brand, sidebar, tabsNav: nav })
  })

  // Settle fully expanded between cases: widening releases ONE stage per 65ms
  // tick, and flushStagePlan declines to commit a layout while that chain is
  // still walking down — which would otherwise read as "the mode did nothing".
  afterEach(async () => {
    mode.value = 'auto'
    api.reportTabCompactWidths(new Map())
    widths(evenWidths())
    await resize({ clientW: 1000, navW: 500 })
    await wait(200)
  })

  it('defaults to auto, leaving the measurement in charge', async () => {
    expect(mode.value).toBe('auto')
    widths(evenWidths())
    await resize({ clientW: 1000, navW: 500 })
    expect(api.tabLayout.value.iconOnly).toBe(false)
    expect(api.tabLayout.value.showOverflow).toBe(false)
  })

  it('"names" keeps the titles and overflows rather than dropping to icons', async () => {
    widths(evenWidths())
    api.reportTabCompactWidths(new Map(ids.map(id => [id, 32])))
    mode.value = 'names'
    await resize({ clientW: 600, navW: 300 })

    // Same geometry as the auto case above, where the icon-only refit fitted all
    // four. An explicit "always show names" declines that trade.
    expect(api.tabLayout.value.iconOnly).toBe(false)
    expect(api.tabLayout.value.showOverflow).toBe(true)
  })

  // The name-only shape is a titled strip as far as the fit is concerned: the
  // strip re-reports its natural widths without the letter, so there is nothing
  // extra to compute here — but it must never take the icon-only escape hatch.
  it('"titles" keeps the names and overflows rather than dropping to icons', async () => {
    widths(evenWidths())
    api.reportTabCompactWidths(new Map(ids.map(id => [id, 32])))
    mode.value = 'titles'
    await resize({ clientW: 600, navW: 300 })

    expect(api.tabLayout.value.iconOnly).toBe(false)
    expect(api.tabLayout.value.showOverflow).toBe(true)
  })

  it('"icons" drops the titles even when they would have fitted', async () => {
    widths(evenWidths())
    api.reportTabCompactWidths(new Map(ids.map(id => [id, 32])))
    mode.value = 'icons'
    await resize({ clientW: 1000, navW: 500 })

    expect(api.tabLayout.value.iconOnly).toBe(true)
    expect(api.tabLayout.value.showOverflow).toBe(false)
    expect(api.tabLayout.value.visibleIds).toEqual(ids)
  })

  it('falls back to the measured fit when no icon-only widths are known yet', async () => {
    widths(evenWidths())
    mode.value = 'icons'
    await resize({ clientW: 1000, navW: 500 })

    // Nothing to fit icons against — better a titled strip than a blank one.
    expect(api.tabLayout.value.iconOnly).toBe(false)
  })
})

describe('hysteresis and staged release', () => {
  it('holds a stage while the header is still inside the band', async () => {
    // Settle fully expanded first, so the collapse below is a clean 0 → 1 step and
    // no release chain from an earlier case is still walking down.
    await resize({ clientW: 1000, navW: 500 })
    await wait(160)

    await resize({ clientW: 600 })
    expect(api.compact.value).toBe(true)

    // 620 clears the stage-0 boundary (616) by only 4px — inside the 8px band, so a
    // drag across it must not flip the chrome back and forth.
    await resize({ clientW: 620 })
    expect(api.compact.value).toBe(true)

    await resize({ clientW: 626 })
    expect(api.compact.value).toBe(false)
    expect(api.brandMode.value).toBe('full')
  })

  it('releases one stage at a time when the header suddenly widens', async () => {
    await resize({ clientW: 500, navW: 300 })
    expect(api.sidebarCollapsed.value).toBe(true) // stage 2

    await resize({ clientW: 1000, navW: 500 })
    // One step only: the panel buttons come back first, the brand is still the mark.
    expect(api.sidebarCollapsed.value).toBe(false)
    expect(api.brandMode.value).toBe('short')

    await wait(120)
    expect(api.brandMode.value).toBe('full')
    expect(api.compact.value).toBe(false)
  })

  // A lock landing between two ticks used to end the chain for good, leaving the
  // chrome collapsed however wide the header got afterwards.
  it('resumes the release when an interaction interrupts the chain', async () => {
    await resize({ clientW: 1000, navW: 500 })
    await wait(160)

    await resize({ clientW: 500, navW: 300 })
    expect(api.sidebarCollapsed.value).toBe(true) // stage 2

    await resize({ clientW: 1000, navW: 500 })
    expect(api.brandMode.value).toBe('short') // 2 → 1, the 1 → 0 tick pending

    // A popover / drag / rename opens before that tick, which then does nothing.
    api.lock()
    await wait(120)
    api.unlock()
    await nextTick()
    await wait(160)

    expect(api.brandMode.value).toBe('full')
    expect(api.compact.value).toBe(false)
  })
})

describe('the interaction lock', () => {
  it('freezes the applied layout, then catches up on unlock', async () => {
    await resize({ clientW: 1000, navW: 500 })
    expect(api.sidebarCollapsed.value).toBe(false)

    api.lock()
    await resize({ clientW: 500, navW: 300 })
    // Nothing reshuffles under an open popover / drag / rename.
    expect(api.sidebarCollapsed.value).toBe(false)
    expect(api.tabLayout.value.showOverflow).toBe(false)

    api.unlock()
    await nextTick()
    expect(api.sidebarCollapsed.value).toBe(true)
    expect(api.brandMode.value).toBe('short')
    expect(api.tabLayout.value.showOverflow).toBe(true)
  })

  it('never lets unlock() drive the counter negative', async () => {
    api.unlock()
    api.unlock()
    api.lock()
    // One lock() must still hold, or a stray unlock would leave the header frozen
    // open for the rest of the session.
    await resize({ clientW: 1000, navW: 500 })
    expect(api.sidebarCollapsed.value).toBe(true)

    api.unlock()
    await nextTick()
    await wait(120)
    expect(api.sidebarCollapsed.value).toBe(false)
  })
})

describe('measurement plumbing', () => {
  it('measures synchronously in environments without requestAnimationFrame', async () => {
    await resize({ clientW: 1000, navW: 500 })
    vi.stubGlobal('requestAnimationFrame', undefined)
    try {
      view.clientW = 500
      view.navW = 300
      // No registerHeaderEl this time: reportChromeEls' scheduleMeasure has to do the
      // measuring itself, which it can only do without a frame to wait for.
      api.reportChromeEls({ tabsNav: nav })
      await nextTick()
      expect(api.sidebarCollapsed.value).toBe(true)
    }
    finally {
      vi.unstubAllGlobals()
    }
  })

  it('stops measuring once the header element is disposed', async () => {
    await resize({ clientW: 1000, navW: 500 })
    await wait(160) // let any staged release finish
    expect(api.sidebarCollapsed.value).toBe(false)

    const dispose = api.registerHeaderEl(header)
    dispose()

    view.clientW = 400
    view.navW = 200
    api.reportChromeEls({ tabsNav: nav })
    await nextTick()
    await wait(40)
    // The observer and the element handle are gone, so nothing re-measures.
    expect(api.sidebarCollapsed.value).toBe(false)
  })
})

// The header is pinned `absolute inset-x-0`, so it never resizes when the chrome BESIDE
// the tabs does: the panel buttons animating their width through a stage change, their
// labels switched on or off, the brand column following the workspace rail. Watching
// the header alone left the fit on the width from before such a change — screens packed
// into "+N" next to a run of empty header. The nav is watched too, and a nav-only resize
// must re-fit the strip.
describe('the tab nav is observed, not only the header', () => {
  class FakeResizeObserver {
    static last: FakeResizeObserver | null = null
    observed = new Set<Element>()
    constructor(public callback: () => void) { FakeResizeObserver.last = this }
    observe(el: Element) { this.observed.add(el) }
    unobserve(el: Element) { this.observed.delete(el) }
    disconnect() { this.observed.clear() }
  }

  let dispose: (() => void) | null = null

  afterEach(() => {
    dispose?.()
    dispose = null
    vi.unstubAllGlobals()
  })

  it('watches the nav the strip reported before the header registered', async () => {
    vi.stubGlobal('ResizeObserver', FakeResizeObserver)
    // The strip's onMounted runs before the header's: the nav is already known here.
    api.reportChromeEls({ tabsNav: nav })
    dispose = api.registerHeaderEl(header)
    const ro = FakeResizeObserver.last!
    expect(ro.observed.has(header)).toBe(true)
    expect(ro.observed.has(nav)).toBe(true)

    // A re-mounted strip moves the watch to its new nav.
    const nextNav = document.createElement('nav')
    api.reportChromeEls({ tabsNav: nextNav })
    expect(ro.observed.has(nav)).toBe(false)
    expect(ro.observed.has(nextNav)).toBe(true)
    api.reportChromeEls({ tabsNav: nav })
  })

  it('re-fits the strip when only the nav changes width', async () => {
    vi.stubGlobal('ResizeObserver', FakeResizeObserver)
    api.reportChromeEls({ tabsNav: nav })
    widths(evenWidths())
    Object.assign(view, { clientW: 1000, navW: 500 })
    dispose = api.registerHeaderEl(header)
    await wait(160) // let any staged release from earlier suites finish
    expect(api.tabLayout.value.showOverflow).toBe(false)

    // The panels widen (labels on): the header keeps its width, the nav loses room.
    view.navW = 200
    FakeResizeObserver.last!.callback()
    await wait(40)
    expect(api.tabLayout.value.showOverflow).toBe(true)

    // …and get it back when they narrow again: every screen returns, no gap left.
    view.navW = 500
    FakeResizeObserver.last!.callback()
    await wait(40)
    expect(api.tabLayout.value.showOverflow).toBe(false)
    expect(api.tabLayout.value.visibleIds).toEqual(ids)
  })
})

// What a link click inside a widget is allowed to do.
//
// Almost every case here is a REFUSAL, and that is the point: the ordering of the
// guards is the design. Nothing may be created until classification, the setting,
// the modifier escape, the dedupe, the per-screen cap and the paywall have each
// had their chance — because a refusal that happens after creation has already
// cost a widget record, an undo step and a canvas slot, and the user has to clean
// it up by hand.

import { describe, it, expect, vi, beforeEach } from 'vitest'
import { ref } from 'vue'
import { mockNuxtImport } from '@nuxt/test-utils/runtime'

const { h } = vi.hoisted(() => ({
  h: {
    // Explicitly nullable: null is the store's "locked, or no room without
    // resizing something the user placed by hand" answer, and it has a case below.
    addSiteWidget: vi.fn(async (): Promise<string | null> => 'new-widget'),
    focusWidget: vi.fn(),
    dashboards: [] as { id: string; widgets: { id: string }[] }[],
    activeDashboard: null as { id: string; widgets: { id: string }[] } | null,
    embeds: {} as Record<string, string>,
    allows: vi.fn(() => true),
    promptUpgrade: vi.fn(),
    granted: vi.fn(() => false),
    grant: vi.fn(() => true),
    remaining: vi.fn(() => 0),
    linkOpensWidget: true,
    launch: vi.fn(() => ({ resolve: vi.fn(), abort: vi.fn() })),
    navigateTo: vi.fn(),
    notify: vi.fn(),
    windowOpen: vi.fn(),
    reducedMotion: true
  }
}))

mockNuxtImport('useDashboards', () => () => ({
  addSiteWidget: h.addSiteWidget,
  focusWidget: h.focusWidget,
  dashboards: ref(h.dashboards),
  activeDashboard: ref(h.activeDashboard)
}))
mockNuxtImport('useWidgetEmbeds', () => () => ({ embeds: ref(h.embeds) }))
mockNuxtImport('useWebEmbedAccess', () => () => ({
  allows: h.allows,
  planName: () => 'Supporter',
  promptUpgrade: h.promptUpgrade
}))
mockNuxtImport('useSiteLaunchQuota', () => () => ({
  granted: h.granted, grant: h.grant, remaining: h.remaining
}))
mockNuxtImport('useLinkOpensWidget', () => () => ref(h.linkOpensWidget))
mockNuxtImport('useSiteFly', () => () => ({
  launch: h.launch, request: ref(null), waitForDestination: vi.fn(), complete: vi.fn(), clearRequest: vi.fn()
}))
mockNuxtImport('navigateTo', () => h.navigateTo)

vi.mock('~/utils/notify', async (orig) => ({
  ...(await orig<typeof import('~/utils/notify')>()),
  notify: (...a: unknown[]) => h.notify(...a)
}))
// Reduced motion is the default here: it exercises the whole decision table
// without any of the animation machinery, which SiteLaunchFly.test.ts covers.
vi.mock('~/utils/motion/flight', async (orig) => ({
  ...(await orig<typeof import('~/utils/motion/flight')>()),
  prefersReducedMotion: () => h.reducedMotion,
  waitForStableRect: async () => null
}))

import { useSiteLaunch, __resetSiteLaunch } from '~/composables/widgets/useSiteLaunch'

// Read the real origin rather than stubbing window.location: the composable
// compares against it live, and a stub that doesn't take makes this case pass
// for the wrong reason.
const APP_ORIGIN = window.location.origin

function click(over: Partial<{ href: string; text: string; alt: boolean; sourceWidgetId: string }> = {}) {
  return useSiteLaunch().openFromWidget({
    href: 'https://example.com/story',
    text: 'Read it',
    alt: false,
    rect: { x: 10, y: 20, w: 120, h: 18 },
    sourceWidgetId: 'src',
    ...over
  })
}

beforeEach(() => {
  vi.clearAllMocks()
  __resetSiteLaunch()
  h.dashboards = [{ id: 'd1', widgets: [{ id: 'src' }] }]
  h.activeDashboard = h.dashboards[0]!
  h.embeds = {}
  h.allows.mockReturnValue(true)
  h.remaining.mockReturnValue(0)
  h.addSiteWidget.mockResolvedValue('new-widget')
  h.linkOpensWidget = true
  h.reducedMotion = true
  vi.stubGlobal('open', h.windowOpen)
  // The launcher itself no longer calls any embed route — the widget's own
  // runtime preflights framing. Stubbed so a stray fetch can't hit the network.
  vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => ({}) })) as unknown as typeof fetch)
})

describe('classification', () => {
  it('opens an external site as a widget', async () => {
    await click()
    expect(h.addSiteWidget).toHaveBeenCalledWith(
      expect.objectContaining({ url: 'https://example.com/story', near: 'src' }),
      'd1'
    )
  })

  it('navigates in-app for a relative href and creates NOTHING', async () => {
    // widgetPrompt asks the model for `/${username}` profile links, and our own
    // origin in a WEB_SANDBOX frame is a privilege escalation, not a footgun.
    await click({ href: '/alice' })
    expect(h.navigateTo).toHaveBeenCalledWith('/alice')
    expect(h.addSiteWidget).not.toHaveBeenCalled()
  })

  it('navigates in-app for an absolute link to our own origin', async () => {
    await click({ href: `${APP_ORIGIN}/alice` })
    expect(h.navigateTo).toHaveBeenCalledWith('/alice')
    expect(h.addSiteWidget).not.toHaveBeenCalled()
  })

  it('hands mailto and http to a real tab', async () => {
    await click({ href: 'mailto:a@b.com' })
    expect(h.windowOpen).toHaveBeenCalledWith('mailto:a@b.com', '_blank', 'noopener,noreferrer')
    await click({ href: 'http://example.com', sourceWidgetId: 'other' })
    expect(h.windowOpen).toHaveBeenCalledWith('http://example.com', '_blank', 'noopener,noreferrer')
    expect(h.addSiteWidget).not.toHaveBeenCalled()
  })

  it('ignores in-page anchors — widget tab UIs depend on it', async () => {
    await click({ href: '#tab-2' })
    expect(h.addSiteWidget).not.toHaveBeenCalled()
    expect(h.windowOpen).not.toHaveBeenCalled()
    expect(h.navigateTo).not.toHaveBeenCalled()
  })
})

describe('escape hatches', () => {
  it('⌘/Ctrl/middle-click opens a real browser tab instead', async () => {
    await click({ alt: true })
    expect(h.windowOpen).toHaveBeenCalledWith('https://example.com/story', '_blank', 'noopener,noreferrer')
    expect(h.addSiteWidget).not.toHaveBeenCalled()
  })

  it('the setting turns the whole behaviour off', async () => {
    h.linkOpensWidget = false
    await click()
    expect(h.windowOpen).toHaveBeenCalled()
    expect(h.addSiteWidget).not.toHaveBeenCalled()
  })
})

describe('one widget per URL', () => {
  it('focuses the existing widget instead of making a second', async () => {
    h.dashboards = [{ id: 'd1', widgets: [{ id: 'src' }, { id: 'already' }] }]
    h.activeDashboard = h.dashboards[0]!
    h.embeds = { already: 'https://www.example.com/story/?utm_source=x' }
    await click()
    // Same page despite www., the trailing slash and a campaign param.
    expect(h.focusWidget).toHaveBeenCalledWith('d1', 'already')
    expect(h.addSiteWidget).not.toHaveBeenCalled()
  })

  it('remembers what it opened, so the second click dedupes too', async () => {
    await click()
    expect(h.addSiteWidget).toHaveBeenCalledTimes(1)
    h.dashboards[0]!.widgets.push({ id: 'new-widget' })
    await click({ sourceWidgetId: 'other' })
    expect(h.addSiteWidget).toHaveBeenCalledTimes(1)
    expect(h.focusWidget).toHaveBeenCalledWith('d1', 'new-widget')
  })

  it('swallows a stuttered double-click', async () => {
    await Promise.all([click(), click()])
    expect(h.addSiteWidget).toHaveBeenCalledTimes(1)
  })
})

describe('bounds', () => {
  it('refuses past the per-screen cap — a feed widget has unbounded links', async () => {
    for (let i = 0; i < 8; i++) {
      h.addSiteWidget.mockResolvedValueOnce(`w${i}`)
      await click({ href: `https://example.com/${i}`, sourceWidgetId: `s${i}` })
    }
    expect(h.addSiteWidget).toHaveBeenCalledTimes(8)
    await click({ href: 'https://example.com/9', sourceWidgetId: 's9' })
    expect(h.addSiteWidget).toHaveBeenCalledTimes(8)
    expect(h.notify).toHaveBeenCalledWith(expect.objectContaining({ level: 'warn' }))
  })

  // The store only refuses a locked (or vanished) screen now — a full canvas
  // grows or makes room instead of sending back null, so this path no longer
  // means "no space" and must not say so.
  it('reports when the store refuses rather than failing silently', async () => {
    h.addSiteWidget.mockResolvedValue(null)
    await click()
    expect(h.notify).toHaveBeenCalledWith(expect.objectContaining({ level: 'warn' }))
  })
})

// A site that refuses to be framed used to land a static card here, which could
// never reach the server preview or the remote browser — the two rungs that exist
// for exactly those pages. Every launch is a real ctx.embed.web widget now, and
// the runtime's blocked panel owns what happens next.
describe('the embed ladder', () => {
  it('never pre-empts the embed with a card of its own', async () => {
    await click()
    expect(h.addSiteWidget).toHaveBeenCalledWith(
      expect.not.objectContaining({ mode: expect.anything() }),
      'd1'
    )
  })
})

describe('the paywall', () => {
  it('spends the one free launch for an unentitled account', async () => {
    h.allows.mockReturnValue(false)
    h.remaining.mockReturnValue(1)
    await click()
    expect(h.addSiteWidget).toHaveBeenCalled()
    // Granted on the created widget, so the render-time gate honours it.
    expect(h.grant).toHaveBeenCalledWith('new-widget')
  })

  it('upsells WITHOUT creating anything once the free launch is spent', async () => {
    h.allows.mockReturnValue(false)
    h.remaining.mockReturnValue(0)
    await click()
    expect(h.addSiteWidget).not.toHaveBeenCalled()
    expect(h.grant).not.toHaveBeenCalled()
    expect(h.notify).toHaveBeenCalledWith(expect.objectContaining({ kind: 'promo' }))
  })

  it('grants unconditionally — a blocked site needs the gate cleared too', async () => {
    // Whether the site can be framed is the widget runtime's discovery, not the
    // launcher's. Withholding the grant from a blocked one would replace the
    // panel offering the server preview with a bare "upgrade to Supporter".
    h.allows.mockReturnValue(false)
    h.remaining.mockReturnValue(1)
    await click({ href: 'https://blocked.example.com/' })
    expect(h.grant).toHaveBeenCalledWith('new-widget')
  })
})

describe('reduced motion', () => {
  it('creates the widget and says where it went, with no flight at all', async () => {
    await click()
    expect(h.addSiteWidget).toHaveBeenCalled()
    expect(h.launch).not.toHaveBeenCalled()
    // The flyer is normally the only thing that says where the widget went.
    expect(h.notify).toHaveBeenCalledWith(expect.objectContaining({ level: 'success' }))
  })
})

// Links the copilot renders reach the same decision table through a real DOM
// event instead of a sandbox message — there is no source widget, and the anchor
// is a live one the browser would otherwise follow.
describe('links in the app\'s own DOM', () => {
  function linkClick(href: string, init: MouseEventInit = {}) {
    const a = document.createElement('a')
    a.setAttribute('href', href)
    a.textContent = 'Read it'
    document.body.append(a)
    const e = new MouseEvent('click', { button: 0, bubbles: true, cancelable: true, ...init })
    Object.defineProperty(e, 'target', { value: a })
    return e
  }

  function open(href = 'https://example.com/story') {
    return useSiteLaunch().openFromLink({ href, text: 'Read it', alt: false, rect: { x: 10, y: 20, w: 120, h: 18 } })
  }

  it('opens on the canvas with no parent widget to sit beside', async () => {
    await open()
    expect(h.addSiteWidget).toHaveBeenCalledWith(
      expect.objectContaining({ url: 'https://example.com/story', near: undefined }),
      'd1'
    )
  })

  it('debounces per link, not per transcript', async () => {
    // Two sources cited in one answer, clicked back to back: a source key shared
    // by every link in the panel would have swallowed the second.
    await open('https://example.com/a')
    await open('https://example.com/b')
    expect(h.addSiteWidget).toHaveBeenCalledTimes(2)
  })

  it('takes the click off the browser, so the app is never navigated away', async () => {
    const e = linkClick('https://example.com/story')
    useSiteLaunch().onLinkClick(e)
    expect(e.defaultPrevented).toBe(true)
    await vi.waitFor(() => expect(h.addSiteWidget).toHaveBeenCalled())
  })

  it('leaves a ⌘/Ctrl click to the browser — unlike a sandbox, this anchor is real', () => {
    const e = linkClick('https://example.com/story', { metaKey: true })
    useSiteLaunch().onLinkClick(e)
    // Cancelling it and calling window.open ourselves risks opening two tabs.
    expect(e.defaultPrevented).toBe(false)
    expect(h.windowOpen).not.toHaveBeenCalled()
    expect(h.addSiteWidget).not.toHaveBeenCalled()
  })

  it('leaves an in-page anchor to the browser', () => {
    const e = linkClick('#top')
    useSiteLaunch().onLinkClick(e)
    expect(e.defaultPrevented).toBe(false)
    expect(h.addSiteWidget).not.toHaveBeenCalled()
  })
})

describe('bringing the new box into view', () => {
  // A box on a scrollable screen lands PAST THE FOLD by design, so this path is
  // now routine rather than phone-only — and `el.scrollIntoView` is the wrong
  // tool for it: it centres the box in every scrollable ancestor, and the
  // workspace track is one of them (several viewports tall, overflow clipped,
  // moved by transform). Scrolling THAT shunts the whole app up and leaves dead
  // space under the canvas with no scrollbar to put it back.
  // A box 900px down is past both the fold and the window, so the launcher has to
  // reach it; 100..530 across a 1440-wide port means it is already in view
  // horizontally.
  function canvasBelowTheFold() {
    document.body.innerHTML = ''
    const scroller = document.createElement('div')
    scroller.setAttribute('data-nexow-dashboard-canvas', '')
    const box = document.createElement('div')
    box.setAttribute('data-widget-id', 'new-widget')
    scroller.append(box)
    document.body.append(scroller)

    const scrollTo = vi.fn()
    const scrollIntoView = vi.fn()
    scroller.getBoundingClientRect = () => ({ top: 0, left: 0, width: 1440, height: 800 }) as DOMRect
    box.getBoundingClientRect = () => ({ top: 900, left: 100, width: 430, height: 500 }) as DOMRect
    scroller.scrollTo = scrollTo as unknown as HTMLElement['scrollTo']
    box.scrollIntoView = scrollIntoView as unknown as HTMLElement['scrollIntoView']
    return { scrollTo, scrollIntoView }
  }

  it('scrolls the canvas itself, never the box into view', async () => {
    const { scrollTo, scrollIntoView } = canvasBelowTheFold()
    await click()
    expect(scrollIntoView).not.toHaveBeenCalled()
    // Centred in the canvas: 0 + 900 - (800 - 500) / 2.
    expect(scrollTo).toHaveBeenCalledWith(expect.objectContaining({ top: 750, behavior: 'auto' }))
  })

  it('leaves an axis the box already fits on where it was', async () => {
    // Off-screen vertically must not drag a horizontally-scrolling screen sideways.
    const { scrollTo } = canvasBelowTheFold()
    await click()
    expect(scrollTo).toHaveBeenCalledWith(expect.objectContaining({ left: 0 }))
  })
})

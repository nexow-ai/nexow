// The live widget preview embedded in a shared post. The promises here:
//
// - a feed of shared widgets must NOT spin up every sandbox at once — mount is
//   deferred until the post scrolls near the viewport AND gated by the global
//   live-preview budget (sandboxed srcdoc iframes run on the host page's main
//   thread, so an unbounded mosaic freezes the whole app);
// - a tile that scrolls away RELEASES its budget slot (the runtime unmounts) so
//   the slots rotate with the viewport;
// - a tile that can't run live still shows something truthful — the captured
//   thumbnail when the payload carries one, a static placeholder otherwise —
//   and that picture stays on screen until the live widget has painted under it;
// - a post whose published payload carries no runnable code says so rather than
//   sitting on a blank tile forever.
//
// The sandbox bridge is stubbed the same way test/components/widgets/Runtime.test.ts
// stubs it — the postMessage protocol has its own suite, and a real one would
// leak a window listener between tests.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { nextTick } from 'vue'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import { flushPromises, type VueWrapper } from '@vue/test-utils'
import CommunityWidgetPreview from '~/components/community/CommunityWidgetPreview.vue'
import WidgetRuntime from '~/components/widgets/Runtime.vue'
import { MAX_LIVE_PREVIEWS, __resetLivePreviewBudget } from '~/composables/community/useLivePreviewBudget'
import { __resetWidgetMountQueue } from '~/widgets/mountQueue'
import type { WidgetArtifact } from '~/types/profileFeed'

const pauseData = vi.fn()
const resumeData = vi.fn()
const holdFrame = vi.fn()

vi.mock('~/composables/widgets/useWidgetBridge', () => ({
  useWidgetBridge: vi.fn(() => ({
    onMessage: vi.fn(),
    clearSubs: vi.fn(),
    pauseData,
    resumeData,
    holdFrame,
    postTheme: vi.fn(),
    capture: vi.fn(),
    dispose: vi.fn()
  }))
}))

vi.mock('~/composables/connections/useConnections', () => ({
  useConnections: vi.fn(() => ({ ensureLoaded: vi.fn(), runtimeConnFor: vi.fn(() => null) }))
}))

interface EntryLike { isIntersecting: boolean }

class FakeIntersectionObserver {
  static instances: FakeIntersectionObserver[] = []
  observed: unknown[] = []
  disconnected = false
  constructor(private readonly cb: (entries: EntryLike[]) => void) {
    FakeIntersectionObserver.instances.push(this)
  }

  observe(el: unknown) {
    this.observed.push(el)
  }

  unobserve() {}
  disconnect() {
    this.disconnected = true
  }

  fire(isIntersecting: boolean) {
    this.cb([{ isIntersecting }])
  }
}

const globals = globalThis as unknown as { IntersectionObserver: unknown }
let originalIO: unknown

beforeEach(() => {
  originalIO = globals.IntersectionObserver
  FakeIntersectionObserver.instances = []
  globals.IntersectionObserver = FakeIntersectionObserver
  pauseData.mockClear()
  resumeData.mockClear()
  holdFrame.mockClear()
  __resetLivePreviewBudget()
  // What this suite measures is the LIVE-PREVIEW budget. WidgetRuntime also queues
  // its own mount behind the shared render queue (~/widgets/mountQueue, one or two
  // sandboxes booting at a time) — a second, independent limit that would otherwise
  // be the one these assertions actually observe. Open it wide so the numbers below
  // are the budget's own.
  __resetWidgetMountQueue(99)
})

afterEach(() => {
  globals.IntersectionObserver = originalIO
  // Unmount everything each test mounted: a leftover preview keeps its budget
  // watcher alive and would steal the slots of the NEXT test's tiles.
  mountedWrappers.splice(0).forEach((w) => {
    try {
      w.unmount()
    } catch {
      // Already unmounted by the test itself.
    }
  })
})

function artifact(over: Partial<WidgetArtifact> = {}): WidgetArtifact {
  return {
    kind: 'widget',
    title: 'Price ticker',
    versions: [{ id: 'v1', prompt: 'ticker', code: 'export function render(){}', createdAt: 1 }],
    activeVersionId: 'v1',
    ...over
  }
}

const mountedWrappers: VueWrapper[] = []

const mount = async (props: {
  postId: string
  artifact: WidgetArtifact
  compact?: boolean
  eager?: boolean
  fitPicture?: boolean
  preload?: boolean
  preloadData?: boolean
  release?: boolean
}): Promise<VueWrapper> => {
  const wrapper = await (mountSuspended(CommunityWidgetPreview, { props }) as unknown as Promise<VueWrapper>)
  mountedWrappers.push(wrapper)
  return wrapper
}

const observer = (index = 0) => FakeIntersectionObserver.instances[index]!

describe('CommunityWidgetPreview', () => {
  it('waits off-screen: a static placeholder, not a sandbox', async () => {
    const wrapper = await mount({ postId: 'p1', artifact: artifact() })
    expect(wrapper.find('iframe').exists()).toBe(false)
    // The placeholder names the widget — the code is fine, it just isn't running.
    expect(wrapper.text()).toContain('Price ticker')
    expect(wrapper.text()).not.toContain('unavailable')
    expect(observer().observed).toHaveLength(1)
  })

  it('boots the sandbox once the post scrolls into view', async () => {
    const wrapper = await mount({ postId: 'p1', artifact: artifact() })
    observer().fire(true)
    await nextTick()
    const iframe = wrapper.find('iframe')
    expect(iframe.exists()).toBe(true)
    expect(iframe.attributes('sandbox')).toBe('allow-scripts')
    expect(resumeData).toHaveBeenCalled()
  })

  it('unmounts and frees its budget slot when the post scrolls away', async () => {
    const wrapper = await mount({ postId: 'p1', artifact: artifact() })
    observer().fire(true)
    await nextTick()
    expect(wrapper.find('iframe').exists()).toBe(true)
    observer().fire(false)
    await nextTick()
    // The sandbox is gone (its slot returned to the pool); the tile falls back
    // to the static placeholder until it scrolls back in.
    expect(wrapper.find('iframe').exists()).toBe(false)
    observer().fire(true)
    await nextTick()
    expect(wrapper.find('iframe').exists()).toBe(true)
  })

  it('caps concurrently-live previews at the global budget', async () => {
    const wrappers: VueWrapper[] = []
    for (let i = 0; i < MAX_LIVE_PREVIEWS + 1; i++) {
      wrappers.push(await mount({ postId: `p${i}`, artifact: artifact() }))
    }
    FakeIntersectionObserver.instances.forEach((io) => io.fire(true))
    await nextTick()
    // The runtime's mount queue grants one sandbox per task and the rest a slice
    // apart (see widgets/mountQueue), so the budget fills over a few slices.
    const liveCount = () => wrappers.filter((w) => w.find('iframe').exists()).length
    await vi.waitFor(() => { expect(liveCount()).toBe(MAX_LIVE_PREVIEWS) }, { timeout: 3000 })
    await nextTick()
    expect(liveCount()).toBe(MAX_LIVE_PREVIEWS)
    // The tile over budget still shows its named placeholder, not a blank.
    const overflow = wrappers.find((w) => !w.find('iframe').exists())!
    expect(overflow.text()).toContain('Price ticker')
  })

  it('hands a freed slot to a visible tile that lost the race', async () => {
    const wrappers: VueWrapper[] = []
    for (let i = 0; i < MAX_LIVE_PREVIEWS + 1; i++) {
      wrappers.push(await mount({ postId: `p${i}`, artifact: artifact() }))
    }
    FakeIntersectionObserver.instances.forEach((io) => io.fire(true))
    await nextTick()
    expect(wrappers[MAX_LIVE_PREVIEWS]!.find('iframe').exists()).toBe(false)
    // The first tile scrolls away — its slot should reach the waiting tile.
    // The release → re-acquire → re-render chain spans several scheduler
    // flushes across separate mounted apps, so poll rather than count ticks.
    observer(0).fire(false)
    await vi.waitFor(() => {
      expect(wrappers[0]!.find('iframe').exists()).toBe(false)
      expect(wrappers[MAX_LIVE_PREVIEWS]!.find('iframe').exists()).toBe(true)
    })
  })

  it('shows the captured thumbnail while it has no slot', async () => {
    __resetLivePreviewBudget()
    // Exhaust the budget first.
    const holders: VueWrapper[] = []
    for (let i = 0; i < MAX_LIVE_PREVIEWS; i++) {
      holders.push(await mount({ postId: `h${i}`, artifact: artifact() }))
    }
    FakeIntersectionObserver.instances.forEach((io) => io.fire(true))
    await nextTick()
    const wrapper = await mount({
      postId: 'thumb',
      artifact: artifact({ thumbnail: 'data:image/png;base64,abc' })
    })
    observer(MAX_LIVE_PREVIEWS).fire(true)
    await nextTick()
    expect(wrapper.find('iframe').exists()).toBe(false)
    const img = wrapper.find('img')
    expect(img.exists()).toBe(true)
    expect(img.attributes('src')).toBe('data:image/png;base64,abc')
  })

  it('fits the capture whole over a blurred copy of itself, so nothing useful is cropped', async () => {
    // Off-screen, so no slot: the capture is what shows.
    const thumbnail = 'data:image/png;base64,abc'
    const fitted = await mount({ postId: 'fit', artifact: artifact({ thumbnail }) })
    const [backdrop, picture] = fitted.findAll(`img[src="${thumbnail}"]`)
    expect(backdrop!.classes()).toContain('phone-backdrop')
    expect(backdrop!.attributes('aria-hidden')).toBe('true')
    expect(picture!.classes()).toContain('object-contain')
    expect(picture!.attributes('alt')).toBe('Price ticker')

    // A host that wants a full-bleed texture opts out and gets the cropped capture.
    const cropped = await mount({ postId: 'crop', artifact: artifact({ thumbnail }), fitPicture: false })
    const pictures = cropped.findAll(`img[src="${thumbnail}"]`)
    expect(pictures).toHaveLength(1)
    expect(pictures[0]!.classes()).toContain('object-cover')
    expect(cropped.find('img.phone-backdrop').exists()).toBe(false)
  })

  it('keeps the picture on screen while the live widget boots under it, then hands over in place', async () => {
    const thumbnail = 'data:image/png;base64,abc'
    const wrapper = await mount({ postId: 'swap', artifact: artifact({ thumbnail }) })
    expect(wrapper.attributes('data-card-state')).toBe('picture')
    observer().fire(true)
    await nextTick()
    // The sandbox is mounted, but the picture is still what the reader sees.
    expect(wrapper.find('iframe').exists()).toBe(true)
    const picture = wrapper.find('[data-card-picture]')
    expect(picture.classes()).toContain('opacity-100')
    expect(wrapper.attributes('data-card-state')).toBe('picture')

    // The runtime says the widget has painted: the live layer takes over in the same box.
    wrapper.findComponent(WidgetRuntime).vm.$emit('revealed')
    await nextTick()
    expect(wrapper.attributes('data-card-state')).toBe('live')
    expect(wrapper.find('[data-card-picture]').classes()).toContain('opacity-0')
    // The live layer is laid over the picture by a wrapper of its own: the runtime's
    // root is `relative`, so `absolute` handed to it would lose and push it below.
    const layer = wrapper.find('[data-card-live]')
    expect(layer.classes()).toEqual(expect.arrayContaining(['absolute', 'inset-0', 'opacity-100']))
    expect(layer.find('iframe').exists()).toBe(true)

    // Scrolled away: the slot goes back and the picture is what shows again.
    observer().fire(false)
    await nextTick()
    expect(wrapper.find('iframe').exists()).toBe(false)
    expect(wrapper.attributes('data-card-state')).toBe('picture')
    expect(wrapper.find('[data-card-picture]').classes()).toContain('opacity-100')
  })

  it('renders immediately where there is no IntersectionObserver', async () => {
    globals.IntersectionObserver = undefined
    const wrapper = await mount({ postId: 'p1', artifact: artifact() })
    expect(wrapper.find('iframe').exists()).toBe(true)
    expect(resumeData).toHaveBeenCalled()
  })

  it('boots immediately when eager (modals / listing pages), outside the budget', async () => {
    // Exhaust the budget: eager surfaces must still get their widget.
    const holders: VueWrapper[] = []
    for (let i = 0; i < MAX_LIVE_PREVIEWS; i++) {
      holders.push(await mount({ postId: `h${i}`, artifact: artifact() }))
    }
    FakeIntersectionObserver.instances.forEach((io) => io.fire(true))
    await nextTick()
    const wrapper = await mount({ postId: 'p1', artifact: artifact(), eager: true })
    expect(wrapper.find('iframe').exists()).toBe(true)
    expect(resumeData).toHaveBeenCalled()
    // No observer of its own — the host asked for the widget up front.
    expect(FakeIntersectionObserver.instances).toHaveLength(MAX_LIVE_PREVIEWS)
  })

  it('parks feed sandboxes while an eager detail preview is open', async () => {
    const feed = await mount({ postId: 'feed', artifact: artifact() })
    observer().fire(true)
    await nextTick()
    expect(feed.find('iframe').exists()).toBe(true)

    const detail = await mount({ postId: 'detail', artifact: artifact(), eager: true })
    await nextTick()
    expect(detail.find('iframe').exists()).toBe(true)
    // Catalogue / mosaic tiles under the overlay must drop their runtime — they
    // share the host main thread with the detail sandbox.
    expect(feed.find('iframe').exists()).toBe(false)

    detail.unmount()
    await nextTick()
    // Slot returns with the detail hold; a still-visible feed tile goes live again.
    await vi.waitFor(() => {
      expect(feed.find('iframe').exists()).toBe(true)
    })
  })

  it('honours a host paused prop on eager surfaces', async () => {
    const wrapper = await mount({ postId: 'p1', artifact: artifact(), eager: true })
    expect(wrapper.findComponent(WidgetRuntime).props('paused')).toBe(false)
    await wrapper.setProps({ paused: true })
    expect(wrapper.findComponent(WidgetRuntime).props('paused')).toBe(true)
  })

  it('says so when the published payload has no runnable code', async () => {
    const wrapper = await mount({
      postId: 'p1',
      artifact: artifact({ versions: [], activeVersionId: null })
    })
    expect(wrapper.text()).toContain('This widget preview is unavailable.')
    // …and it never boots a sandbox it could never fill.
    observer().fire(true)
    await nextTick()
    expect(wrapper.find('iframe').exists()).toBe(false)
  })

  it('gives up when the version pointer resolves to nothing in a real history', async () => {
    const wrapper = await mount({
      postId: 'p1',
      artifact: artifact({
        versions: [
          { id: 'v1', prompt: 'a', code: 'export function render(){}', createdAt: 1 },
          { id: 'v2', prompt: 'b', code: 'export function render(){}', createdAt: 2 }
        ],
        activeVersionId: 'missing'
      })
    })
    expect(wrapper.text()).toContain('This widget preview is unavailable.')
  })

  it('still previews a single-version share whose pointer was never stamped', async () => {
    globals.IntersectionObserver = undefined
    const wrapper = await mount({
      postId: 'p1',
      artifact: artifact({ activeVersionId: null })
    })
    expect(wrapper.find('iframe').exists()).toBe(true)
  })

  it('keeps a 200px floor by default and drops it for a compact strip', async () => {
    const full = await mount({ postId: 'p1', artifact: artifact() })
    expect(full.find('[aria-label="Price ticker"]').classes()).toContain('min-h-[200px]')

    const compact = await mount({ postId: 'p1', artifact: artifact(), compact: true })
    expect(compact.find('[aria-label="Price ticker"]').classes()).not.toContain('min-h-[200px]')
  })

  it('scopes the sandbox to the post so two shares of one widget stay separate', async () => {
    const wrapper = await mount({ postId: 'post-a', artifact: artifact() })
    observer().fire(true)
    await nextTick()
    // The runtime identity is derived from the POST, not the widget — otherwise two
    // posts of the same widget would collide on one sandbox id.
    const runtime = wrapper.findComponent(WidgetRuntime)
    expect(runtime.props('widgetId')).toBe('community:post-a')
    expect(runtime.props('code')).toBe('export function render(){}')
    expect(runtime.props('paused')).toBe(false)
    // Feed tiles run with inert embeds — a preview must not load external pages.
    expect(runtime.props('embedsInert')).toBe(true)
  })

  it('keeps embeds live on eager surfaces (the widget is the point there)', async () => {
    const wrapper = await mount({ postId: 'p1', artifact: artifact(), eager: true })
    const runtime = wrapper.findComponent(WidgetRuntime)
    expect(runtime.props('embedsInert')).toBe(false)
  })

  // One small button on any surface that shows a published widget — feed, post, listing —
  // switches to the widget's docs. The sandbox stays mounted underneath, parked.
  it('switches between the widget and its docs, parking the sandbox while docs show', async () => {
    const withDocs = artifact({
      versions: [{
        id: 'v1',
        prompt: 'ticker',
        code: 'export function render(){}',
        files: [
          { path: 'index.js', code: 'export function render(){}' },
          { path: 'README.md', code: '# Price ticker\n\nStreams the last trade.' }
        ],
        createdAt: 1
      }]
    })
    const wrapper = await mount({ postId: 'p1', artifact: withDocs, eager: true })
    const toggle = wrapper.find('[data-testid="widget-docs-toggle"]')
    expect(toggle.exists()).toBe(true)
    expect(wrapper.find('[data-testid="widget-docs-pane"]').exists()).toBe(false)

    await toggle.trigger('click')
    await flushPromises()
    await nextTick()
    expect(wrapper.find('[data-testid="widget-docs-pane"]').text()).toContain('Streams the last trade.')
    expect(wrapper.findComponent(WidgetRuntime).exists()).toBe(true)
    expect(wrapper.findComponent(WidgetRuntime).props('paused')).toBe(true)

    await wrapper.find('[data-testid="widget-docs-toggle"]').trigger('click')
    expect(wrapper.find('[data-testid="widget-docs-pane"]').exists()).toBe(false)
    expect(wrapper.findComponent(WidgetRuntime).props('paused')).toBe(false)
  })

  it('offers no docs switch for a widget without docs', async () => {
    const wrapper = await mount({ postId: 'p1', artifact: artifact(), eager: true })
    expect(wrapper.find('[data-testid="widget-docs-toggle"]').exists()).toBe(false)
  })

  it('stops observing and frees its slot when the post leaves the feed', async () => {
    const wrapper = await mount({ postId: 'p1', artifact: artifact() })
    observer().fire(true)
    await nextTick()
    wrapper.unmount()
    expect(observer().disconnected).toBe(true)
    // The slot is back: a fresh preview can go live immediately.
    const next = await mount({ postId: 'p2', artifact: artifact() })
    observer(1).fire(true)
    await nextTick()
    expect(next.find('iframe').exists()).toBe(true)
  })

  // The vertical feed mounts its next slides before they are seen.
  it('mounts ahead held, data live, and shows it without a pause/resume round trip', async () => {
    const wrapper = await mount({ postId: 'p1', artifact: artifact(), preload: true, preloadData: true })
    await nextTick()
    const runtime = wrapper.findComponent(WidgetRuntime)
    expect(runtime.exists()).toBe(true)
    expect(runtime.props('paused')).toBe(false)
    expect(runtime.props('held')).toBe(true)
    expect(holdFrame).toHaveBeenLastCalledWith(true)
    expect(pauseData).not.toHaveBeenCalled()

    observer().fire(true)
    await nextTick()
    expect(runtime.props('held')).toBe(false)
    expect(runtime.props('paused')).toBe(false)
    expect(holdFrame).toHaveBeenLastCalledWith(false)
    // Its data was never paused, so landing does not pause or re-fetch anything.
    expect(pauseData).not.toHaveBeenCalled()
  })

  it('lets go of a tile the host says is behind the reader, even while it touches the screen', async () => {
    const wrapper = await mount({ postId: 'p1', artifact: artifact() })
    observer().fire(true)
    await nextTick()
    expect(wrapper.find('iframe').exists()).toBe(true)
    await wrapper.setProps({ release: true })
    expect(wrapper.find('iframe').exists()).toBe(false)
  })

  it('mounts ahead held and paused when the host does not allow its data yet', async () => {
    const wrapper = await mount({ postId: 'p1', artifact: artifact(), preload: true })
    await nextTick()
    const runtime = wrapper.findComponent(WidgetRuntime)
    expect(runtime.props('paused')).toBe(true)
    // Still held: off screen, nothing animates, sounds or scrolls the page.
    expect(runtime.props('held')).toBe(true)
    expect(pauseData).toHaveBeenCalled()
  })
})

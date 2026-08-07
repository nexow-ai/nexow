// The live widget preview embedded in a shared post. Two promises matter here:
// a feed of shared widgets must NOT spin up every sandbox at once (mount is
// deferred until the post scrolls near the viewport, and scrolling away pauses
// the data instead of tearing the iframe down), and a post whose published
// payload carries no runnable code must say so rather than sit on a spinner
// forever.
//
// The sandbox bridge is stubbed the same way test/components/widgets/Runtime.test.ts
// stubs it — the postMessage protocol has its own suite, and a real one would
// leak a window listener between tests.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { nextTick } from 'vue'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import type { VueWrapper } from '@vue/test-utils'
import CommunityWidgetPreview from '~/components/community/CommunityWidgetPreview.vue'
import WidgetRuntime from '~/components/widgets/Runtime.vue'
import type { WidgetArtifact } from '~/types/profileFeed'

const pauseData = vi.fn()
const resumeData = vi.fn()

vi.mock('~/composables/widgets/useWidgetBridge', () => ({
  useWidgetBridge: vi.fn(() => ({
    onMessage: vi.fn(),
    clearSubs: vi.fn(),
    pauseData,
    resumeData,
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
})

afterEach(() => {
  globals.IntersectionObserver = originalIO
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

const mount = (props: {
  postId: string
  artifact: WidgetArtifact
  compact?: boolean
  eager?: boolean
}): Promise<VueWrapper> =>
  mountSuspended(CommunityWidgetPreview, { props }) as unknown as Promise<VueWrapper>

const observer = () => FakeIntersectionObserver.instances[0]!

describe('CommunityWidgetPreview', () => {
  it('waits off-screen: it observes instead of booting a sandbox', async () => {
    const wrapper = await mount({ postId: 'p1', artifact: artifact() })
    expect(wrapper.find('iframe').exists()).toBe(false)
    // The placeholder is a spinner, not the "unavailable" message — the code is fine.
    expect(wrapper.find('.animate-spin').exists()).toBe(true)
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
    expect(pauseData).not.toHaveBeenCalled()
  })

  it('pauses rather than unmounts when the post scrolls away again', async () => {
    const wrapper = await mount({ postId: 'p1', artifact: artifact() })
    observer().fire(true)
    await nextTick()
    observer().fire(false)
    await nextTick()
    // Still mounted (no re-import on the way back), but its data is paused.
    expect(wrapper.find('iframe').exists()).toBe(true)
    expect(pauseData).toHaveBeenCalled()
  })

  it('renders immediately where there is no IntersectionObserver', async () => {
    globals.IntersectionObserver = undefined
    const wrapper = await mount({ postId: 'p1', artifact: artifact() })
    expect(wrapper.find('iframe').exists()).toBe(true)
    expect(resumeData).toHaveBeenCalled()
  })

  it('boots immediately when eager (modals / listing pages)', async () => {
    const wrapper = await mount({ postId: 'p1', artifact: artifact(), eager: true })
    expect(wrapper.find('iframe').exists()).toBe(true)
    expect(resumeData).toHaveBeenCalled()
    // No observer — the host asked for the widget up front.
    expect(FakeIntersectionObserver.instances).toHaveLength(0)
  })

  it('says so when the published payload has no runnable code', async () => {
    const wrapper = await mount({
      postId: 'p1',
      artifact: artifact({ versions: [], activeVersionId: null })
    })
    expect(wrapper.text()).toContain('This widget preview is unavailable.')
    expect(wrapper.find('.animate-spin').exists()).toBe(false)
    // …and it never waits for a viewport it will never use.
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
  })

  it('stops observing when the post leaves the feed', async () => {
    const wrapper = await mount({ postId: 'p1', artifact: artifact() })
    wrapper.unmount()
    expect(observer().disconnected).toBe(true)
  })
})

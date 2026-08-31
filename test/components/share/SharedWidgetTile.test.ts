// One widget of a shared dashboard, as a visitor sees it. The split it enforces:
//
//   * A KEYED widget cannot run in a visitor's sandbox — it needs the owner's
//     credentials — so it renders the thumbnail frozen at publish time and never
//     mounts a runtime.
//   * A KEYLESS or STATIC widget runs the published code live, but deferred until
//     it is near the viewport and paused while off-screen, so a dense dashboard
//     doesn't spin up every iframe at once.
//
// And every data-bearing tile carries the honesty badge either way — including
// headerless ones, which get it floated over their content rather than dropped.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import SharedWidgetTile from '~/components/share/SharedWidgetTile.vue'
import type { AssetWidget } from '~/marketplace/assetTypes'
import type { SharedWidgetMeta } from '~/types/sharedScreens'

interface EntryLike { isIntersecting: boolean }

class FakeIntersectionObserver {
  static instances: FakeIntersectionObserver[] = []
  observed: unknown[] = []
  disconnected = false
  constructor(private readonly cb: (entries: EntryLike[]) => void, readonly options?: unknown) {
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
})

afterEach(() => {
  globals.IntersectionObserver = originalIO
})

function widget(over: Partial<AssetWidget> = {}): AssetWidget {
  return {
    ref: 'w1',
    title: 'BTC price',
    code: 'export function render(){}',
    fx: 0,
    fy: 0,
    fw: 1,
    fh: 1,
    ...over
  } as AssetWidget
}

const meta = (over: Partial<SharedWidgetMeta> = {}): SharedWidgetMeta =>
  ({ mode: 'live', ...over }) as SharedWidgetMeta

const mount = (props: Record<string, unknown> = {}) =>
  mountSuspended(SharedWidgetTile, {
    props: {
      widget: widget(),
      shareId: 'share-1',
      updatedAt: '2026-08-01T10:00:00.000Z',
      ...props
    },
    global: { stubs: { WidgetsRuntime: true } }
  })

const runtime = (w: Awaited<ReturnType<typeof mount>>) => w.findComponent({ name: 'WidgetsRuntime' })
const badge = (w: Awaited<ReturnType<typeof mount>>) => w.findComponent({ name: 'ShareDataBadge' })
const loader = (w: Awaited<ReturnType<typeof mount>>) => w.findComponent({ name: 'ThemesActiveLoader' })
const io = () => FakeIntersectionObserver.instances.at(-1)

describe('SharedWidgetTile', () => {
  describe('a keyed (snapshot) widget', () => {
    // Running it would fail on missing credentials; the thumbnail is what the
    // owner saw when they published.
    it('shows the frozen capture and never starts a runtime', async () => {
      const wrapper = await mount({ meta: meta({ mode: 'snapshot', thumb: 'data:image/png;base64,AAA' }) })

      expect(wrapper.find('img').attributes('src')).toBe('data:image/png;base64,AAA')
      expect(runtime(wrapper).exists()).toBe(false)
      expect(io()).toBeUndefined()
    })

    // A row published before thumbnails were captured has nothing to show; say
    // why rather than leaving an empty box.
    it('explains the empty tile when there is no capture', async () => {
      const wrapper = await mount({ meta: meta({ mode: 'snapshot' }) })

      expect(wrapper.text()).toContain("This widget needs the owner's data connection.")
      expect(wrapper.find('[name="i-lucide-lock"]').exists()).toBe(true)
    })

    it('dates the badge from the capture time', async () => {
      const wrapper = await mount({
        meta: meta({ mode: 'snapshot', capturedAt: '2026-07-04T10:00:00.000Z' })
      })

      expect(badge(wrapper).props('snapshotDate')).toContain('2026')
      expect(badge(wrapper).props('snapshotDate')).toContain('Jul')
    })

    // Older rows carry no capture time; the publish time is the honest fallback.
    it('falls back to the publish time when the capture has no date', async () => {
      const wrapper = await mount({ meta: meta({ mode: 'snapshot' }) })

      expect(badge(wrapper).props('snapshotDate')).toContain('Aug')
    })

    it('survives an unparseable date rather than printing Invalid Date', async () => {
      const wrapper = await mount({ meta: meta({ mode: 'snapshot', capturedAt: 'not-a-date' }) })

      expect(badge(wrapper).props('snapshotDate')).toBe('')
    })

    it('names the venues behind the freeze', async () => {
      const wrapper = await mount({
        meta: meta({ mode: 'snapshot', venues: ['Binance', 'Kraken'] })
      })

      expect(badge(wrapper).props('venues')).toBe('Binance, Kraken')
    })
  })

  describe('a live widget', () => {
    // Deferred mount: a dashboard of twenty tiles must not open twenty iframes at
    // once.
    it('waits until it is near the viewport before mounting', async () => {
      const wrapper = await mount({ meta: meta() })
      expect(runtime(wrapper).exists()).toBe(false)
      expect(loader(wrapper).exists()).toBe(true)

      io()!.fire(true)
      await wrapper.vm.$nextTick()
      expect(runtime(wrapper).exists()).toBe(true)
    })

    it('starts loading before it is actually on screen', async () => {
      await mount({ meta: meta() })

      expect(io()!.options).toEqual({ rootMargin: '160px' })
    })

    // Once mounted it stays mounted — remounting on every scroll would restart
    // the widget's own state — but its data pauses.
    it('pauses when it scrolls away without tearing down', async () => {
      const wrapper = await mount({ meta: meta() })
      io()!.fire(true)
      await wrapper.vm.$nextTick()

      io()!.fire(false)
      await wrapper.vm.$nextTick()

      expect(runtime(wrapper).exists()).toBe(true)
      expect(runtime(wrapper).props('paused')).toBe(true)
    })

    // The sandbox is shared with the rest of the app; unnamespaced ids would let
    // two shared dashboards collide.
    it('namespaces its sandbox id by share and widget', async () => {
      const wrapper = await mount({ meta: meta() })
      io()!.fire(true)
      await wrapper.vm.$nextTick()

      expect(runtime(wrapper).props('widgetId')).toBe('shared:share-1:w1')
    })

    it('passes the published code and zoom through', async () => {
      const wrapper = await mount({
        widget: widget({ code: 'CODE', contentZoom: 1.5 }),
        meta: meta()
      })
      io()!.fire(true)
      await wrapper.vm.$nextTick()

      expect(runtime(wrapper).props('code')).toBe('CODE')
      expect(runtime(wrapper).props('zoom')).toBe(1.5)
    })

    // Without the API there is no way to know when it scrolls in; rendering
    // nothing would be worse than rendering everything.
    it('mounts immediately where IntersectionObserver does not exist', async () => {
      globals.IntersectionObserver = undefined
      const wrapper = await mount({ meta: meta() })

      expect(runtime(wrapper).exists()).toBe(true)
      expect(runtime(wrapper).props('paused')).toBe(false)
    })

    it('stops observing when the tile goes away', async () => {
      const wrapper = await mount({ meta: meta() })
      const observer = io()!
      wrapper.unmount()

      expect(observer.disconnected).toBe(true)
    })

    // A widget with no code has nothing to run.
    it('keeps the loader up rather than mounting an empty runtime', async () => {
      const wrapper = await mount({ widget: widget({ code: '' }), meta: meta() })
      io()!.fire(true)
      await wrapper.vm.$nextTick()

      expect(runtime(wrapper).exists()).toBe(false)
      expect(loader(wrapper).exists()).toBe(true)
    })
  })

  describe('the mode', () => {
    it('trusts the stored meta', async () => {
      const wrapper = await mount({ meta: meta({ mode: 'snapshot' }) })

      expect(badge(wrapper).props('mode')).toBe('snapshot')
    })

    // Rows published before the meta column existed fall back to the same static
    // scan the owner ran at publish time, so old shares still label themselves.
    it('re-derives the mode for a row that predates the stored meta', async () => {
      const wrapper = await mount({ widget: widget({ code: 'const x = 1' }) })

      expect(badge(wrapper).props('mode')).toBeTruthy()
      expect(['live', 'snapshot', 'static']).toContain(badge(wrapper).props('mode'))
    })
  })

  describe('the badge placement', () => {
    it('sits in the header row when there is one', async () => {
      const wrapper = await mount({ meta: meta() })

      expect(wrapper.text()).toContain('BTC price')
      expect(badge(wrapper).props('overlay')).toBe(false)
    })

    // A headerless tile still has to say whether its data is fixed — floated over
    // the content, with a solid backing so it stays readable.
    it('floats over a headerless tile', async () => {
      const wrapper = await mount({ widget: widget({ headerHidden: true }), meta: meta() })

      expect(wrapper.text()).not.toContain('BTC price')
      expect(badge(wrapper).props('overlay')).toBe(true)
    })
  })
})

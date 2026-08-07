// "Test it" — the bar that makes a Link observable instead of write-only.
//
// A Link used to be something you paid an AI to write and then had to verify by leaving
// the editor and poking the real widgets. When nothing happened there was no way to tell
// which of three things was wrong, so the verdicts below are the point of the component:
//
//   * NOT RUNNING     — no iframe for this link (disabled, no code, canvas unmounted).
//                       Nothing was tried, so it must not claim the link misbehaved.
//   * FORWARDED NOTHING — the link's connect() ran and mapped nothing for that topic.
//   * DELIVERED         — it forwarded, and the far widget was mounted to receive it.
//   * DELIVERED OFFSCREEN — it forwarded, but the far widget isn't on screen. That is a
//                       working link, and calling it a failure would send the user off
//                       re-prompting code that is already correct.
//
// The event is fed to the link's OWN runtime (simulateForLink), never through publish():
// publish runs the echo guard first, which would swallow a test event identical to the
// last delivered value — precisely when the user needs to see something happen.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { ref } from 'vue'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import { flushPromises } from '@vue/test-utils'
import LinksTestBar from '~/components/links/LinksTestBar.vue'
import type { LinkDelivery } from '~/composables/links/useWidgetBus'
import type { Link } from '~/widgets/db/linkDb'

const lastDelivery = ref<LinkDelivery | null>(null)
const simulateForLink = vi.fn(() => true)
// Mirrors the real one: arming the recorder is also what clears it, which is how a
// verdict avoids being read off the previous run's delivery.
const watchLinkDeliveries = vi.fn(() => { lastDelivery.value = null })
vi.mock('~/composables/links/useWidgetBus', () => ({
  useWidgetBus: () => ({ simulateForLink, watchLinkDeliveries, lastDelivery })
}))

function link(over: Partial<Link> = {}): Link {
  return {
    id: 'L1',
    title: 'Sync symbol',
    sourceWidgetId: 'w1',
    targetWidgetId: 'w2',
    bidirectional: false,
    enabled: true,
    versions: [{ id: 'v1', prompt: 'p', code: 'export function connect(){}', createdAt: 1 }],
    activeVersionId: 'v1',
    ...over
  } as Link
}

function mount(over: Partial<Link> = {}) {
  return mountSuspended(LinksTestBar, {
    props: { link: link(over), widgetId: 'w1', otherTitle: 'Chart' }
  })
}

const sendButton = (w: Awaited<ReturnType<typeof mount>>) =>
  w.findAllComponents({ name: 'UButton' }).find((b) => b.props('label') === 'Send')!

/** Click Send and run out the settle window the iframe round trip needs. */
async function send(w: Awaited<ReturnType<typeof mount>>) {
  await sendButton(w).trigger('click')
  await vi.advanceTimersByTimeAsync(900)
  await flushPromises()
}

beforeEach(() => {
  vi.useFakeTimers()
  lastDelivery.value = null
  simulateForLink.mockReturnValue(true)
  vi.clearAllMocks()
})
afterEach(() => vi.useRealTimers())

describe('LinksTestBar', () => {
  it('feeds the event to this link, from this widget\'s side', async () => {
    const wrapper = await mount()
    await send(wrapper)

    expect(simulateForLink).toHaveBeenCalledWith('L1', 'A', 'symbol', 'AAPL')
  })

  // w1 is the TARGET here, so "from this widget" is side B — a glyph derived from the
  // row rather than from `widgetId` would test the wrong direction.
  it('sends from side B when this widget is the target end', async () => {
    const wrapper = await mount({ sourceWidgetId: 'w2', targetWidgetId: 'w1' })
    await send(wrapper)

    expect(simulateForLink).toHaveBeenCalledWith('L1', 'B', 'symbol', 'AAPL')
  })

  it('sends a JSON literal as a value, not as its text', async () => {
    const wrapper = await mount()
    await wrapper.findAll('input')[1]!.setValue('42')
    await send(wrapper)

    expect(simulateForLink).toHaveBeenCalledWith('L1', 'A', 'symbol', 42)
  })

  it('sends an ordinary word as a plain string', async () => {
    const wrapper = await mount()
    await wrapper.findAll('input')[1]!.setValue('BTC-USD')
    await send(wrapper)

    expect(simulateForLink).toHaveBeenCalledWith('L1', 'A', 'symbol', 'BTC-USD')
  })

  describe('verdicts', () => {
    it('says the link is not running, without blaming its code', async () => {
      simulateForLink.mockReturnValue(false)
      const wrapper = await mount()
      await send(wrapper)

      expect(wrapper.text()).toContain("isn't running")
      expect(wrapper.text()).not.toContain('forwarded nothing')
    })

    it('says the link forwarded nothing when no delivery lands', async () => {
      const wrapper = await mount()
      await send(wrapper)

      expect(wrapper.text()).toContain('forwarded nothing')
    })

    it('names what arrived and where', async () => {
      const wrapper = await mount()
      simulateForLink.mockImplementation(() => {
        lastDelivery.value = { topic: 'symbol', payload: 'AAPL', widgetId: 'w2', received: true, at: 1 }
        return true
      })
      await send(wrapper)

      expect(wrapper.text()).toContain('Sent “symbol” on to Chart')
    })

    // A forwarded event with nowhere to land is a WORKING link — saying "failed" here
    // would send the user re-prompting code that is already right.
    it('distinguishes a widget that is off screen from a link that did nothing', async () => {
      const wrapper = await mount()
      simulateForLink.mockImplementation(() => {
        lastDelivery.value = { topic: 'symbol', payload: 'AAPL', widgetId: 'w2', received: false, at: 1 }
        return true
      })
      await send(wrapper)

      expect(wrapper.text()).toContain("isn't on screen")
      expect(wrapper.text()).not.toContain('forwarded nothing')
    })

    it('does not carry a previous run\'s delivery into the next verdict', async () => {
      const wrapper = await mount()
      simulateForLink.mockImplementation(() => {
        lastDelivery.value = { topic: 'symbol', payload: 'AAPL', widgetId: 'w2', received: true, at: 1 }
        return true
      })
      await send(wrapper)
      expect(wrapper.text()).toContain('Sent “symbol” on to Chart')

      simulateForLink.mockImplementation(() => true) // this time the link maps nothing
      await send(wrapper)

      expect(wrapper.text()).toContain('forwarded nothing')
    })
  })

  describe('direction', () => {
    it('offers no side switch on a one-way link', async () => {
      const wrapper = await mount()

      expect(wrapper.findAll('button.side-chip')).toHaveLength(0)
    })

    it('drives a two-way link from the far end when asked', async () => {
      const wrapper = await mount({ bidirectional: true })
      await wrapper.findAll('button.side-chip')[1]!.trigger('click')
      await send(wrapper)

      expect(simulateForLink).toHaveBeenCalledWith('L1', 'B', 'symbol', 'AAPL')
    })
  })

  // Recording every delivery is a reactive write, so a link forwarding a tick stream
  // must not pay for it once nobody is looking.
  describe('the delivery recorder', () => {
    it('watches this link while the bar is mounted', async () => {
      await mount()

      expect(watchLinkDeliveries).toHaveBeenCalledWith('L1')
    })

    it('stops watching when the bar goes away', async () => {
      const wrapper = await mount()
      watchLinkDeliveries.mockClear()
      wrapper.unmount()

      expect(watchLinkDeliveries).toHaveBeenCalledWith(null)
    })
  })
})

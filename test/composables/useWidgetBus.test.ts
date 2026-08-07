import { describe, it, expect, vi, beforeEach } from 'vitest'
import { ref } from 'vue'
import type { Link } from '~/widgets/db/linkDb'

// The hub reads the reactive Links list from useLinks; control it directly so the
// tests focus on routing + the echo-suppression loop guard.
const links = ref<Link[]>([])
vi.mock('~/composables/links/useLinks', () => ({ useLinks: () => ({ links }) }))

import { useWidgetBus } from '~/composables/links/useWidgetBus'

function mkLink(p: Partial<Link>): Link {
  return {
    id: 'L',
    sourceWidgetId: 'A',
    targetWidgetId: 'B',
    title: 't',
    enabled: true,
    bidirectional: false,
    versions: [],
    activeVersionId: null,
    createdAt: 0,
    updatedAt: 0,
    ...p
  }
}

describe('useWidgetBus', () => {
  beforeEach(() => {
    links.value = []
  })

  it('routes a source emit through its link, then delivers the link output to the target', () => {
    const bus = useWidgetBus()
    const feed = vi.fn()
    const deliverB = vi.fn()
    bus.registerLink('L1', feed)
    bus.registerBridge('B1', deliverB)
    links.value = [mkLink({ id: 'L1', sourceWidgetId: 'A1', targetWidgetId: 'B1' })]

    bus.publish('A1', 'symbol', 'BTC')
    expect(feed).toHaveBeenCalledWith('A', 'symbol', 'BTC')

    bus.emitFromLink('L1', 'B', 'symbol', 'BTC')
    expect(deliverB).toHaveBeenCalledWith('symbol', 'BTC')
  })

  it('suppresses the echo bounce-back, but lets a genuinely new value through', () => {
    const bus = useWidgetBus()
    const feed = vi.fn()
    const deliverB = vi.fn()
    bus.registerLink('L2', feed)
    bus.registerBridge('B2', deliverB)
    links.value = [mkLink({ id: 'L2', sourceWidgetId: 'A2', targetWidgetId: 'B2', bidirectional: true })]

    // Forward A -> B, then the link delivers into B (records the echo).
    bus.publish('A2', 'symbol', 'BTC')
    bus.emitFromLink('L2', 'B', 'symbol', 'BTC')
    feed.mockClear()

    // B re-emits the value it was just given — must be dropped (no loop).
    bus.publish('B2', 'symbol', 'BTC')
    expect(feed).not.toHaveBeenCalled()

    // B emits a real change — routed back through the (bidirectional) link.
    bus.publish('B2', 'symbol', 'ETH')
    expect(feed).toHaveBeenCalledWith('B', 'symbol', 'ETH')
  })

  it('consumes the echo record once, so a later identical re-emit is not dropped forever', () => {
    const bus = useWidgetBus()
    const feed = vi.fn()
    const deliverB = vi.fn()
    bus.registerLink('L2b', feed)
    bus.registerBridge('B2b', deliverB)
    links.value = [mkLink({ id: 'L2b', sourceWidgetId: 'A2b', targetWidgetId: 'B2b', bidirectional: true })]

    // Deliver BTC into B (records the echo). No time window any more: the record is
    // consumed on match rather than expiring, so a slow round-trip is still caught.
    bus.emitFromLink('L2b', 'B', 'symbol', 'BTC')
    feed.mockClear()

    bus.publish('B2b', 'symbol', 'BTC') // the echo — dropped, and the record is consumed
    expect(feed).not.toHaveBeenCalled()

    bus.publish('B2b', 'symbol', 'BTC') // same value again, but the slot is now empty → routes
    expect(feed).toHaveBeenCalledWith('B', 'symbol', 'BTC')
  })

  it('does not route a one-way link from its target side', () => {
    const bus = useWidgetBus()
    const feed = vi.fn()
    bus.registerLink('L3', feed)
    links.value = [mkLink({ id: 'L3', sourceWidgetId: 'A3', targetWidgetId: 'B3', bidirectional: false })]

    bus.publish('B3', 'symbol', 'BTC') // B is the target of a one-way link
    expect(feed).not.toHaveBeenCalled()
  })

  it('does not route through a disabled link', () => {
    const bus = useWidgetBus()
    const feed = vi.fn()
    bus.registerLink('L4', feed)
    links.value = [mkLink({ id: 'L4', sourceWidgetId: 'A4', targetWidgetId: 'B4', enabled: false })]

    bus.publish('A4', 'symbol', 'BTC')
    expect(feed).not.toHaveBeenCalled()
  })

  // What the Links editor's "Test it" bar drives (see LinksTestBar).
  describe('simulateForLink', () => {
    it('feeds one link directly and reports that it is running', () => {
      const bus = useWidgetBus()
      const feed = vi.fn()
      bus.registerLink('L5', feed)
      links.value = [mkLink({ id: 'L5', sourceWidgetId: 'A5', targetWidgetId: 'B5' })]

      expect(bus.simulateForLink('L5', 'A', 'symbol', 'BTC')).toBe(true)
      expect(feed).toHaveBeenCalledWith('A', 'symbol', 'BTC')
    })

    it('reports false for a link with no running iframe', () => {
      const bus = useWidgetBus()
      links.value = [mkLink({ id: 'L6', sourceWidgetId: 'A6', targetWidgetId: 'B6' })]

      expect(bus.simulateForLink('L6', 'A', 'symbol', 'BTC')).toBe(false)
    })

    // publish() would consume the echo record first, so a test event repeating the last
    // delivered value would vanish — exactly when the user needs to see something move.
    it('is not swallowed by the echo guard', () => {
      const bus = useWidgetBus()
      const feed = vi.fn()
      const deliverA = vi.fn()
      bus.registerLink('L7', feed)
      bus.registerBridge('A7', deliverA)
      links.value = [mkLink({ id: 'L7', sourceWidgetId: 'A7', targetWidgetId: 'B7', bidirectional: true })]

      bus.emitFromLink('L7', 'A', 'symbol', 'BTC') // arms the echo record for A7
      bus.publish('A7', 'symbol', 'BTC')
      expect(feed).not.toHaveBeenCalled() // …which publish() consumes

      expect(bus.simulateForLink('L7', 'A', 'symbol', 'BTC')).toBe(true)
      expect(feed).toHaveBeenCalledWith('A', 'symbol', 'BTC')
    })
  })

  // Recording is a reactive write, so it stays off until an editor asks for one link by
  // id — a link forwarding a tick stream must not pay for a feature nobody is watching.
  describe('delivery recording', () => {
    it('records nothing until a link is watched', () => {
      const bus = useWidgetBus()
      bus.watchLinkDeliveries(null)
      bus.registerBridge('B8', vi.fn())
      links.value = [mkLink({ id: 'L8', sourceWidgetId: 'A8', targetWidgetId: 'B8' })]

      bus.emitFromLink('L8', 'B', 'symbol', 'BTC')
      expect(bus.lastDelivery.value).toBeNull()
    })

    it('records what the watched link forwarded, and that it landed', () => {
      const bus = useWidgetBus()
      bus.registerBridge('B9', vi.fn())
      links.value = [mkLink({ id: 'L9', sourceWidgetId: 'A9', targetWidgetId: 'B9' })]
      bus.watchLinkDeliveries('L9')

      bus.emitFromLink('L9', 'B', 'symbol', 'BTC')
      expect(bus.lastDelivery.value).toMatchObject({ topic: 'symbol', payload: 'BTC', widgetId: 'B9', received: true })
    })

    // A forwarded event with no mounted iframe to take it is a working link, not a
    // broken one — the editor needs to tell those apart.
    it('records a forward whose target is not mounted as unreceived', () => {
      const bus = useWidgetBus()
      links.value = [mkLink({ id: 'L10', sourceWidgetId: 'A10', targetWidgetId: 'B10' })]
      bus.watchLinkDeliveries('L10')

      bus.emitFromLink('L10', 'B', 'symbol', 'BTC')
      expect(bus.lastDelivery.value).toMatchObject({ widgetId: 'B10', received: false })
    })

    it('ignores deliveries from links other than the watched one', () => {
      const bus = useWidgetBus()
      bus.registerBridge('B11', vi.fn())
      links.value = [
        mkLink({ id: 'L11', sourceWidgetId: 'A11', targetWidgetId: 'B11' }),
        mkLink({ id: 'L12', sourceWidgetId: 'A12', targetWidgetId: 'B11' })
      ]
      bus.watchLinkDeliveries('L11')

      bus.emitFromLink('L12', 'B', 'symbol', 'BTC')
      expect(bus.lastDelivery.value).toBeNull()
    })
  })
})

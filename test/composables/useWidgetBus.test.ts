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
})

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { ref } from 'vue'
import type { Link } from '~/widgets/db/linkDb'

// The hub reads the reactive Wire list from useLinks; control it directly so the
// tests focus on routing + the causal loop guard.
const links = ref<Link[]>([])
vi.mock('~/composables/links/useLinks', () => ({ useLinks: () => ({ links }) }))

import { useWidgetBus, useWireActivity, __resetWidgetBus } from '~/composables/links/useWidgetBus'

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

/**
 * A wire runtime that behaves like the real sandboxed one: it forwards a topic
 * straight across and — this is the part that matters — echoes back the TRACE it was
 * fed with, exactly as the iframe does for an emit made inside a delivery handler.
 */
function forwarder(bus: ReturnType<typeof useWidgetBus>, linkId: string) {
  const feed = vi.fn((from: 'A' | 'B', topic: string, payload: unknown, trace?: string) => {
    bus.emitFromLink(linkId, from === 'A' ? 'B' : 'A', topic, payload, trace)
  })
  bus.registerLink(linkId, feed)
  return feed
}

describe('useWidgetBus', () => {
  beforeEach(() => {
    links.value = []
    __resetWidgetBus()
  })

  it('routes a source emit through its wire, then delivers the wire output to the target', () => {
    const bus = useWidgetBus()
    const feed = vi.fn()
    const deliverB = vi.fn()
    bus.registerLink('L1', feed)
    bus.registerBridge('B1', deliverB)
    links.value = [mkLink({ id: 'L1', sourceWidgetId: 'A1', targetWidgetId: 'B1' })]

    bus.publish('A1', 'symbol', 'BTC')
    expect(feed).toHaveBeenCalledWith('A', 'symbol', 'BTC', expect.any(String))

    bus.emitFromLink('L1', 'B', 'symbol', 'BTC')
    expect(deliverB).toHaveBeenCalledWith('symbol', 'BTC', expect.any(String))
  })

  it('does not route a one-way wire from its target side', () => {
    const bus = useWidgetBus()
    const feed = vi.fn()
    bus.registerLink('L3', feed)
    links.value = [mkLink({ id: 'L3', sourceWidgetId: 'A3', targetWidgetId: 'B3', bidirectional: false })]

    bus.publish('B3', 'symbol', 'BTC') // B is the target of a one-way wire
    expect(feed).not.toHaveBeenCalled()
  })

  it('does not route through a disabled wire', () => {
    const bus = useWidgetBus()
    const feed = vi.fn()
    bus.registerLink('L4', feed)
    links.value = [mkLink({ id: 'L4', sourceWidgetId: 'A4', targetWidgetId: 'B4', enabled: false })]

    bus.publish('A4', 'symbol', 'BTC')
    expect(feed).not.toHaveBeenCalled()
  })

  // The whole point of the graph: an edge is not the unit a user thinks in.
  describe('propagation across a wire graph', () => {
    it('carries a change along a chain A -> B -> C without B re-emitting', () => {
      const bus = useWidgetBus()
      const deliverB = vi.fn()
      const deliverC = vi.fn()
      links.value = [
        mkLink({ id: 'La', sourceWidgetId: 'A', targetWidgetId: 'B' }),
        mkLink({ id: 'Lb', sourceWidgetId: 'B', targetWidgetId: 'C' })
      ]
      forwarder(bus, 'La')
      forwarder(bus, 'Lb')
      bus.registerBridge('B', deliverB)
      bus.registerBridge('C', deliverC)

      bus.publish('A', 'symbol', 'ETH')

      expect(deliverB).toHaveBeenCalledWith('symbol', 'ETH', expect.any(String))
      expect(deliverC).toHaveBeenCalledWith('symbol', 'ETH', expect.any(String))
    })

    it('carries a pick in one spoke across the hub to the other (B -> A -> C)', () => {
      const bus = useWidgetBus()
      const deliverA = vi.fn()
      const deliverC = vi.fn()
      links.value = [
        mkLink({ id: 'Lh1', sourceWidgetId: 'A', targetWidgetId: 'B', bidirectional: true }),
        mkLink({ id: 'Lh2', sourceWidgetId: 'A', targetWidgetId: 'C', bidirectional: true })
      ]
      forwarder(bus, 'Lh1')
      forwarder(bus, 'Lh2')
      bus.registerBridge('A', deliverA)
      bus.registerBridge('C', deliverC)

      bus.publish('B', 'symbol', 'DOGE')

      expect(deliverA).toHaveBeenCalledWith('symbol', 'DOGE', expect.any(String))
      expect(deliverC).toHaveBeenCalledWith('symbol', 'DOGE', expect.any(String))
    })

    it('never hands a value back to the widget it came from', () => {
      const bus = useWidgetBus()
      const deliverA = vi.fn()
      links.value = [mkLink({ id: 'Lm', sourceWidgetId: 'A', targetWidgetId: 'B', bidirectional: true })]
      forwarder(bus, 'Lm')
      bus.registerBridge('A', deliverA)
      bus.registerBridge('B', vi.fn())

      bus.publish('A', 'symbol', 'BTC')
      expect(deliverA).not.toHaveBeenCalled()
    })

    it('terminates on a cycle instead of looping (A -> B -> C -> A)', () => {
      const bus = useWidgetBus()
      const deliverA = vi.fn()
      links.value = [
        mkLink({ id: 'Lc1', sourceWidgetId: 'A', targetWidgetId: 'B' }),
        mkLink({ id: 'Lc2', sourceWidgetId: 'B', targetWidgetId: 'C' }),
        mkLink({ id: 'Lc3', sourceWidgetId: 'C', targetWidgetId: 'A' })
      ]
      forwarder(bus, 'Lc1')
      forwarder(bus, 'Lc2')
      forwarder(bus, 'Lc3')
      bus.registerBridge('A', deliverA)
      bus.registerBridge('B', vi.fn())
      bus.registerBridge('C', vi.fn())

      bus.publish('A', 'symbol', 'BTC')
      // A opened the propagation, so the loop closing on it is where it stops.
      expect(deliverA).not.toHaveBeenCalled()
    })

    // A wire may translate one inbound event into several outbound ones; keying the
    // visited set on the widget alone would deliver the first and eat the rest.
    it('lets one wire deliver several topics into the same widget', () => {
      const bus = useWidgetBus()
      const deliverB = vi.fn()
      links.value = [mkLink({ id: 'Lf', sourceWidgetId: 'A', targetWidgetId: 'B' })]
      bus.registerLink('Lf', (_from, _topic, payload, trace) => {
        bus.emitFromLink('Lf', 'B', 'symbol', payload, trace)
        bus.emitFromLink('Lf', 'B', 'timeframe', '1h', trace)
      })
      bus.registerBridge('B', deliverB)

      bus.publish('A', 'symbol', 'ADA')
      expect(deliverB).toHaveBeenCalledWith('symbol', 'ADA', expect.any(String))
      expect(deliverB).toHaveBeenCalledWith('timeframe', '1h', expect.any(String))
    })
  })

  describe('the loop guard', () => {
    // The sandbox tags an emit made inside a delivery handler, so the host knows it is
    // the same propagation and must not send it back the way it came.
    it('drops a tagged re-emit back through the wire it arrived on', () => {
      const bus = useWidgetBus()
      let seen: string | undefined
      const deliverB = vi.fn((_t: string, _p: unknown, trace?: string) => { seen = trace })
      links.value = [mkLink({ id: 'Le', sourceWidgetId: 'A', targetWidgetId: 'B', bidirectional: true })]
      const feed = forwarder(bus, 'Le')
      bus.registerBridge('B', deliverB)

      bus.publish('A', 'symbol', 'BTC')
      feed.mockClear()

      // B mirrors what it was handed, carrying the trace as the sandbox does.
      bus.publish('B', 'symbol', 'BTC', seen)
      expect(feed).not.toHaveBeenCalled()
    })

    // An emit made after an await carries no tag, so the host matches it against what
    // it last delivered — and ADOPTS that propagation rather than dropping the event,
    // which is what used to kill every onward hop.
    it('adopts an untagged echo of the value it just delivered', () => {
      const bus = useWidgetBus()
      links.value = [mkLink({ id: 'Lu', sourceWidgetId: 'A', targetWidgetId: 'B', bidirectional: true })]
      const feed = forwarder(bus, 'Lu')
      bus.registerBridge('B', vi.fn())

      bus.publish('A', 'symbol', 'BTC')
      feed.mockClear()

      bus.publish('B', 'symbol', 'BTC') // untagged, same value: the late echo
      expect(feed).not.toHaveBeenCalled()
    })

    it('lets the value through the second time, so a re-pick is never stuck', () => {
      const bus = useWidgetBus()
      links.value = [mkLink({ id: 'Lu2', sourceWidgetId: 'A', targetWidgetId: 'B', bidirectional: true })]
      const feed = forwarder(bus, 'Lu2')
      bus.registerBridge('A', vi.fn())
      bus.registerBridge('B', vi.fn())

      bus.publish('A', 'symbol', 'BTC')
      bus.publish('B', 'symbol', 'BTC') // absorbed as the echo (the memo is consumed)
      feed.mockClear()

      bus.publish('B', 'symbol', 'BTC') // the person picking it again
      expect(feed).toHaveBeenCalledWith('B', 'symbol', 'BTC', expect.any(String))
    })

    it('routes a genuinely new value from the far side of a two-way wire', () => {
      const bus = useWidgetBus()
      links.value = [mkLink({ id: 'Ln', sourceWidgetId: 'A', targetWidgetId: 'B', bidirectional: true })]
      const feed = forwarder(bus, 'Ln')
      bus.registerBridge('A', vi.fn())
      bus.registerBridge('B', vi.fn())

      bus.publish('A', 'symbol', 'BTC')
      feed.mockClear()

      bus.publish('B', 'symbol', 'ETH')
      expect(feed).toHaveBeenCalledWith('B', 'symbol', 'ETH', expect.any(String))
    })

    // Last-resort ceiling for two widgets that each re-emit slowly and asynchronously:
    // every hop is a fresh, legitimately loop-free propagation, so only a rate cap sees it.
    it('caps a runaway topic instead of delivering it forever', () => {
      const bus = useWidgetBus()
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
      const deliverB = vi.fn()
      links.value = [mkLink({ id: 'Lr', sourceWidgetId: 'A', targetWidgetId: 'B' })]
      bus.registerBridge('B', deliverB)

      for (let i = 0; i < 400; i++) bus.emitFromLink('Lr', 'B', 'symbol', 'BTC')

      expect(deliverB.mock.calls.length).toBeLessThan(400)
      expect(deliverB.mock.calls.length).toBeGreaterThan(100)
      expect(warn).toHaveBeenCalled()
      warn.mockRestore()
    })
  })

  // The same widget legitimately runs in more than one place at once (its canvas box
  // and the Stats tab's live preview). A single slot meant the second mount stole the
  // wire and the first unmount killed it for both.
  describe('a widget mounted more than once', () => {
    it('delivers into every mounted frame', () => {
      const bus = useWidgetBus()
      const one = vi.fn()
      const two = vi.fn()
      links.value = [mkLink({ id: 'Lp', sourceWidgetId: 'A', targetWidgetId: 'B' })]
      bus.registerBridge('B', one)
      bus.registerBridge('B', two)

      bus.emitFromLink('Lp', 'B', 'symbol', 'BTC')
      expect(one).toHaveBeenCalled()
      expect(two).toHaveBeenCalled()
    })

    it('keeps the widget routable when one of its frames goes away', () => {
      const bus = useWidgetBus()
      const one = vi.fn()
      const two = vi.fn()
      links.value = [mkLink({ id: 'Lq', sourceWidgetId: 'A', targetWidgetId: 'B' })]
      const dropOne = bus.registerBridge('B', one)
      bus.registerBridge('B', two)

      dropOne()
      bus.emitFromLink('Lq', 'B', 'symbol', 'BTC')
      expect(one).not.toHaveBeenCalled()
      expect(two).toHaveBeenCalledWith('symbol', 'BTC', expect.any(String))
    })
  })

  // LinksHost elects one owner, but an ownership hand-over mounts the replacement
  // before the outgoing runtime tears down.
  it('ignores a stale wire teardown that no longer owns the registration', () => {
    const bus = useWidgetBus()
    const oldFeed = vi.fn()
    const newFeed = vi.fn()
    links.value = [mkLink({ id: 'Lo', sourceWidgetId: 'A', targetWidgetId: 'B' })]
    bus.registerLink('Lo', oldFeed)
    bus.registerLink('Lo', newFeed)

    bus.unregisterLink('Lo', oldFeed) // the outgoing host unmounting, late
    bus.publish('A', 'symbol', 'BTC')
    expect(newFeed).toHaveBeenCalled()
  })

  // What the Wires editor's "Test it" bar drives (see LinksTestBar).
  describe('simulateForLink', () => {
    it('feeds one wire directly and reports that it is running', () => {
      const bus = useWidgetBus()
      const feed = vi.fn()
      bus.registerLink('L5', feed)
      links.value = [mkLink({ id: 'L5', sourceWidgetId: 'A5', targetWidgetId: 'B5' })]

      expect(bus.simulateForLink('L5', 'A', 'symbol', 'BTC')).toBe(true)
      expect(feed).toHaveBeenCalledWith('A', 'symbol', 'BTC', expect.any(String))
    })

    it('reports false for a wire with no running iframe', () => {
      const bus = useWidgetBus()
      links.value = [mkLink({ id: 'L6', sourceWidgetId: 'A6', targetWidgetId: 'B6' })]

      expect(bus.simulateForLink('L6', 'A', 'symbol', 'BTC')).toBe(false)
    })

    // The test event is the one case where the user is entitled to see something
    // happen, whatever was delivered a moment ago.
    it('is not absorbed by a propagation already in flight', () => {
      const bus = useWidgetBus()
      const deliverA = vi.fn()
      links.value = [mkLink({ id: 'L7', sourceWidgetId: 'A7', targetWidgetId: 'B7', bidirectional: true })]
      const feed = forwarder(bus, 'L7')
      bus.registerBridge('A7', deliverA)

      bus.emitFromLink('L7', 'A', 'symbol', 'BTC') // arms the memo for A7
      feed.mockClear()

      expect(bus.simulateForLink('L7', 'A', 'symbol', 'BTC')).toBe(true)
      expect(feed).toHaveBeenCalledWith('A', 'symbol', 'BTC', expect.any(String))
    })
  })

  // Recording is a reactive write, so it stays off until an editor asks for one wire by
  // id — a wire forwarding a tick stream must not pay for a feature nobody is watching.
  describe('delivery recording', () => {
    it('records nothing until a wire is watched', () => {
      const bus = useWidgetBus()
      bus.watchLinkDeliveries(null)
      bus.registerBridge('B8', vi.fn())
      links.value = [mkLink({ id: 'L8', sourceWidgetId: 'A8', targetWidgetId: 'B8' })]

      bus.emitFromLink('L8', 'B', 'symbol', 'BTC')
      expect(bus.lastDelivery.value).toBeNull()
    })

    it('records what the watched wire forwarded, and that it landed', () => {
      const bus = useWidgetBus()
      bus.registerBridge('B9', vi.fn())
      links.value = [mkLink({ id: 'L9', sourceWidgetId: 'A9', targetWidgetId: 'B9' })]
      bus.watchLinkDeliveries('L9')

      bus.emitFromLink('L9', 'B', 'symbol', 'BTC')
      expect(bus.lastDelivery.value).toMatchObject({ topic: 'symbol', payload: 'BTC', widgetId: 'B9', received: true })
    })

    // A forwarded event with no mounted iframe to take it is a working wire, not a
    // broken one — the editor needs to tell those apart.
    it('records a forward whose target is not mounted as unreceived', () => {
      const bus = useWidgetBus()
      links.value = [mkLink({ id: 'L10', sourceWidgetId: 'A10', targetWidgetId: 'B10' })]
      bus.watchLinkDeliveries('L10')

      bus.emitFromLink('L10', 'B', 'symbol', 'BTC')
      expect(bus.lastDelivery.value).toMatchObject({ widgetId: 'B10', received: false })
    })

    it('ignores deliveries from wires other than the watched one', () => {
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

  // Bot/agent signals are not wire-routed: they fan out to every mounted widget, which
  // filter by their own ctx.on.
  describe('broadcast', () => {
    it('reaches every mounted widget', () => {
      const bus = useWidgetBus()
      const one = vi.fn()
      const two = vi.fn()
      bus.registerBridge('W1', one)
      bus.registerBridge('W2', two)

      bus.broadcast('bot:42', { topic: 'signal' })
      expect(one).toHaveBeenCalledWith('bot:42', { topic: 'signal' })
      expect(two).toHaveBeenCalledWith('bot:42', { topic: 'signal' })
    })

    // A signal is an inbound fact, not a hop in somebody's wire graph — so a widget
    // reacting to one by emitting still gets to drive its wires.
    it('does not absorb the emit a widget makes in response', () => {
      const bus = useWidgetBus()
      links.value = [mkLink({ id: 'Lb2', sourceWidgetId: 'W3', targetWidgetId: 'W4' })]
      const feed = vi.fn()
      bus.registerLink('Lb2', feed)
      bus.registerBridge('W3', vi.fn())

      bus.broadcast('symbol', 'BTC')
      bus.publish('W3', 'symbol', 'BTC')
      expect(feed).toHaveBeenCalledWith('A', 'symbol', 'BTC', expect.any(String))
    })
  })

  // The canvas port and the Wires tab show a wire at work. It sits on the delivery path
  // of what may be a tick stream, so it is throttled — but the first event after a quiet
  // spell must show at once, since that is the one a person clicked to see.
  describe('visible activity', () => {
    afterEach(() => vi.useRealTimers())

    it('shows the first delivery immediately, by wire and by receiving widget', () => {
      const bus = useWidgetBus()
      const { wireActivity, widgetActivity } = useWireActivity()
      links.value = [mkLink({ id: 'Ac1', sourceWidgetId: 'A', targetWidgetId: 'B' })]
      bus.emitFromLink('Ac1', 'B', 'symbol', 'BTC')

      expect(wireActivity.value.get('Ac1')).toMatchObject({ topic: 'symbol', widgetId: 'B' })
      expect(widgetActivity.value.get('B')).toBeGreaterThan(0)
    })

    it('coalesces a burst and keeps its LAST value', () => {
      vi.useFakeTimers()
      const bus = useWidgetBus()
      const { wireActivity } = useWireActivity()
      links.value = [mkLink({ id: 'Ac2', sourceWidgetId: 'A', targetWidgetId: 'B' })]
      bus.emitFromLink('Ac2', 'B', 'symbol', 'BTC')
      const first = wireActivity.value
      bus.emitFromLink('Ac2', 'B', 'tf', '1h')
      bus.emitFromLink('Ac2', 'B', 'selection', { row: 2 })
      // Inside the window: no new reactive write yet.
      expect(wireActivity.value).toBe(first)

      vi.advanceTimersByTime(300)
      expect(wireActivity.value.get('Ac2')?.topic).toBe('selection')
    })

    it('does not count a replay into a remounting frame as activity', () => {
      const bus = useWidgetBus()
      const { widgetActivity } = useWireActivity()
      links.value = [mkLink({ id: 'Ac3', sourceWidgetId: 'A', targetWidgetId: 'B' })]
      bus.emitFromLink('Ac3', 'B', 'symbol', 'BTC')
      const before = widgetActivity.value

      bus.registerBridge('B', vi.fn())
      expect(widgetActivity.value).toBe(before)
    })
  })

  // A wire carries state; a frame that was not there when it changed (parked screen,
  // other workspace, regenerated code) must come back in step. The browser half of this
  // (the sandbox parking a delivery until ctx.on) lives in scripts/wire-harness.mjs.
  describe('replaying held values into a new frame', () => {
    it('replays what a wire delivered while the widget had no frame', () => {
      const bus = useWidgetBus()
      links.value = [mkLink({ id: 'H1', sourceWidgetId: 'A', targetWidgetId: 'B' })]
      bus.emitFromLink('H1', 'B', 'symbol', 'ETH')

      const deliver = vi.fn()
      bus.registerBridge('B', deliver)
      expect(deliver).toHaveBeenCalledWith('symbol', 'ETH', expect.any(String))
    })

    it('replays into the new frame only, not the ones already up', () => {
      const bus = useWidgetBus()
      links.value = [mkLink({ id: 'H2', sourceWidgetId: 'A', targetWidgetId: 'B' })]
      const first = vi.fn()
      bus.registerBridge('B', first)
      bus.emitFromLink('H2', 'B', 'symbol', 'ETH')
      expect(first).toHaveBeenCalledTimes(1)

      const second = vi.fn()
      bus.registerBridge('B', second)
      expect(second).toHaveBeenCalledWith('symbol', 'ETH', expect.any(String))
      expect(first).toHaveBeenCalledTimes(1)
    })

    it('does not propagate a replay onward, even when the widget mirrors it', () => {
      const bus = useWidgetBus()
      links.value = [
        mkLink({ id: 'H3a', sourceWidgetId: 'A', targetWidgetId: 'B' }),
        mkLink({ id: 'H3b', sourceWidgetId: 'B', targetWidgetId: 'C' })
      ]
      bus.emitFromLink('H3a', 'B', 'symbol', 'ETH')
      const onward = vi.fn()
      bus.registerLink('H3b', onward)

      // A mirroring widget re-emits synchronously inside the handler, tagged.
      bus.registerBridge('B', (topic, payload, trace) => bus.publish('B', topic, payload, trace))
      expect(onward).not.toHaveBeenCalled()
    })

    it("lets the widget's own later emit win over what the wire last set", () => {
      const bus = useWidgetBus()
      links.value = [mkLink({ id: 'H4', sourceWidgetId: 'A', targetWidgetId: 'B', bidirectional: true })]
      bus.emitFromLink('H4', 'B', 'symbol', 'ETH')
      bus.publish('B', 'symbol', 'SOL')

      const deliver = vi.fn()
      bus.registerBridge('B', deliver)
      expect(deliver).toHaveBeenCalledWith('symbol', 'SOL', expect.any(String))
      expect(deliver).not.toHaveBeenCalledWith('symbol', 'ETH', expect.anything())
    })

    it('forgets a value once its wire is disabled or deleted', () => {
      const bus = useWidgetBus()
      links.value = [mkLink({ id: 'H5', sourceWidgetId: 'A', targetWidgetId: 'B' })]
      bus.emitFromLink('H5', 'B', 'symbol', 'ETH')
      links.value = [mkLink({ id: 'H5', sourceWidgetId: 'A', targetWidgetId: 'B', enabled: false })]

      const deliver = vi.fn()
      bus.registerBridge('B', deliver)
      expect(deliver).not.toHaveBeenCalled()

      // Re-enabling does not resurrect it: the entry was dropped, not merely skipped.
      links.value = [mkLink({ id: 'H5', sourceWidgetId: 'A', targetWidgetId: 'B' })]
      const again = vi.fn()
      bus.registerBridge('B', again)
      expect(again).not.toHaveBeenCalled()
    })

    it('never replays a click — that would perform the action again', () => {
      const bus = useWidgetBus()
      links.value = [mkLink({ id: 'H6', sourceWidgetId: 'A', targetWidgetId: 'B' })]
      bus.emitFromLink('H6', 'B', 'click:buy', { qty: 1 })
      bus.emitFromLink('H6', 'B', 'timeframe', '1h')

      const deliver = vi.fn()
      bus.registerBridge('B', deliver)
      expect(deliver).toHaveBeenCalledTimes(1)
      expect(deliver).toHaveBeenCalledWith('timeframe', '1h', expect.any(String))
    })

    it('does not hold anything for a widget its own emits merely pass through', () => {
      const bus = useWidgetBus()
      links.value = [mkLink({ id: 'H7', sourceWidgetId: 'A', targetWidgetId: 'B' })]
      bus.publish('A', 'symbol', 'BTC')

      const deliver = vi.fn()
      bus.registerBridge('A', deliver)
      expect(deliver).not.toHaveBeenCalled()
    })
  })
})

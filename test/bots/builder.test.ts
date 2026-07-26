// @vitest-environment node
//
// The visual builder model: hub layout / edge activation, per-processor param
// schemas, and the BotBuilder <-> BotSpec mapping. The critical guarantee is that a
// builder-made spec always passes the executor's validateSpec — the param schemas
// here must stay in lockstep with each processor's validate() in contract.ts.

import { describe, it, expect } from 'vitest'
import { validateSpec, defaultDeliveriesFor, normalizeDeliveries, type ProcessorKind } from '~/bots/contract'
import {
  emptyBuilder,
  withProcessor,
  builderToSpec,
  rowToBuilder,
  hubEdges,
  deliveryForNode,
  toggleDelivery,
  isAccountProcessor,
  sourceSummary,
  defaultParams,
  PROCESSOR_PARAMS,
  HUB_LAYOUT
} from '~/bots/builder'

const CANDLE_KINDS: ProcessorKind[] = ['threshold', 'change', 'crossover', 'digest']

describe('emptyBuilder', () => {
  it('is a valid candle threshold bot out of the box', () => {
    const b = emptyBuilder()
    expect(b.processor).toBe('threshold')
    expect(b.source).toEqual({ provider: 'binance', symbol: 'BTCUSDT', interval: '1h' })
    expect(b.delivery).toEqual(['notify'])
    const v = validateSpec(builderToSpec(b))
    expect(v.ok).toBe(true)
  })
})

describe('builderToSpec + validateSpec round-trip', () => {
  it('every candle processor validates with its default params', () => {
    for (const kind of CANDLE_KINDS) {
      const b = withProcessor(emptyBuilder(), kind)
      const v = validateSpec(builderToSpec(b))
      expect(v.ok, `${kind} should validate`).toBe(true)
    }
  })

  it('clones params to a plain object (no reactive proxy leaks)', () => {
    const b = emptyBuilder()
    const spec = builderToSpec(b)
    expect(spec.params).not.toBe(b.params)
    expect(spec.params).toEqual(b.params)
  })

  it('crossover default fast < slow', () => {
    const p = defaultParams('crossover')
    expect(Number(p.fast)).toBeLessThan(Number(p.slow))
  })
})

describe('withProcessor', () => {
  it('switches to an account source when the processor needs an account', () => {
    const b = withProcessor(emptyBuilder(), 'new-trade')
    expect(isAccountProcessor('new-trade')).toBe(true)
    expect(b.source.provider).toBe('oanda')
    expect(b.source).toHaveProperty('connectionId')
    expect(b.source.symbol).toBeUndefined()
  })

  it('switches back to a candle source for candle processors', () => {
    const acct = withProcessor(emptyBuilder(), 'new-trade')
    const back = withProcessor(acct, 'change')
    expect(back.source.provider).toBe('binance')
    expect(back.source.symbol).toBeTruthy()
    expect(back.source.connectionId).toBeUndefined()
    expect(back.params).toEqual(defaultParams('change'))
  })
})

describe('hubEdges', () => {
  it('always feeds the bot from source + trigger and lights each wired output', () => {
    const notify = hubEdges(['notify'])
    expect(notify.find((e) => e.id === 'e-source')?.active).toBe(true)
    expect(notify.find((e) => e.id === 'e-trigger')?.active).toBe(true)
    expect(notify.find((e) => e.id === 'e-notify')?.active).toBe(true)
    expect(notify.find((e) => e.id === 'e-bus')?.active).toBe(false)
    expect(notify.find((e) => e.id === 'e-db')?.active).toBe(false)

    const bus = hubEdges(['bus'])
    expect(bus.find((e) => e.id === 'e-bus')?.active).toBe(true)
    expect(bus.find((e) => e.id === 'e-notify')?.active).toBe(false)
  })

  it('lights BOTH outputs when a bot fans to a set', () => {
    const both = hubEdges(['notify', 'bus'])
    expect(both.find((e) => e.id === 'e-notify')?.active).toBe(true)
    expect(both.find((e) => e.id === 'e-bus')?.active).toBe(true)
  })
})

describe('deliveryForNode', () => {
  it('maps output nodes to delivery targets', () => {
    expect(deliveryForNode('out-notify')).toBe('notify')
    expect(deliveryForNode('out-bus')).toBe('bus')
    expect(deliveryForNode('out-db')).toBe('db')
    expect(deliveryForNode('source')).toBeNull()
  })
})

describe('toggleDelivery', () => {
  it('adds a target, keeping DELIVERIES order (notify before bus)', () => {
    expect(toggleDelivery(['notify'], 'bus')).toEqual(['notify', 'bus'])
    expect(toggleDelivery(['bus'], 'notify')).toEqual(['notify', 'bus'])
  })

  it('removes a target when it is already wired', () => {
    expect(toggleDelivery(['notify', 'bus'], 'notify')).toEqual(['bus'])
  })

  it('never empties the set — un-wiring the last output is a no-op', () => {
    expect(toggleDelivery(['notify'], 'notify')).toEqual(['notify'])
  })
})

describe('delivery defaults + normalization', () => {
  it('defaults conditions to notify and digests to bus, as single-target sets', () => {
    expect(defaultDeliveriesFor('threshold')).toEqual(['notify'])
    expect(defaultDeliveriesFor('digest')).toEqual(['bus'])
  })

  it('coerces legacy single strings, arrays, and junk into a valid non-empty set', () => {
    expect(normalizeDeliveries('bus')).toEqual(['bus'])
    expect(normalizeDeliveries(['bus', 'notify'])).toEqual(['notify', 'bus']) // reordered to canonical
    expect(normalizeDeliveries(['bus', 'bus'])).toEqual(['bus']) // de-duped
    expect(normalizeDeliveries([])).toEqual(['notify']) // fallback
    expect(normalizeDeliveries(null)).toEqual(['notify'])
    expect(normalizeDeliveries(['garbage'])).toEqual(['notify'])
  })
})

describe('rowToBuilder', () => {
  it('loads a saved bot row back into an editable draft', () => {
    const b = rowToBuilder({
      id: 'bot-1',
      title: 'BTC dip',
      schedule: '1h',
      delivery: 'bus',
      spec: { processor: 'change', source: { provider: 'binance', symbol: 'ETHUSDT', interval: '5m' }, params: { lookback: 6, pct: 3 }, signal: { topic: 'dip' } }
    })
    expect(b).toMatchObject({ id: 'bot-1', title: 'BTC dip', processor: 'change', schedule: '1h', delivery: ['bus'], topic: 'dip' })
    expect(b.source.symbol).toBe('ETHUSDT')
    expect(validateSpec(builderToSpec(b)).ok).toBe(true)
  })
})

describe('layout + schemas', () => {
  it('has 6 unique hub nodes, all of them selectable', () => {
    expect(HUB_LAYOUT).toHaveLength(6)
    expect(new Set(HUB_LAYOUT.map((n) => n.id)).size).toBe(6)
    // `comingSoon` is still the mechanism for future outputs (Telegram, webhooks),
    // but nothing on the hub is gated by it now that the database output ships.
    expect(HUB_LAYOUT.filter((n) => n.comingSoon)).toHaveLength(0)
  })

  it('defines param editors only for the parameterized processors', () => {
    expect(PROCESSOR_PARAMS.digest).toHaveLength(0)
    expect(PROCESSOR_PARAMS['new-trade']).toHaveLength(0)
    expect(PROCESSOR_PARAMS.threshold.length).toBeGreaterThan(0)
  })
})

describe('sourceSummary', () => {
  it('summarizes candle vs account sources', () => {
    expect(sourceSummary({ provider: 'binance', symbol: 'BTCUSDT', interval: '1h' })).toContain('BTCUSDT')
    expect(sourceSummary({ provider: 'oanda', connectionId: 'c1' })).toContain('account')
  })
})

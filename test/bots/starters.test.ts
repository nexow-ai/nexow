// @vitest-environment node
import { describe, it, expect } from 'vitest'
import { validateSpec } from '~/bots/contract'
import { builderToSpec } from '~/bots/builder'
import {
  BOT_STARTERS,
  availableStarters,
  connectionForStarter
} from '~/bots/starters'

describe('BOT_STARTERS', () => {
  it('every candle starter builds a validateSpec-clean BotBuilder', () => {
    for (const starter of BOT_STARTERS.filter((s) => !s.requiresAccount)) {
      const b = starter.build()
      const v = validateSpec(builderToSpec(b))
      expect(v.ok, starter.id).toBe(true)
      expect(b.title.length).toBeGreaterThan(0)
      expect(b.id).toBeNull()
    }
  })

  it('new-trade starter attaches the OANDA cloud connection', () => {
    const starter = BOT_STARTERS.find((s) => s.id === 'newTrade')!
    const conn = { id: 'conn-1', providerId: 'oanda', accountId: 'acc-9' }
    const b = starter.build({ connection: conn })
    expect(b.processor).toBe('new-trade')
    expect(b.source.connectionId).toBe('conn-1')
    expect(b.source.account).toBe('acc-9')
    const v = validateSpec(builderToSpec(b))
    expect(v.ok).toBe(true)
  })

  it('availableStarters hides account recipes until a cloud broker exists', () => {
    expect(availableStarters([]).every((s) => !s.requiresAccount)).toBe(true)
    expect(availableStarters([{ id: 'c1', providerId: 'oanda' }]).some((s) => s.id === 'newTrade')).toBe(true)
  })

  it('connectionForStarter picks the first OANDA connection', () => {
    const starter = BOT_STARTERS.find((s) => s.id === 'newTrade')!
    expect(connectionForStarter(starter, [])).toBeNull()
    expect(connectionForStarter(starter, [
      { id: 'a', providerId: 'binance' },
      { id: 'b', providerId: 'oanda' }
    ])?.id).toBe('b')
  })
})

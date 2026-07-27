// @vitest-environment node
import { describe, it, expect } from 'vitest'
import { validateSpec } from '~/bots/contract'
import { builderToSpec, deliveryConfigError } from '~/bots/builder'
import {
  BOT_STARTERS,
  starterConnectionFor,
  starterUnlocked,
  starterGroups
} from '~/bots/starters'

const broker = { id: 'conn-1', providerId: 'oanda', accountId: 'acc-9' }
const db = { id: 'conn-2', providerId: 'clickhouse' }

describe('BOT_STARTERS', () => {
  it('every instant template builds a validateSpec-clean BotBuilder', () => {
    for (const starter of BOT_STARTERS.filter((s) => s.requires === 'none')) {
      const b = starter.build()
      const v = validateSpec(builderToSpec(b))
      expect(v.ok, starter.id).toBe(true)
      expect(deliveryConfigError(b), starter.id).toBeNull()
      expect(b.title.length).toBeGreaterThan(0)
      expect(b.id).toBeNull()
    }
  })

  it('the new-trade template attaches the broker cloud connection', () => {
    const starter = BOT_STARTERS.find((s) => s.id === 'newTrade')!
    const b = starter.build({ connection: broker })
    expect(b.processor).toBe('new-trade')
    expect(b.source.connectionId).toBe('conn-1')
    expect(b.source.account).toBe('acc-9')
    const v = validateSpec(builderToSpec(b))
    expect(v.ok).toBe(true)
  })

  it('the database template pre-wires a complete db sink', () => {
    const starter = BOT_STARTERS.find((s) => s.id === 'dbLogger')!
    const b = starter.build({ connection: db })
    expect(b.delivery).toContain('db')
    expect(b.dbSink).toEqual({ connectionId: 'conn-2', table: 'bot_signals' })
    expect(deliveryConfigError(b)).toBeNull()
    const v = validateSpec(builderToSpec(b))
    expect(v.ok).toBe(true)
  })

  it('starterUnlocked keeps connection templates locked until a match exists', () => {
    const newTrade = BOT_STARTERS.find((s) => s.id === 'newTrade')!
    const dbLogger = BOT_STARTERS.find((s) => s.id === 'dbLogger')!
    expect(starterUnlocked(newTrade, [])).toBe(false)
    expect(starterUnlocked(dbLogger, [])).toBe(false)
    // A broker unlocks the account template but not the db one, and vice versa.
    expect(starterUnlocked(newTrade, [broker])).toBe(true)
    expect(starterUnlocked(dbLogger, [broker])).toBe(false)
    expect(starterUnlocked(newTrade, [db])).toBe(false)
    expect(starterUnlocked(dbLogger, [db])).toBe(true)
    // Instant templates are always unlocked.
    expect(BOT_STARTERS.filter((s) => s.requires === 'none').every((s) => starterUnlocked(s, []))).toBe(true)
  })

  it('starterConnectionFor picks the first matching connection by kind', () => {
    const newTrade = BOT_STARTERS.find((s) => s.id === 'newTrade')!
    const dbLogger = BOT_STARTERS.find((s) => s.id === 'dbLogger')!
    expect(starterConnectionFor(newTrade, [])).toBeNull()
    expect(starterConnectionFor(newTrade, [db, broker])?.id).toBe('conn-1')
    expect(starterConnectionFor(dbLogger, [broker, db])?.id).toBe('conn-2')
  })

  it('starterGroups splits the catalog without losing templates', () => {
    const { instant, connected } = starterGroups()
    expect(instant.length + connected.length).toBe(BOT_STARTERS.length)
    expect(instant.every((s) => s.requires === 'none')).toBe(true)
    expect(connected.every((s) => s.requires !== 'none')).toBe(true)
    expect(connected.length).toBeGreaterThanOrEqual(2)
  })
})

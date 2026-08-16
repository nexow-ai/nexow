// @vitest-environment node
import { describe, it, expect } from 'vitest'
import { validateSpec } from '~/bots/contract'
import { builderToSpec, deliveryConfigError } from '~/bots/builder'
import {
  BOT_STARTERS,
  STARTER_DOMAINS,
  starterConnectionFor,
  starterUnlocked,
  starterGroups,
  starterDomains
} from '~/bots/starters'
import { isKeylessProvider } from '~/bots/keylessProviders'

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

describe('the catalog is reachable and varied', () => {
  /**
   * THE ONE THAT MATTERS. A template names a venue in its source, and the bot runtime can
   * only fetch from KEYLESS_PROVIDERS — so a template pointing anywhere else is a
   * two-tap path to a bot that throws on every single tick, all the way to auto-pause.
   * Nothing else in the build catches it: the spec validates, the form renders, the
   * deploy succeeds, and only the run log ever says otherwise.
   */
  it('every instant template names a venue a bot can actually fetch', () => {
    for (const starter of BOT_STARTERS.filter((s) => s.requires === 'none')) {
      const provider = starter.build().source.provider
      expect(isKeylessProvider(provider), `${starter.id} sources from '${provider}', which the bot runtime cannot read`).toBe(true)
    }
  })

  it('is not all crypto — the catalog spans several kinds of data', () => {
    // The regression this guards is the one the catalog was rewritten to fix: every
    // template watching a coin, which taught people that is all a bot can do.
    const instant = BOT_STARTERS.filter((s) => s.requires === 'none')
    const venues = new Set(instant.map((s) => s.build().source.provider))
    const domains = new Set(instant.map((s) => s.domain))
    expect(instant.length).toBeGreaterThanOrEqual(12)
    expect(venues.size).toBeGreaterThanOrEqual(4)
    expect(domains.size).toBeGreaterThanOrEqual(4)
    // No single venue may dominate the gallery.
    for (const v of venues) {
      const share = instant.filter((s) => s.build().source.provider === v).length / instant.length
      expect(share, `${v} accounts for too much of the catalog`).toBeLessThanOrEqual(0.5)
    }
  })

  it('gives every template a domain the gallery knows how to render', () => {
    for (const starter of BOT_STARTERS) {
      expect(STARTER_DOMAINS, starter.id).toContain(starter.domain)
    }
  })

  it('starterDomains covers every template exactly once, in gallery order', () => {
    const grouped = starterDomains()
    const flat = grouped.flatMap((g) => g.starters.map((s) => s.id))
    expect(new Set(flat).size).toBe(flat.length)
    expect(flat.sort()).toEqual(BOT_STARTERS.map((s) => s.id).sort())
    // Order follows STARTER_DOMAINS, and empty domains are dropped rather than rendered
    // as a bare heading.
    const order = grouped.map((g) => g.domain)
    expect(order).toEqual(STARTER_DOMAINS.filter((d) => order.includes(d)))
    for (const g of grouped) expect(g.starters.length).toBeGreaterThan(0)
  })

  it('keeps ids unique — the gallery keys on them and i18n leaves are derived from them', () => {
    const ids = BOT_STARTERS.map((s) => s.id)
    expect(new Set(ids).size).toBe(ids.length)
    for (const s of BOT_STARTERS) {
      expect(s.titleKey).toBe(`bots.starters.${s.id}.title`)
      expect(s.bodyKey).toBe(`bots.starters.${s.id}.body`)
    }
  })
})

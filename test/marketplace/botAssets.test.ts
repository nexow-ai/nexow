// @vitest-environment node
import { describe, it, expect } from 'vitest'
import { botAssetPayload, botInstallPlan, botNeedsSetup } from '~/marketplace/botAssets'
import { validateSpec } from '~/bots/contract'
import type { BotAssetArtifact } from '~/marketplace/assetTypes'

// The privacy boundary for shared bots: what identifies the AUTHOR's
// infrastructure (connection ids, wallet addresses, webhook/db sinks) must never
// enter a payload, and an installed copy must come out runnable — or honestly
// incomplete — under the INSTALLER's account.

const candleRow = (over: Record<string, unknown> = {}) => ({
  title: 'BTC breakout',
  spec: {
    processor: 'threshold',
    source: { provider: 'binance', symbol: 'BTCUSDT', interval: '1h' },
    params: { op: 'gt', value: 100000 },
    signal: { topic: 'alert' }
  },
  schedule: '15m',
  delivery: ['notify', 'bus'],
  ...over
})

describe('botAssetPayload', () => {
  it('captures a candle bot completely (it installs runnable)', () => {
    const payload = botAssetPayload(candleRow())!
    expect(payload).toMatchObject({
      kind: 'bot',
      title: 'BTC breakout',
      processor: 'threshold',
      schedule: '15m',
      delivery: ['notify', 'bus']
    })
    expect(payload.source).toEqual({ provider: 'binance', symbol: 'BTCUSDT', interval: '1h' })
  })

  it('strips the private source of account and wallet bots', () => {
    const account = botAssetPayload(
      candleRow({
        spec: {
          processor: 'new-trade',
          source: { provider: 'oanda', connectionId: 'conn-1', account: 'acc-9' },
          params: {},
          signal: { topic: 'trade' }
        }
      })
    )!
    expect(account.source).toEqual({ provider: 'oanda' })

    const wallet = botAssetPayload(
      candleRow({
        spec: {
          processor: 'wallet-activity',
          source: { provider: 'metamask', address: '0xdeadbeefdeadbeefdeadbeefdeadbeefdeadbeef', chain: 'base' },
          params: {},
          signal: { topic: 'wallet' }
        }
      })
    )!
    // The chain is public config; the address is the private part.
    expect(wallet.source).toEqual({ provider: 'metamask', chain: 'base' })
  })

  it('keeps only the deliveries that work without the author’s sinks', () => {
    expect(botAssetPayload(candleRow({ delivery: ['webhook', 'db'] }))!.delivery).toEqual(['notify'])
    expect(botAssetPayload(candleRow({ delivery: ['bus', 'webhook'] }))!.delivery).toEqual(['bus'])
    expect(botAssetPayload(candleRow({ delivery: 'notify' }))!.delivery).toEqual(['notify'])
  })

  it('rejects a row with no runnable spec, and defaults a junk schedule', () => {
    expect(botAssetPayload(candleRow({ spec: null }))).toBeNull()
    expect(botAssetPayload(candleRow({ spec: { processor: '', source: {} } }))).toBeNull()
    expect(botAssetPayload(candleRow({ schedule: 'whenever' }))!.schedule).toBe('15m')
  })
})

describe('botInstallPlan', () => {
  const artifact = (over: Partial<BotAssetArtifact> = {}): BotAssetArtifact => ({
    kind: 'bot',
    title: 'BTC breakout',
    processor: 'threshold',
    source: { provider: 'binance', symbol: 'BTCUSDT', interval: '1h' },
    params: { op: 'gt', value: 100000 },
    signal: { topic: 'alert' },
    schedule: '15m',
    delivery: ['notify'],
    ...over
  })

  it('round-trips a candle bot into a spec validateSpec accepts', () => {
    const plan = botInstallPlan(botAssetPayload(candleRow()) as BotAssetArtifact)!
    expect(validateSpec(plan.spec).ok).toBe(true)
    expect(plan).toMatchObject({ title: 'BTC breakout', schedule: '15m', delivery: ['notify', 'bus'] })
  })

  it('rejects a processor this build cannot run', () => {
    expect(botInstallPlan(artifact({ processor: 'mystery' }))).toBeNull()
  })

  it('falls back to the marketplace title and a sane schedule/delivery', () => {
    const plan = botInstallPlan(
      artifact({ title: '', schedule: 'junk', delivery: ['db', 'webhook'] }),
      'Shared bot'
    )!
    expect(plan.title).toBe('Shared bot')
    expect(plan.schedule).toBe('15m')
    expect(plan.delivery).toEqual(['notify'])
  })

  it('drops private source fields even from a hand-crafted payload', () => {
    const plan = botInstallPlan(
      artifact({
        source: {
          provider: 'oanda',
          connectionId: 'conn-1',
          address: '0xdeadbeefdeadbeefdeadbeefdeadbeefdeadbeef'
        } as never,
        processor: 'new-trade'
      })
    )!
    expect(plan.spec.source).toEqual({ provider: 'oanda' })
  })
})

describe('botNeedsSetup', () => {
  it('is false for candle bots and true for account/wallet bots', () => {
    const base = {
      kind: 'bot' as const,
      title: '',
      source: { provider: 'x' },
      params: {},
      signal: { topic: 'alert' },
      schedule: '15m',
      delivery: []
    }
    expect(botNeedsSetup({ ...base, processor: 'threshold' })).toBe(false)
    expect(botNeedsSetup({ ...base, processor: 'new-trade' })).toBe(true)
    expect(botNeedsSetup({ ...base, processor: 'wallet-balance' })).toBe(true)
    expect(botNeedsSetup({ ...base, processor: 'mystery' })).toBe(false)
  })
})

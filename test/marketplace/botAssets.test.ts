// @vitest-environment node
import { describe, it, expect } from 'vitest'
import { botAssetPayload, botInstallPlan, botNeedsSetup, botPlanToDoc } from '~/marketplace/botAssets'
import { fromBot, README_PATH } from '~/widgets/apps/convert/fromBot'
import { MANIFEST_PATH, validateFiles } from '~/widgets/files'
import { parseManifest } from '~/widgets/apps/manifest'
import { validateSpec } from '~/bots/contract'
import type { BotAssetArtifact } from '~/marketplace/assetTypes'

/** The validated manifest a tree's app.json holds (throws on an invalid one). */
function manifestFrom(text: string) {
  const parsed = parseManifest(text)
  if (!parsed.ok) throw new Error(`invalid app.json: ${JSON.stringify(parsed.issues)}`)
  return parsed.manifest
}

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

// A legacy listing installs as an app WIDGET now (plan Part M5): the plan feeds the
// bot → widget converter, and what the privacy boundary stripped shows up as a
// manifest with nothing to grant plus a README that says so.
describe('install yields a converted widget', () => {
  const fileOf = (files: { path: string; code: string }[], path: string) => files.find((f) => f.path === path)?.code ?? ''

  it('a candle bot converts into a complete, runnable app tree, paused', () => {
    const plan = botInstallPlan(botAssetPayload(candleRow())!, 'fallback')!
    const doc = botPlanToDoc(plan)
    expect(doc).toEqual({ title: 'BTC breakout', schedule: '15m', spec: plan.spec, delivery: ['notify', 'bus'], dbSink: null, webhookSink: null })
    const out = fromBot({ botId: '6f1d2c3b-4a5e-4f60-9b71-82c93d4e5f60', doc, enabled: false })
    expect(validateFiles(out.files)).toBeNull()
    expect(out.title).toBe('BTC breakout')
    const m = manifestFrom(fileOf(out.files, MANIFEST_PATH))
    expect(m.jobs).toEqual({ tick: { schedule: '15m' } })
    expect(m.permissions?.connections).toEqual(['binance'])
    expect(m.legacy).toMatchObject({ kind: 'bot', processor: 'threshold', enabled: false })
    expect(out.legacyTopic).toBe('bot:6f1d2c3b-4a5e-4f60-9b71-82c93d4e5f60')
  })

  it('a stripped account bot converts with no connection grant and a README that names the gap', () => {
    const artifact = botAssetPayload(candleRow({
      title: 'New trades',
      spec: {
        processor: 'new-trade',
        source: { provider: 'oanda', connectionId: 'conn-private', account: '001-xyz' },
        params: {},
        signal: { topic: 'new-trade' }
      }
    }))!
    expect(botNeedsSetup(artifact)).toBe(true)
    const plan = botInstallPlan(artifact)!
    const out = fromBot({ botId: '7a2e3d4c-5b6f-4071-8c82-93da4e5f6071', doc: botPlanToDoc(plan), enabled: false })
    expect(validateFiles(out.files)).toBeNull()
    const m = manifestFrom(fileOf(out.files, MANIFEST_PATH))
    // The author's connection never travelled, so there is nothing to grant …
    expect(m.permissions?.connections ?? []).toEqual([])
    expect(fileOf(out.files, MANIFEST_PATH)).not.toContain('conn-private')
    // … and the README is where the new owner learns what to add.
    expect(fileOf(out.files, README_PATH)).toMatch(/connection/i)
    expect(fileOf(out.files, README_PATH)).toContain('paused')
  })
})

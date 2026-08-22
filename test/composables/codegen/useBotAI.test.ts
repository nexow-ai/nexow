// Bot codegen. Unlike widget/link codegen the output is DATA, not source, and the
// invariant the source states is that a bot can never be saved in a shape the cloud
// executor would reject — so generateBot runs the model's JSON through the SAME
// validateSpec the runtime uses and answers `{ spec: null, error }` instead of ever
// throwing. Everything below protects that funnel:
//
//   - extractJson survives fences and surrounding prose,
//   - a declined ("unsupported") request is reported as a refusal, not a parse bug,
//   - account (Tier-2) specs get the user's stored connection attached — and are
//     refused, with the venue named, when there is none,
//   - a spec that fails validation comes back as an error, never as a half-spec,
//   - spend is only recorded when the run actually reported tokens.
//
// The real transport is exercised over a stubbed fetch; only recordUsage (an IndexedDB
// write) is mocked, so the accounting call can be asserted.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { generateBot } from '~/composables/codegen/useBotAI'
import { useApiKey } from '~/composables/codegen/useApiKey'
import { encodeUsageTrailer } from '~/codegen/usage'

const recorded = vi.hoisted(() => ({ calls: [] as Record<string, unknown>[] }))
vi.mock('~/composables/account/useUsage', async (importOriginal) => ({
  ...(await importOriginal<typeof import('~/composables/account/useUsage')>()),
  recordUsage: async (input: Record<string, unknown>) => { recorded.calls.push(input) }
}))

beforeEach(() => {
  recorded.calls.length = 0
  // Platform mode: the private/BYOK branch needs a real key and never reaches fetch.
  useApiKey().setMode('platform')
})

afterEach(() => {
  vi.unstubAllGlobals()
})

function streamingResponse(chunks: string[]) {
  const enc = new TextEncoder()
  const queue = chunks.map((c) => enc.encode(c))
  let i = 0
  return {
    ok: true,
    status: 200,
    body: {
      getReader() {
        return {
          read: async () =>
            i < queue.length ? { value: queue[i++], done: false } : { value: undefined, done: true }
        }
      }
    },
    text: async () => '',
    json: async () => ({})
  }
}

/** Stub the proxy stream and hand back the fetch mock for argument assertions. */
function serve(...chunks: string[]) {
  const fetchMock = vi.fn(async (..._args: unknown[]) => streamingResponse(chunks))
  vi.stubGlobal('fetch', fetchMock)
  return fetchMock
}

const THRESHOLD_JSON = JSON.stringify({
  processor: 'threshold',
  source: { provider: 'binance', symbol: 'BTCUSDT', interval: '1h' },
  params: { field: 'close', op: 'gt', value: 70000 },
  signal: { topic: 'btc-high' }
})

describe('generateBot happy path', () => {
  it('parses, validates and normalizes the model JSON into a runnable spec', async () => {
    serve(THRESHOLD_JSON)

    const res = await generateBot('alert me when BTC goes above 70k')

    expect(res.error).toBeUndefined()
    expect(res.unsupported).toBeUndefined()
    expect(res.spec).toEqual({
      processor: 'threshold',
      source: { provider: 'binance', symbol: 'BTCUSDT', interval: '1h' },
      params: { field: 'close', op: 'gt', value: 70000 },
      signal: { topic: 'btc-high' }
    })
    expect(res.raw).toBe(THRESHOLD_JSON)
  })

  it('digs the object out of code fences and surrounding prose', async () => {
    serve('Sure! Here is the spec:\n\n```json\n', THRESHOLD_JSON, '\n```\n\nLet me know.')

    const res = await generateBot('alert me when BTC goes above 70k')

    expect(res.error).toBeUndefined()
    expect(res.spec?.processor).toBe('threshold')
    expect(res.spec?.signal.topic).toBe('btc-high')
  })

  it('posts the prompt to the bots route and reports the phases as text arrives', async () => {
    const fetchMock = serve('{"processor":"threshold",', '"source":{"provider":"binance","symbol":"BTCUSDT","interval":"1h"},"params":{"op":"gt","value":1},"signal":{"topic":"t"}}')
    const phases: string[] = []
    const texts: string[] = []

    const res = await generateBot('a btc alert', {
      onPhase: (p: 'thinking' | 'writing') => phases.push(p),
      onText: (full: string) => texts.push(full)
    })

    expect(res.spec).not.toBeNull()
    expect(fetchMock.mock.calls[0]![0]).toBe('/api/bots/generate')
    const body = JSON.parse((fetchMock.mock.calls[0]![1] as { body: string }).body) as Record<string, unknown>
    expect(body.prompt).toBe('a btc alert')
    expect(typeof body.model).toBe('string')

    // The first text delta flips the UI out of "thinking" exactly once.
    expect(phases[0]).toBe('writing')
    expect(phases.filter((p) => p === 'writing').length).toBe(1)
    expect(texts.at(-1)).toBe(res.raw)
  })
})

describe('generateBot failure funnel', () => {
  it('answers with an error instead of throwing when the model returns no JSON', async () => {
    serve('I am not able to do that, sorry.')

    const res = await generateBot('do something weird')

    expect(res.spec).toBeNull()
    expect(res.error).toBe('The model did not return a valid bot spec.')
    expect(res.unsupported).toBeUndefined()
    expect(res.raw).toBe('I am not able to do that, sorry.')
  })

  it('relays an out-of-scope refusal as `unsupported`, not as a parse failure', async () => {
    serve(JSON.stringify({ unsupported: 'placing orders is not supported' }))

    const res = await generateBot('buy 1 BTC every morning')

    expect(res.spec).toBeNull()
    expect(res.unsupported).toBe(true)
    expect(res.error).toBe('placing orders is not supported')
  })

  it('supplies a default sentence when the refusal carries no reason', async () => {
    serve(JSON.stringify({ unsupported: '   ' }))

    const res = await generateBot('do the impossible')

    expect(res.unsupported).toBe(true)
    expect(res.error).toBe('That isn’t supported yet.')
  })

  it('surfaces validateSpec\'s complaint rather than a half-built spec', async () => {
    // Valid JSON, invalid spec: a threshold with no comparison operator.
    serve(JSON.stringify({
      processor: 'threshold',
      source: { provider: 'binance', symbol: 'BTCUSDT', interval: '1h' },
      params: { value: 1 },
      signal: { topic: 'x' }
    }))

    const res = await generateBot('a broken threshold')

    expect(res.spec).toBeNull()
    expect(res.unsupported).toBeUndefined()
    expect(res.error).toContain('op must be one of')
  })

  it('rejects an unknown processor', async () => {
    serve(JSON.stringify({ processor: 'telepathy', source: { provider: 'binance' }, signal: { topic: 'x' } }))

    const res = await generateBot('read my mind')

    expect(res.spec).toBeNull()
    expect(res.error).toContain("unknown processor 'telepathy'")
  })
})

// Tier-2 (account) specs: the model cannot know the user's connection id, so the
// client attaches it. Without that step every account bot would fail validation.
describe('generateBot account (Tier-2) resolution', () => {
  const accountJson = JSON.stringify({
    processor: 'new-trade',
    source: { provider: 'oanda' },
    params: {},
    signal: { topic: 'new-trade' }
  })

  it('attaches the stored connection (and its account) for the chosen broker', async () => {
    serve(accountJson)

    const res = await generateBot('tell me when a trade opens', {
      connections: [
        { id: 'conn-ib', provider: 'ibkr' },
        { id: 'conn-oanda', provider: 'oanda', accountId: '101-004-1' }
      ]
    })

    expect(res.error).toBeUndefined()
    expect(res.spec?.source).toEqual({ provider: 'oanda', connectionId: 'conn-oanda', account: '101-004-1' })
  })

  it('leaves `account` off when the stored connection has none', async () => {
    serve(accountJson)

    const res = await generateBot('tell me when a trade opens', {
      connections: [{ id: 'conn-oanda', provider: 'oanda', accountId: null }]
    })

    expect(res.spec?.source).toEqual({ provider: 'oanda', connectionId: 'conn-oanda' })
  })

  it('refuses, naming the venue, when the user has no cloud connection for it', async () => {
    serve(accountJson)

    const res = await generateBot('tell me when a trade opens', { connections: [] })

    expect(res.spec).toBeNull()
    expect(res.unsupported).toBe(true)
    expect(res.error).toContain('Connect your oanda account')
  })

  it('does not touch the source of a keyless candle spec', async () => {
    serve(THRESHOLD_JSON)

    const res = await generateBot('alert me when BTC goes above 70k', {
      connections: [{ id: 'conn-oanda', provider: 'oanda', accountId: '101' }]
    })

    expect(res.spec?.source).toEqual({ provider: 'binance', symbol: 'BTCUSDT', interval: '1h' })
  })
})

describe('generateBot accounting', () => {
  it('records a bot-kind usage event when the run reported tokens', async () => {
    const usage = { inputTokens: 900, outputTokens: 120, cacheReadTokens: 0, cacheWriteTokens: 0 }
    serve(THRESHOLD_JSON, encodeUsageTrailer(usage))

    const res = await generateBot('alert me when BTC goes above 70k')

    expect(res.usage).toEqual(usage)
    expect(recorded.calls).toHaveLength(1)
    expect(recorded.calls[0]!.kind).toBe('bot')
    expect(recorded.calls[0]!.label).toBe('alert me when BTC goes above 70k')
    expect(recorded.calls[0]!.usage).toEqual(usage)
  })

  it('records nothing when the API reported no usage, and estimates output from the answer', async () => {
    serve(THRESHOLD_JSON)

    const res = await generateBot('alert me when BTC goes above 70k')

    expect(recorded.calls).toHaveLength(0)
    expect(res.usage?.inputTokens).toBe(0)
    expect(res.usage?.cacheReadTokens).toBe(0)
    expect(res.usage?.outputTokens).toBeGreaterThan(0)
    expect(res.usage!.outputTokens).toBeLessThan(200)
  })

  it('still reports the spend of a run whose spec did not validate', async () => {
    const usage = { inputTokens: 10, outputTokens: 5, cacheReadTokens: 0, cacheWriteTokens: 0 }
    serve('not json at all', encodeUsageTrailer(usage))

    const res = await generateBot('nonsense')

    expect(res.spec).toBeNull()
    expect(res.usage).toEqual(usage)
    expect(recorded.calls).toHaveLength(1)
  })
})

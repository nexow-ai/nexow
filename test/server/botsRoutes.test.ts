// @vitest-environment node
//
// The bot HTTP surface — `server/api/bots/{run,generate,connections}.post`.
//
// Three small routes, three different things that go wrong when nobody is looking:
//
//   * /run is the app's first authenticated route, and BOTH of its modes have to
//     stay owner-scoped. The saved-bot read filters on id AND user_id — a bot id is
//     a guessable handle to somebody else's automation, and an unscoped read would
//     let anyone who learns one execute it. The dry-run path has no row to scope, so
//     its account fetcher is bound to the CALLER's id instead: previewing a spec
//     that names another account's cloud connection still resolves under the caller,
//     and finds nothing.
//   * a dry-run is a PREVIEW: it validates the spec, starts from empty state, and
//     persists nothing. An invalid spec — or one pointing at a venue that isn't on
//     the keyless allow-list — comes back as HTTP 200 with an 'error' outcome, not a
//     thrown 500, because the editor renders it as a failed preview beside the form.
//   * /connections is the ONE route that accepts a live credential. It must store
//     only AES-GCM ciphertext (under a FRESH iv every time — a reused nonce breaks
//     GCM outright), take the owner and every identity column from the session
//     rather than the body, and its response projection must never carry the secret
//     (or the sealed blob) back to the client — the row it just wrote is the most
//     sensitive one in the schema, and `select('*')` on an insert is a one-word edit
//     away from echoing it.
//   * /generate spends the OPERATOR's Anthropic key, so it opens a credit gate
//     first — a refused gate (402) must reach the upstream never at all — never asks
//     the model for more output than the gate granted, and settles the hold on every
//     terminal path — success, upstream failure, and client disconnect. A model that
//     throws must settle at zero usage (a full refund); leaving the hold behind would
//     charge a user for a generation they never got. The gate is also where
//     /generate's authentication lives (openCreditGate 401s a signed-out caller,
//     covered in test/server/billingCredits.test.ts), which is why "no gate, no
//     upstream call" is an auth assertion here and not just a billing one.
//
// The runner is covered by test/server/botRunner.test.ts, so `runAndPersistBot` is
// mocked at that seam. `executeBot` deliberately is NOT: spec validation is part of
// what /run promises, so it runs for real — with an injected account fetcher and
// off-allow-list providers, so nothing here reaches the network.

import { describe, it, expect, vi, beforeAll, beforeEach, afterAll } from 'vitest'
import { createError, defineEventHandler } from 'h3'
import { BOT_SYSTEM_PROMPT, BOT_MAX_TOKENS } from '~/codegen/botPrompt'
import { DEFAULT_CODEGEN_MODEL, cachedSystem } from '~/codegen/config'
import { zeroUsage, type TokenUsage } from '~/codegen/usage'
import { drainActivity } from '~/codegen/activity'
import { CODEGEN_TIMEOUT_MS, FIELD_CAPS } from '~~/server/utils/requestGuards'
import type { OpenTrade } from '~/bots/contract'

type Row = Record<string, unknown>

interface GateOpts {
  model: string
  maxTokens: number
  inputCap: number
  rounds: number
  kind: string
  route: string
}
interface FinishArg {
  usage: TokenUsage
  outChars?: number
  label?: string
}

// ---- auth ---------------------------------------------------------------------

const authState = vi.hoisted(() => ({ user: { sub: 'user-1' } as Row | null }))
vi.mock('#supabase/server', () => ({
  serverSupabaseUser: vi.fn(async () => authState.user)
}))

// ---- in-memory PostgREST stand-in ---------------------------------------------
// Faithful on the two things these routes lean on: an .eq() chain actually filters,
// and .select(cols) after an insert returns ONLY the projected columns (so a route
// that widened its projection to '*' would hand the ciphertext back here too).

const db = vi.hoisted(() => ({
  bots: [] as Row[],
  connections: [] as Row[],
  /** Every (column, value) pair the bots read filtered on. */
  botFilters: [] as [string, unknown][],
  /** The column list /connections asked PostgREST to return. */
  insertProjection: '',
  botReadError: false,
  insertError: false
}))

vi.mock('~~/server/utils/supabaseService', () => ({
  serviceRoleClient: () => ({
    from(table: string) {
      if (table === 'bots') {
        return {
          select: (_columns: string) => {
            const eqs: [string, unknown][] = []
            const b = {
              eq(column: string, value: unknown) {
                eqs.push([column, value])
                db.botFilters.push([column, value])
                return b
              },
              async single() {
                if (db.botReadError) return { data: null, error: { message: 'read failed' } }
                const row = db.bots.find((r) => eqs.every(([c, v]) => r[c] === v))
                return row ? { data: row, error: null } : { data: null, error: { message: 'no rows returned' } }
              }
            }
            return b
          }
        }
      }
      if (table === 'bot_connections') {
        return {
          insert(row: Row) {
            const stored: Row = {
              id: `conn-${db.connections.length + 1}`,
              created_at: '2026-07-31T00:00:00.000Z',
              ...row
            }
            return {
              select(columns: string) {
                db.insertProjection = columns
                return {
                  async single() {
                    if (db.insertError) return { data: null, error: { message: 'insert failed' } }
                    db.connections.push(stored)
                    if (columns.trim() === '*') return { data: { ...stored }, error: null }
                    const projected: Row = {}
                    for (const c of columns.split(',').map((s) => s.trim())) {
                      projected[c] = c in stored ? stored[c] : null
                    }
                    return { data: projected, error: null }
                  }
                }
              }
            }
          }
        }
      }
      throw new Error(`unexpected table ${table}`)
    }
  })
}))

// ---- the runner seam ----------------------------------------------------------
// runAndPersistBot's own effects (state, run record, signal fan-out) live in
// test/server/botRunner.test.ts; here we only care that /run reaches it with the
// caller's row and surfaces the PERSISTED logs. makeAccountFetcher is stubbed too,
// so the real executeBot can preview an account spec with no vault and no venue.

const runner = vi.hoisted(() => ({
  /** userIds the dry-run bound its account fetcher to. */
  fetcherOwners: [] as string[],
  /** What claimBot returns: an attempt count, or null when the lease is taken. */
  claim: 1 as number | null,
  trades: [] as { id: string; instrument: string; units: number; price: number; openTime: string; unrealizedPL: number }[],
  result: {
    outcome: { status: 'ok', state: {}, signals: [] as unknown[], logs: [] as unknown[], nextRunMs: 900_000 } as {
      status: string
      state: Row
      signals: unknown[]
      logs: unknown[]
      error?: string
      nextRunMs: number | null
    },
    runId: 'run-1' as string | null,
    durationMs: 12,
    logs: [] as unknown[]
  }
}))

const runAndPersistBotMock = vi.hoisted(() =>
  vi.fn(async (_supabase: unknown, _row: Row, _now: number) => runner.result)
)
const makeAccountFetcherMock = vi.hoisted(() =>
  vi.fn((_supabase: unknown, userId: string) => {
    runner.fetcherOwners.push(userId)
    return async (): Promise<OpenTrade[]> => runner.trades
  })
)

// The claim the run route takes before executing a saved bot (the same one the
// sweep takes). `claim` is the attempt count a successful claim returns; null
// stands for "someone else holds the lease" and must surface as a 409.
const claimBotMock = vi.hoisted(() =>
  vi.fn(async (_supabase: unknown, _row: Row, _opts: { nowIso: string; requireDue?: boolean }) => runner.claim)
)
const releaseBotMock = vi.hoisted(() => vi.fn(async (_supabase: unknown, _id: string) => {}))

vi.mock('~~/server/utils/botRunner', () => ({
  runAndPersistBot: runAndPersistBotMock,
  makeAccountFetcher: makeAccountFetcherMock,
  claimBot: claimBotMock,
  releaseBot: releaseBotMock
}))

// ---- runtime config + billing gate --------------------------------------------

const cfgState = vi.hoisted(() => ({ runtimeConfig: {} as Row }))
vi.mock('#app/nuxt', () => ({
  useRuntimeConfig: () => cfgState.runtimeConfig
}))

const gateState = vi.hoisted(() => ({ capped: null as number | null, opts: [] as GateOpts[] }))
const finishMock = vi.hoisted(() => vi.fn(async (_result: FinishArg) => {}))
const gateMock = vi.hoisted(() =>
  vi.fn(async (_event: unknown, opts: GateOpts) => {
    gateState.opts.push(opts)
    return {
      userId: 'user-1',
      holdId: 'hold-1',
      granted: 999_999,
      cappedMaxTokens: gateState.capped ?? opts.maxTokens,
      finish: finishMock
    }
  })
)

vi.mock('~~/server/utils/billing/credits', () => ({
  estimateTokens: (chars: number) => Math.ceil(Math.max(0, chars) / 3.5),
  openCreditGate: gateMock
}))

// ---- Anthropic SDK ------------------------------------------------------------
// Deltas are replayed while `on('text')` registers: the handler awaits
// finalMessage() and closes immediately after, so anything pushed later would
// enqueue into a closed controller. Same shape as generate.post.test.ts.

const streamState: {
  ctorArgs: unknown
  streamArgs: unknown
  deltas: string[]
  finalMessage: () => Promise<unknown>
} = {
  ctorArgs: undefined,
  streamArgs: undefined,
  deltas: [],
  finalMessage: vi.fn(async () => ({ id: 'msg_1' }))
}

const streamFn = vi.fn((args: unknown, _opts?: unknown) => {
  streamState.streamArgs = args
  return {
    on(event: string, cb: (delta: string) => void) {
      if (event === 'text') for (const d of streamState.deltas) cb(d)
      return this
    },
    finalMessage: () => streamState.finalMessage()
  }
})

vi.mock('@anthropic-ai/sdk', () => {
  class FakeAnthropic {
    messages: { stream: typeof streamFn }
    constructor(args: unknown) {
      streamState.ctorArgs = args
      this.messages = { stream: streamFn }
    }
  }
  return { default: FakeAnthropic }
})

// ---- Nitro auto-import shims ---------------------------------------------------

let bodyToReturn: unknown
const setHeaderMock = vi.fn((_event: unknown, _name: string, _value: string) => {})

beforeAll(() => {
  const g = globalThis as Record<string, unknown>
  g.defineEventHandler = defineEventHandler
  g.createError = createError
  g.readBody = vi.fn(async () => bodyToReturn)
  g.setHeader = setHeaderMock
})

const SECRETS_KEY = 'test-bot-connection-key-material'
const PREV_SECRETS_KEY = process.env.NUXT_SECRETS_KEY

interface RunResult {
  mode: string
  status: string
  signals: unknown[]
  logs: unknown[]
  error: string | null
  runId?: string | null
  durationMs?: number
}
type RunHandler = (event: unknown) => Promise<RunResult>
type GenerateHandler = (event: unknown) => Promise<ReadableStream>
type ConnectionsHandler = (event: unknown) => Promise<Row>

let run: RunHandler
let generate: GenerateHandler
let connections: ConnectionsHandler
let decryptSecret: (ciphertext: string, iv: string) => Promise<string>

beforeAll(async () => {
  process.env.NUXT_SECRETS_KEY = SECRETS_KEY
  run = (await import('~~/server/api/bots/run.post')).default as unknown as RunHandler
  generate = (await import('~~/server/api/bots/generate.post')).default as unknown as GenerateHandler
  connections = (await import('~~/server/api/bots/connections.post')).default as unknown as ConnectionsHandler
  decryptSecret = (await import('~~/server/utils/secretBox')).decryptSecret
})

afterAll(() => {
  if (PREV_SECRETS_KEY === undefined) delete process.env.NUXT_SECRETS_KEY
  else process.env.NUXT_SECRETS_KEY = PREV_SECRETS_KEY
})

beforeEach(() => {
  authState.user = { sub: 'user-1' }
  db.bots = []
  db.connections = []
  db.botFilters = []
  db.insertProjection = ''
  db.botReadError = false
  db.insertError = false
  runner.fetcherOwners = []
  runner.trades = []
  runner.claim = 1
  runner.result = {
    outcome: { status: 'ok', state: {}, signals: [], logs: [], nextRunMs: 900_000 },
    runId: 'run-1',
    durationMs: 12,
    logs: []
  }
  runAndPersistBotMock.mockClear()
  makeAccountFetcherMock.mockClear()
  claimBotMock.mockClear()
  releaseBotMock.mockClear()
  cfgState.runtimeConfig = { anthropicApiKey: 'sk-test-key' }
  gateState.capped = null
  gateState.opts = []
  gateMock.mockClear()
  finishMock.mockClear()
  streamState.ctorArgs = undefined
  streamState.streamArgs = undefined
  streamState.deltas = []
  streamState.finalMessage = vi.fn(async () => ({ id: 'msg_1' }))
  streamFn.mockClear()
  setHeaderMock.mockClear()
  process.env.NUXT_SECRETS_KEY = SECRETS_KEY
  delete process.env.ANTHROPIC_API_KEY
  delete process.env.NUXT_ANTHROPIC_API_KEY
  bodyToReturn = {}
})

const event = () => ({}) as unknown

async function drainWire(stream: ReadableStream): Promise<string> {
  const reader = stream.getReader()
  const decoder = new TextDecoder()
  let out = ''
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    if (value) out += decoder.decode(value as Uint8Array)
  }
  return out
}

/** The SPEC channel: the wire minus its \x1e activity records, which is what the
 *  client transport parses. The terminal `done` / `error` records ride on the record
 *  channel (`recordsOf`) — they say how the stream ended, which is the only thing
 *  that separates a finished generation from a connection that died silently. The
 *  \x1f usage trailer is not a record and passes through untouched. */
const drain = async (stream: ReadableStream) => drainActivity(await drainWire(stream)).text
const recordsOf = (wire: string) => drainActivity(wire).events

// ═══════════════════════════════════════════════════════════════════════════════
describe('POST /api/bots/run', () => {
  const botRow = (over: Row = {}): Row => ({
    id: 'bot-1',
    user_id: 'user-1',
    title: 'BTC watch',
    spec: { processor: 'threshold' },
    state: {},
    schedule: '15m',
    delivery: ['bus'],
    ...over
  })

  it('refuses a signed-out caller before touching the database', async () => {
    authState.user = null
    bodyToReturn = { id: 'bot-1' }
    await expect(run(event())).rejects.toMatchObject({ statusCode: 401 })
    expect(db.botFilters).toHaveLength(0)
    expect(runAndPersistBotMock).not.toHaveBeenCalled()
  })

  it('refuses a session whose claims carry no user id', async () => {
    // authUserId() throws rather than letting a bot read run unscoped.
    authState.user = {}
    bodyToReturn = { id: 'bot-1' }
    await expect(run(event())).rejects.toMatchObject({ statusCode: 401 })
  })

  it('rejects a body with neither an id nor a spec', async () => {
    for (const body of [{ id: '   ' }, {}, undefined]) {
      bodyToReturn = body
      await expect(run(event()), JSON.stringify(body ?? null)).rejects.toMatchObject({
        statusCode: 400,
        statusMessage: 'Missing bot id or spec'
      })
    }
    expect(runAndPersistBotMock).not.toHaveBeenCalled()
  })

  it('scopes the saved-bot read to the owner, and runs it', async () => {
    db.bots = [botRow()]
    runner.result = {
      outcome: { status: 'ok', state: { seen: 1 }, signals: [{ topic: 'alert', payload: { close: 42 } }], logs: [{ level: 'log', message: 'fired', time: 1 }], nextRunMs: 900_000 },
      runId: 'run-9',
      durationMs: 37,
      // The runner's logs are a SUPERSET of the executor's: delivery happens after
      // the processor, so a failing db sink only appears here.
      logs: [{ level: 'log', message: 'fired', time: 1 }, { level: 'error', message: 'db sink (t): boom', time: 1 }]
    }
    bodyToReturn = { id: 'bot-1' }

    const res = await run(event())

    expect(db.botFilters).toEqual([['id', 'bot-1'], ['user_id', 'user-1']])
    expect(runAndPersistBotMock).toHaveBeenCalledTimes(1)
    // The WHOLE row, not a projection of it: the runner needs spec + state +
    // schedule + delivery, so a narrowed select('id') upstream would break it.
    // Compared against an independently built row, not against db.bots[0], so this
    // can't pass merely because the same object came back out.
    expect(runAndPersistBotMock.mock.calls[0]![1]).toEqual({
      id: 'bot-1',
      user_id: 'user-1',
      title: 'BTC watch',
      spec: { processor: 'threshold' },
      state: {},
      schedule: '15m',
      delivery: ['bus'],
      // Plus the claim this route just took — the runner settles it (attempts back
      // to 0, lease cleared), so it has to arrive with the row.
      attempts: 1
    })
    // …run at the wall clock, not at some fixed/zero `now` (which would make every
    // schedule and every edge-trigger comparison in the processor meaningless).
    const now = runAndPersistBotMock.mock.calls[0]![2] as number
    expect(typeof now).toBe('number')
    expect(Math.abs(now - Date.now())).toBeLessThan(10_000)
    expect(res).toMatchObject({ mode: 'run', runId: 'run-9', durationMs: 37, status: 'ok' })
    expect(res.signals).toEqual([{ topic: 'alert', payload: { close: 42 } }])
    // The persisted logs, not outcome.logs — otherwise "Run now" hides a failed sink.
    expect(res.logs).toEqual(runner.result.logs)
    expect(res.logs).toContainEqual({ level: 'error', message: 'db sink (t): boom', time: 1 })
    expect(res.error).toBeNull()
    // Exactly these keys. `outcome.state` is deliberately NOT among them: it holds
    // whatever the processor kept (fetched rows, thresholds, cursors) and belongs in
    // the bot row, not in a button's HTTP response. Returning `...outcome` would be
    // an easy "simplification" that quietly widens this.
    expect(Object.keys(res).sort()).toEqual(
      ['durationMs', 'error', 'logs', 'mode', 'runId', 'signals', 'status'].sort()
    )
  })

  it('cannot run a bot belonging to someone else, even with its exact id', async () => {
    db.bots = [botRow({ user_id: 'user-2' })]
    bodyToReturn = { id: 'bot-1' }
    await expect(run(event())).rejects.toMatchObject({ statusCode: 404, statusMessage: 'Bot not found' })
    expect(runAndPersistBotMock).not.toHaveBeenCalled()
  })

  it('404s on an unknown id and on a failed read', async () => {
    bodyToReturn = { id: 'nope' }
    await expect(run(event())).rejects.toMatchObject({ statusCode: 404 })

    db.bots = [botRow()]
    db.botReadError = true
    bodyToReturn = { id: 'bot-1' }
    await expect(run(event())).rejects.toMatchObject({ statusCode: 404 })
    expect(runAndPersistBotMock).not.toHaveBeenCalled()
  })

  it('reports a bot-level failure as a 200 with an error outcome', async () => {
    db.bots = [botRow()]
    runner.result = {
      outcome: { status: 'error', state: {}, signals: [], logs: [], error: 'data fetch failed', nextRunMs: 900_000 },
      runId: 'run-2',
      durationMs: 3,
      logs: [{ level: 'error', message: 'data fetch failed', time: 1 }]
    }
    bodyToReturn = { id: 'bot-1' }
    const res = await run(event())
    // A bot that failed still RAN: the timeline needs the record, so this is not
    // an HTTP error.
    expect(res).toMatchObject({ mode: 'run', status: 'error', error: 'data fetch failed' })
  })

  it('claims the bot before running it, and passes the claim through to the runner', async () => {
    // The manual path takes the SAME lease as the sweep. Without it, "Run now"
    // pressed while the scheduler is mid-run on that bot delivers everything twice
    // and settles two states from one input.
    db.bots = [botRow()]
    runner.claim = 2
    bodyToReturn = { id: 'bot-1' }
    await run(event())
    expect(claimBotMock).toHaveBeenCalledTimes(1)
    // requireDue is the sweep's constraint, not this one: "Run now" is how a user
    // tests a bot that is paused or not due for another hour.
    expect(claimBotMock.mock.calls[0]![2]).not.toHaveProperty('requireDue', true)
    expect(runAndPersistBotMock.mock.calls[0]![1]).toMatchObject({ id: 'bot-1', attempts: 2 })
  })

  it('answers 409 when the scheduler already holds the lease', async () => {
    db.bots = [botRow()]
    runner.claim = null
    bodyToReturn = { id: 'bot-1' }
    await expect(run(event())).rejects.toMatchObject({ statusCode: 409 })
    expect(runAndPersistBotMock).not.toHaveBeenCalled()
  })

  it('hands the lease back when the run throws, so the button works again', async () => {
    // runAndPersistBot releases the lease as its LAST step, so an escape means the
    // claim is still held by a run that will never finish. Without this the user
    // would wait out the whole lease before "Run now" worked again.
    db.bots = [botRow()]
    runAndPersistBotMock.mockRejectedValueOnce(new Error('state write failed'))
    bodyToReturn = { id: 'bot-1' }
    await expect(run(event())).rejects.toThrow('state write failed')
    expect(releaseBotMock).toHaveBeenCalledWith(expect.anything(), 'bot-1')
  })

  it('lets a runner failure surface as an HTTP error, not a fake "ok"', async () => {
    // A bot-level failure is a 200 with status 'error' (above). A RUNNER failure —
    // the state write or the run record itself blowing up — is different: nothing
    // was persisted, so reporting it as a successful run would leave the timeline
    // claiming something that never happened.
    db.bots = [botRow()]
    runAndPersistBotMock.mockRejectedValueOnce(new Error('state write failed'))
    bodyToReturn = { id: 'bot-1' }
    await expect(run(event())).rejects.toThrow('state write failed')
  })

  it('surfaces a run with no recorded id as runId: null', async () => {
    db.bots = [botRow()]
    runner.result = { ...runner.result, runId: null }
    bodyToReturn = { id: 'bot-1' }
    expect((await run(event())).runId).toBeNull()
  })

  describe('dry-run mode', () => {
    const ACCOUNT_SPEC = {
      processor: 'new-trade',
      source: { provider: 'oanda', connectionId: 'conn-1' },
      params: {},
      signal: { topic: 'trade' }
    }

    it('refuses a signed-out caller here too — a preview is not a public endpoint', async () => {
      // The dry-run branch sits BELOW the auth check for a reason: it runs a
      // caller-supplied spec and binds an account fetcher to a user id. Hoisting it
      // above `serverSupabaseUser` (it "doesn't touch the bots table", after all)
      // would hand anonymous callers an executor.
      authState.user = null
      bodyToReturn = { spec: ACCOUNT_SPEC }
      await expect(run(event())).rejects.toMatchObject({ statusCode: 401 })
      expect(makeAccountFetcherMock).not.toHaveBeenCalled()

      authState.user = {}
      await expect(run(event())).rejects.toMatchObject({ statusCode: 401 })
      expect(makeAccountFetcherMock).not.toHaveBeenCalled()
    })

    it('previews an unsaved account spec against empty state and persists nothing', async () => {
      db.bots = [botRow()]
      runner.trades = [{ id: 't1', instrument: 'EUR_USD', units: 100, price: 1.1, openTime: 'now', unrealizedPL: 0 }]
      bodyToReturn = { spec: ACCOUNT_SPEC }

      const res = await run(event())

      // No runId and no durationMs: a preview has no run record to point at, and
      // `state` stays out of the response for the same reason as the saved path.
      expect(Object.keys(res).sort()).toEqual(['error', 'logs', 'mode', 'signals', 'status'].sort())
      expect(res.mode).toBe('dry-run')
      expect(res.status).toBe('ok')
      // A dry-run always starts from {}, so an edge-triggered processor seeds
      // rather than firing — the preview must not depend on (or advance) the
      // saved bot's state.
      expect(res.signals).toEqual([])
      expect(res.logs).toEqual([{ level: 'log', message: 'seeded', time: expect.any(Number) }])
      expect(res.error).toBeNull()
      // Nothing persisted: no run record, no bot read.
      expect(runAndPersistBotMock).not.toHaveBeenCalled()
      expect(db.botFilters).toHaveLength(0)
    })

    it('binds the preview account fetcher to the caller, not to the spec', async () => {
      // The spec names a connection id; ownership comes from the session, so a
      // borrowed connectionId resolves under the caller and finds nothing.
      authState.user = { sub: 'user-7' }
      bodyToReturn = { spec: ACCOUNT_SPEC }
      await run(event())
      expect(runner.fetcherOwners).toEqual(['user-7'])
      expect(makeAccountFetcherMock).toHaveBeenCalledTimes(1)
    })

    it('validates the spec before executing anything', async () => {
      for (const [spec, message] of [
        [{ processor: 'nope' }, "unknown processor 'nope'"],
        [{ processor: 'threshold' }, 'spec.source is required'],
        [{ processor: 'threshold', source: { symbol: 'BTCUSDT', interval: '1m' } }, 'source.provider is required'],
        [{ processor: 'threshold', source: { provider: 'binance', interval: '1m' } }, 'source.symbol is required'],
        [{ processor: 'new-trade', source: { provider: 'binance', connectionId: 'c' } }, "source.provider 'binance' can't be watched in the cloud"],
        [null, 'spec must be an object']
      ] as [unknown, string][]) {
        bodyToReturn = { spec }
        const res = await run(event())
        // 200 + error outcome: the editor renders this beside the form, and a spec
        // the model got wrong is not a server fault.
        expect(res.mode).toBe('dry-run')
        expect(res.status).toBe('error')
        expect(res.error).toBe(message)
        expect(res.signals).toEqual([])
        // The reason also reaches the preview's log panel, not just the error field.
        expect(res.logs).toEqual([{ level: 'error', message, time: expect.any(Number) }])
      }
      expect(makeAccountFetcherMock).toHaveBeenCalledTimes(6)
      expect(runAndPersistBotMock).not.toHaveBeenCalled()
    })

    it('refuses a data source that is not on the keyless allow-list', async () => {
      // Tier-1 candles come from public endpoints only; anything else would need a
      // stored key, which a preview must never reach for.
      bodyToReturn = {
        spec: {
          processor: 'threshold',
          source: { provider: 'not-a-venue', symbol: 'BTCUSDT', interval: '1m' },
          params: { op: 'gt', value: 1 },
          signal: { topic: 'alert' }
        }
      }
      const res = await run(event())
      expect(res.status).toBe('error')
      expect(res.error).toContain("Provider 'not-a-venue' is not available for bots")
    })

    it('captures a failing account fetch as an error outcome instead of throwing', async () => {
      makeAccountFetcherMock.mockImplementationOnce(() => async () => {
        throw new Error('Cloud connection not found — reconnect it in the Bots panel')
      })
      bodyToReturn = { spec: ACCOUNT_SPEC }
      const res = await run(event())
      expect(res.status).toBe('error')
      expect(res.error).toBe('Cloud connection not found — reconnect it in the Bots panel')
    })

    it('takes the saved path when an id is sent alongside a spec', async () => {
      db.bots = [botRow()]
      bodyToReturn = { id: 'bot-1', spec: ACCOUNT_SPEC }
      const res = await run(event())
      expect(res.mode).toBe('run')
      expect(runAndPersistBotMock).toHaveBeenCalledTimes(1)
      // The SAVED spec runs, not the posted one — otherwise "Run now" would be a way
      // to execute arbitrary spec text against a bot's persisted state.
      expect(runAndPersistBotMock.mock.calls[0]![1]).toMatchObject({ spec: { processor: 'threshold' } })
      expect(makeAccountFetcherMock).not.toHaveBeenCalled()
    })

    it('does not preview a spec sent with a blank-but-present id', async () => {
      // `!body.id` is false for '   ', so this falls through to the saved path and
      // 400s on the empty id. Pinned because the alternative — silently previewing
      // — would make a client bug look like a working feature.
      bodyToReturn = { id: '   ', spec: ACCOUNT_SPEC }
      await expect(run(event())).rejects.toMatchObject({ statusCode: 400, statusMessage: 'Missing bot id or spec' })
      expect(makeAccountFetcherMock).not.toHaveBeenCalled()
      expect(runAndPersistBotMock).not.toHaveBeenCalled()
    })
  })
})

// ═══════════════════════════════════════════════════════════════════════════════
describe('POST /api/bots/connections', () => {
  const OANDA_BODY = {
    providerId: 'oanda',
    label: 'OANDA practice',
    environment: 'practice',
    accountId: '101-004-1',
    credentials: { apiKey: 'oanda-live-token-abc', accountId: '101-004-1' }
  }

  it('refuses a signed-out caller', async () => {
    authState.user = null
    bodyToReturn = OANDA_BODY
    await expect(connections(event())).rejects.toMatchObject({ statusCode: 401 })
    expect(db.connections).toHaveLength(0)
  })

  it('refuses a session whose claims carry no user id', async () => {
    // There is no fallback owner here: a row stored under `undefined` would be a
    // sealed credential nobody can reach and everybody's fetcher would miss.
    authState.user = {}
    bodyToReturn = OANDA_BODY
    await expect(connections(event())).rejects.toMatchObject({ statusCode: 401 })
    expect(db.connections).toHaveLength(0)
  })

  it('fails closed with 503 when the deployment has no vault key', async () => {
    delete process.env.NUXT_SECRETS_KEY
    bodyToReturn = OANDA_BODY
    await expect(connections(event())).rejects.toMatchObject({ statusCode: 503 })
    expect(db.connections).toHaveLength(0)
  })

  it('stores the credential sealed, and answers with a row that contains none of it', async () => {
    bodyToReturn = OANDA_BODY
    const res = await connections(event())

    // 1. The response is a projection with no secret columns at all.
    expect(db.insertProjection).toBe('id, provider_id, label, environment, account_id, created_at')
    expect(Object.keys(res).sort()).toEqual(
      ['account_id', 'created_at', 'environment', 'id', 'label', 'provider_id'].sort()
    )
    const echoed = JSON.stringify(res)
    expect(echoed).not.toContain('oanda-live-token-abc')
    expect(echoed).not.toContain('secret_')
    expect(echoed).not.toContain(String(db.connections[0]!.secret_ciphertext))

    // 2. What landed in the table is ciphertext, not the credential.
    const stored = db.connections[0]!
    expect(stored.secret_ciphertext).not.toContain('oanda-live-token-abc')
    expect(JSON.stringify(stored)).not.toContain('oanda-live-token-abc')
    // …and it is the real thing: it decrypts back to exactly what was posted.
    expect(
      JSON.parse(await decryptSecret(String(stored.secret_ciphertext), String(stored.secret_iv)))
    ).toEqual(OANDA_BODY.credentials)

    expect(res).toMatchObject({ provider_id: 'oanda', label: 'OANDA practice', environment: 'practice', account_id: '101-004-1' })
  })

  it('owns the row to the session, never to the body', async () => {
    bodyToReturn = { ...OANDA_BODY, user_id: 'user-2', userId: 'user-2' }
    await connections(event())
    expect(db.connections[0]!.user_id).toBe('user-1')
  })

  it('builds the insert column by column — no body key reaches the table', async () => {
    // The route writes an explicit object literal. If it ever spread the body into
    // the insert (`{ ...body, user_id }`), the caller would choose the row's primary
    // key AND its ciphertext columns — i.e. store a credential the vault never
    // sealed, which every later decrypt would read back as plaintext.
    bodyToReturn = {
      ...OANDA_BODY,
      id: 'attacker-chosen-id',
      created_at: '1999-01-01T00:00:00.000Z',
      user_id: 'user-2',
      secret_ciphertext: 'not-really-encrypted',
      secret_iv: 'AAAAAAAAAAAAAAAA'
    }

    const res = await connections(event())
    const stored = db.connections[0]!

    expect(stored.id).toBe('conn-1')
    expect(stored.created_at).toBe('2026-07-31T00:00:00.000Z')
    expect(stored.user_id).toBe('user-1')
    expect(stored.secret_ciphertext).not.toBe('not-really-encrypted')
    expect(stored.secret_iv).not.toBe('AAAAAAAAAAAAAAAA')
    // Still the real seal, over the real credentials.
    expect(
      JSON.parse(await decryptSecret(String(stored.secret_ciphertext), String(stored.secret_iv)))
    ).toEqual(OANDA_BODY.credentials)
    expect(res.id).toBe('conn-1')
  })

  it('seals every store under a fresh iv', async () => {
    // AES-GCM is broken by nonce reuse, not merely weakened: two ciphertexts under
    // one (key, iv) leak their xor. encryptSecret draws a new iv per call — assert
    // the route actually goes through it each time rather than caching a seal.
    bodyToReturn = OANDA_BODY
    await connections(event())
    await connections(event())

    const [first, second] = db.connections as [Row, Row]
    expect(db.connections).toHaveLength(2)
    expect(first.secret_iv).not.toBe(second.secret_iv)
    expect(first.secret_ciphertext).not.toBe(second.secret_ciphertext)
    for (const row of [first, second]) {
      expect(
        JSON.parse(await decryptSecret(String(row.secret_ciphertext), String(row.secret_iv)))
      ).toEqual(OANDA_BODY.credentials)
    }
  })

  it('rejects any venue on neither cloud allow-list', async () => {
    for (const providerId of ['binance', 'qdrant', 'mongodb', '', undefined, 'OANDA']) {
      bodyToReturn = { ...OANDA_BODY, providerId }
      await expect(connections(event()), String(providerId)).rejects.toMatchObject({ statusCode: 400 })
    }
    expect(db.connections).toHaveLength(0)
  })

  it('rejects a body with no credentials object', async () => {
    for (const credentials of [undefined, null, 'apiKey=abc', 42]) {
      bodyToReturn = { ...OANDA_BODY, credentials }
      await expect(connections(event()), String(credentials)).rejects.toMatchObject({
        statusCode: 400,
        statusMessage: 'Missing credentials'
      })
    }
    expect(db.connections).toHaveLength(0)
  })

  it('rejects a connection missing the field its venue cannot work without', async () => {
    const cases: [Row, string][] = [
      [{ providerId: 'oanda', credentials: {} }, 'apiKey'],
      [{ providerId: 'oanda', credentials: { apiKey: '   ' } }, 'apiKey'],
      // typeof [] === 'object', so an array slips past the shape guard — the
      // per-field check is what actually stops it.
      [{ providerId: 'oanda', credentials: [] }, 'apiKey'],
      // A non-string field is missing, not coerced: storing String(12345) would seal
      // a token the venue never issued and fail only at run time.
      [{ providerId: 'oanda', credentials: { apiKey: 12345 } }, 'apiKey'],
      [{ providerId: 'oanda', credentials: { apiKey: null } }, 'apiKey'],
      [{ providerId: 'postgres', credentials: { database: 'trading' } }, 'host'],
      [{ providerId: 'postgres', credentials: { host: 'db.internal' } }, 'database'],
      [{ providerId: 'postgres', credentials: { host: 'db.internal', database: '  ' } }, 'database'],
      [{ providerId: 'clickhouse', credentials: { apiKey: 'x' } }, 'baseUrl'],
      [{ providerId: 'clickhouse', credentials: { baseUrl: '' } }, 'baseUrl']
    ]
    for (const [body, field] of cases) {
      bodyToReturn = body
      await expect(connections(event()), field).rejects.toMatchObject({
        statusCode: 400,
        statusMessage: `This connection is missing its ${field}`
      })
    }
    expect(db.connections).toHaveLength(0)
  })

  it('accepts a password-less database — trust auth and keyless ClickHouse are real', async () => {
    bodyToReturn = { providerId: 'postgres', credentials: { host: 'db.internal', database: 'trading' } }
    const pg = await connections(event())
    expect(pg).toMatchObject({ provider_id: 'postgres' })

    bodyToReturn = { providerId: 'clickhouse', credentials: { baseUrl: 'https://ch.internal:8443' } }
    const ch = await connections(event())
    expect(ch).toMatchObject({ provider_id: 'clickhouse' })
  })

  it('leaves a database with no environment, and defaults a broker to practice', async () => {
    bodyToReturn = { providerId: 'postgres', environment: 'live', credentials: { host: 'h', database: 'd' } }
    expect((await connections(event())).environment).toBeNull()

    // Anything the client sends that isn't exactly 'live' means the sandbox — the
    // safe side of a mistyped value.
    for (const environment of ['practice', 'LIVE', 'prod', undefined]) {
      bodyToReturn = { ...OANDA_BODY, environment }
      expect((await connections(event())).environment, String(environment)).toBe('practice')
    }
    bodyToReturn = { ...OANDA_BODY, environment: 'live' }
    expect((await connections(event())).environment).toBe('live')
  })

  it('truncates the label and defaults a missing account id to null', async () => {
    // 120 is the table's own check constraint (bot_connections_label_len), so this
    // slice is what keeps an over-long label a truncation instead of a 500.
    bodyToReturn = { ...OANDA_BODY, label: 'L'.repeat(300), accountId: undefined }
    const res = await connections(event())
    expect(String(res.label)).toHaveLength(120)
    expect(res.account_id).toBeNull()
    expect(String(db.connections[0]!.label)).toHaveLength(120)
  })

  it('surfaces a storage failure as 500', async () => {
    db.insertError = true
    bodyToReturn = OANDA_BODY
    await expect(connections(event())).rejects.toMatchObject({ statusCode: 500 })
  })

  it('stores nothing when the label is not a string', async () => {
    // KNOWN SOURCE WART: `(body?.label ?? '').slice(0, 120)` assumes a string, so a
    // numeric label escapes as an unhandled TypeError (surfacing as a 500) instead
    // of the 400 the other malformed-field paths return. Not fixable from a test
    // file; what this pins is the part that matters either way — the throw happens
    // at the insert boundary, so no half-formed row and no unsealed credential
    // reaches the table. If the route later coerces or 400s, tighten this.
    bodyToReturn = { ...OANDA_BODY, label: 42 }
    await expect(connections(event())).rejects.toThrow()
    expect(db.connections).toHaveLength(0)
    expect(db.insertProjection).toBe('')
  })

  it('defaults a missing label to an empty string rather than null', async () => {
    // The column is NOT NULL in the schema; a null here would make every keyless
    // ClickHouse/Postgres store fail at insert time.
    bodyToReturn = { providerId: 'clickhouse', credentials: { baseUrl: 'https://ch.internal:8443' } }
    expect((await connections(event())).label).toBe('')
  })
})

// ═══════════════════════════════════════════════════════════════════════════════
describe('POST /api/bots/generate', () => {
  beforeEach(() => {
    bodyToReturn = { prompt: 'alert me when BTC crosses 100k' }
  })

  it('rejects with 500 when no Anthropic key is configured', async () => {
    cfgState.runtimeConfig = {}
    await expect(generate(event())).rejects.toMatchObject({ statusCode: 500 })
    expect(gateMock).not.toHaveBeenCalled()
  })

  it('falls back to the NUXT_ANTHROPIC_API_KEY / ANTHROPIC_API_KEY env', async () => {
    cfgState.runtimeConfig = {}
    process.env.NUXT_ANTHROPIC_API_KEY = 'sk-worker-key'
    await drain(await generate(event()))
    expect(streamState.ctorArgs).toMatchObject({ apiKey: 'sk-worker-key' })

    delete process.env.NUXT_ANTHROPIC_API_KEY
    process.env.ANTHROPIC_API_KEY = 'sk-env-key'
    await drain(await generate(event()))
    expect(streamState.ctorArgs).toMatchObject({ apiKey: 'sk-env-key' })
  })

  it('prefers runtimeConfig over the env, and the NUXT_-prefixed env over the bare one', async () => {
    // Ordering matters on Workers: runtimeConfig is what the deployment binds, and
    // a stale ANTHROPIC_API_KEY left in the process env must not shadow it.
    cfgState.runtimeConfig = { anthropicApiKey: 'sk-config-key' }
    process.env.NUXT_ANTHROPIC_API_KEY = 'sk-worker-key'
    process.env.ANTHROPIC_API_KEY = 'sk-env-key'
    await drain(await generate(event()))
    expect(streamState.ctorArgs).toMatchObject({ apiKey: 'sk-config-key' })

    cfgState.runtimeConfig = {}
    await drain(await generate(event()))
    expect(streamState.ctorArgs).toMatchObject({ apiKey: 'sk-worker-key' })
  })

  it('never reaches the model when the credit gate refuses', async () => {
    // openCreditGate throws 401 (signed out), 402 (no credits) or 503 (ledger
    // unreachable). Whichever it is, the operator's key must stay unspent: this is
    // the route's auth check as much as its billing check, since /generate has no
    // serverSupabaseUser call of its own.
    for (const statusCode of [401, 402, 503]) {
      gateMock.mockRejectedValueOnce(createError({ statusCode, statusMessage: 'nope' }))
      await expect(generate(event()), String(statusCode)).rejects.toMatchObject({ statusCode })
    }
    expect(streamFn).not.toHaveBeenCalled()
    expect(finishMock).not.toHaveBeenCalled()
    // …and no streaming headers were promised for a response that never happens.
    expect(setHeaderMock).not.toHaveBeenCalled()
  })

  it('rejects a blank prompt and an over-long one without opening a credit gate', async () => {
    bodyToReturn = { prompt: '   ' }
    await expect(generate(event())).rejects.toMatchObject({ statusCode: 400, statusMessage: 'Missing prompt' })

    for (const body of [{}, undefined]) {
      bodyToReturn = body
      await expect(generate(event()), JSON.stringify(body ?? null)).rejects.toMatchObject({ statusCode: 400 })
    }

    bodyToReturn = { prompt: 'x'.repeat(FIELD_CAPS.prompt + 1) }
    await expect(generate(event())).rejects.toMatchObject({ statusCode: 413 })

    // A rejected request must never leave a hold behind.
    expect(gateMock).not.toHaveBeenCalled()
    expect(streamFn).not.toHaveBeenCalled()
  })

  it('accepts a prompt of exactly the cap', async () => {
    // The cap is a `>` comparison; an off-by-one here would reject the longest
    // legitimate prompt with a 413 that no client could act on.
    bodyToReturn = { prompt: 'x'.repeat(FIELD_CAPS.prompt) }
    await drain(await generate(event()))
    expect(streamFn).toHaveBeenCalledTimes(1)
    expect(gateMock).toHaveBeenCalledTimes(1)
  })

  it('opens a bot-kind credit gate before spending the operator key', async () => {
    await drain(await generate(event()))

    expect(gateMock).toHaveBeenCalledTimes(1)
    const opts = gateState.opts[0]!
    expect(opts).toMatchObject({
      model: DEFAULT_CODEGEN_MODEL,
      maxTokens: BOT_MAX_TOKENS,
      rounds: 1,
      kind: 'bot',
      route: '/api/bots/generate'
    })
    // The reserve covers the system prompt too, not just the user's line.
    expect(opts.inputCap).toBeGreaterThan(BOT_SYSTEM_PROMPT.length / 4)
  })

  it('streams the spec text and asks for exactly what the gate granted', async () => {
    gateState.capped = 400
    streamState.deltas = ['{"processor":"threshold",', '"source":{}}']

    const stream = await generate(event())
    expect(stream).toBeInstanceOf(ReadableStream)
    expect(setHeaderMock).toHaveBeenCalledWith(expect.anything(), 'content-type', 'text/plain; charset=utf-8')
    expect(setHeaderMock).toHaveBeenCalledWith(expect.anything(), 'cache-control', 'no-cache, no-transform')

    const out = await drain(stream)
    // The body is the model's text and nothing else. This route is a proxy for the
    // OPERATOR's key: the response must carry the generated spec (plus, later, the
    // usage trailer) and never any part of the credential it spent.
    expect(out).toBe('{"processor":"threshold","source":{}}')
    expect(out).not.toContain('sk-test-key')
    expect(out).not.toContain('sk-')

    const args = streamState.streamArgs as {
      model: string
      max_tokens: number
      system: unknown
      messages: { role: string; content: string }[]
    }
    // Never more than the hold can pay for.
    expect(args.max_tokens).toBe(400)
    expect(args.model).toBe(DEFAULT_CODEGEN_MODEL)
    expect(args.system).toEqual(cachedSystem(BOT_SYSTEM_PROMPT))
    expect(args.messages[0]!.role).toBe('user')
    expect(args.messages[0]!.content).toContain('alert me when BTC crosses 100k')
  })

  it('honours a known model and ignores an unknown one', async () => {
    bodyToReturn = { prompt: 'watch ETH', model: 'claude-haiku-4-5' }
    await drain(await generate(event()))
    expect((streamState.streamArgs as { model: string }).model).toBe('claude-haiku-4-5')

    bodyToReturn = { prompt: 'watch ETH', model: 'gpt-4o' }
    await drain(await generate(event()))
    expect((streamState.streamArgs as { model: string }).model).toBe(DEFAULT_CODEGEN_MODEL)
    // The gate is priced off the model actually used.
    expect(gateState.opts[1]!.model).toBe(DEFAULT_CODEGEN_MODEL)
  })

  it('settles the hold with the real usage and appends the trailer', async () => {
    streamState.deltas = ['{"processor":"rsi"}']
    streamState.finalMessage = vi.fn(async () => ({
      id: 'msg_1',
      usage: { input_tokens: 900, output_tokens: 120, cache_read_input_tokens: 40, cache_creation_input_tokens: 5 }
    }))

    const out = await drain(await generate(event()))
    const [text, trailer, extra] = out.split('\x1f')
    expect(text).toBe('{"processor":"rsi"}')
    expect(extra).toBeUndefined()
    expect(JSON.parse(trailer!)).toEqual({
      inputTokens: 900,
      outputTokens: 120,
      cacheReadTokens: 40,
      cacheWriteTokens: 5
    })

    expect(finishMock).toHaveBeenCalledTimes(1)
    expect(finishMock.mock.calls[0]![0]).toEqual({
      usage: { inputTokens: 900, outputTokens: 120, cacheReadTokens: 40, cacheWriteTokens: 5 },
      outChars: '{"processor":"rsi"}'.length,
      label: 'alert me when BTC crosses 100k'
    })
  })

  it('sends no trailer when the SDK reports no usage — but still settles the hold', async () => {
    streamState.deltas = ['{}']
    const out = await drain(await generate(event()))
    expect(out).toBe('{}')
    expect(out).not.toContain('\x1f')
    // The settle is unconditional; only the TRAILER is gated on totalTokens > 0.
    // Folding finish() into that same branch would strand the hold on every
    // usage-less turn until the sweep expired it.
    expect(finishMock).toHaveBeenCalledTimes(1)
    expect(finishMock.mock.calls[0]![0]).toEqual({ usage: zeroUsage(), outChars: 2, label: 'alert me when BTC crosses 100k' })
  })

  it('refunds the hold when the model throws before producing anything', async () => {
    // The failure is reported IN BAND: the route answered 200 when it opened the
    // stream, so erroring it now would only truncate the body — and an empty body is
    // exactly what a generation with nothing to say looks like.
    streamState.finalMessage = vi.fn(() => Promise.reject(new Error('upstream boom')))
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {})
    const wire = await drainWire(await generate(event()))
    spy.mockRestore()
    expect(recordsOf(wire)).toContainEqual({ t: 'error', status: 500, message: 'upstream boom' })
    expect(recordsOf(wire)).not.toContainEqual({ t: 'done' })

    // Zero usage and zero output settles to a FULL refund — the user is not billed
    // for a generation that never arrived.
    expect(finishMock).toHaveBeenCalledTimes(1)
    expect(finishMock.mock.calls[0]![0]).toEqual({
      usage: zeroUsage(),
      outChars: 0,
      label: 'alert me when BTC crosses 100k'
    })
  })

  it('settles the streamed chars when the model throws mid-spec', async () => {
    streamState.deltas = ['{"processor":"threshold"']
    streamState.finalMessage = vi.fn(() => Promise.reject(new Error('cut off')))
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {})
    const wire = await drainWire(await generate(event()))
    spy.mockRestore()
    expect(recordsOf(wire)).toContainEqual({ t: 'error', status: 500, message: 'cut off' })

    // Partial output still costs the operator, so the settle carries the chars the
    // gate should price a floor from.
    expect(finishMock.mock.calls[0]![0]).toMatchObject({
      usage: zeroUsage(),
      outChars: '{"processor":"threshold"'.length
    })
  })

  it('arms an abort signal so a wedged upstream cannot hold the request open', async () => {
    vi.useFakeTimers()
    try {
      let signal: AbortSignal | undefined
      streamFn.mockImplementationOnce((args: unknown, opts?: unknown) => {
        streamState.streamArgs = args
        signal = (opts as { signal?: AbortSignal } | undefined)?.signal
        return {
          on() { return this },
          finalMessage: () => new Promise<unknown>(() => {})
        }
      })

      await generate(event())
      expect(signal).toBeInstanceOf(AbortSignal)
      expect(signal!.aborted).toBe(false)

      vi.advanceTimersByTime(CODEGEN_TIMEOUT_MS)
      expect(signal!.aborted).toBe(true)
    } finally {
      vi.useRealTimers()
    }
  })

  it('clears that timer once the turn completes', async () => {
    // The `finally` clearTimeout is what stops a finished request from leaving a
    // two-minute timer behind — on Workers a pending timer keeps the invocation
    // alive, and a late abort() on a reused controller is a phantom cancellation.
    vi.useFakeTimers()
    try {
      let signal: AbortSignal | undefined
      streamFn.mockImplementationOnce((args: unknown, opts?: unknown) => {
        streamState.streamArgs = args
        signal = (opts as { signal?: AbortSignal } | undefined)?.signal
        return {
          on(evt: string, cb: (d: string) => void) {
            if (evt === 'text') cb('{}')
            return this
          },
          finalMessage: async () => ({ id: 'msg_1' })
        }
      })

      expect(await drain(await generate(event()))).toBe('{}')
      vi.advanceTimersByTime(CODEGEN_TIMEOUT_MS * 2)
      expect(signal!.aborted).toBe(false)
    } finally {
      vi.useRealTimers()
    }
  })

  it('aborts the upstream turn when the client disconnects', async () => {
    // Settling the hold is only half of a disconnect: without ac.abort() the model
    // keeps generating tokens the operator pays for and nobody reads.
    let signal: AbortSignal | undefined
    streamFn.mockImplementationOnce((args: unknown, opts?: unknown) => {
      streamState.streamArgs = args
      signal = (opts as { signal?: AbortSignal } | undefined)?.signal
      return {
        on(evt: string, cb: (d: string) => void) {
          if (evt === 'text') cb('{"pro')
          return this
        },
        finalMessage: () => new Promise<unknown>(() => {})
      }
    })

    const pending: Promise<unknown>[] = []
    const reader = (await generate({ waitUntil: (p: Promise<unknown>) => { pending.push(p) } } as unknown)).getReader()
    await reader.read()
    expect(signal!.aborted).toBe(false)

    await reader.cancel()
    expect(signal!.aborted).toBe(true)
    await Promise.all(pending)
    expect(finishMock).toHaveBeenCalledTimes(1)
  })

  it('settles the hold when the client disconnects mid-stream', async () => {
    streamState.deltas = ['{"proc']
    // The upstream turn never finishes; only the disconnect can settle this hold.
    streamState.finalMessage = vi.fn(() => new Promise<unknown>(() => {}))
    const pending: Promise<unknown>[] = []
    const waitUntil = vi.fn((p: Promise<unknown>) => { pending.push(p) })

    const stream = await generate({ waitUntil } as unknown)
    const reader = stream.getReader()
    await reader.read()
    await reader.cancel()

    expect(waitUntil).toHaveBeenCalledTimes(1)
    await Promise.all(pending)
    expect(finishMock).toHaveBeenCalledTimes(1)
    expect(finishMock.mock.calls[0]![0]).toMatchObject({ outChars: '{"proc'.length })
  })

  it('does not settle a second time when the upstream fails after a disconnect', async () => {
    // The disconnect already settled the hold; a late upstream error must not
    // settle it again (double-charging a spend the sweep would then reconcile).
    streamState.deltas = ['{']
    let fail: (reason: unknown) => void = () => {}
    streamState.finalMessage = vi.fn(() => new Promise<unknown>((_resolve, reject) => { fail = reject }))
    const pending: Promise<unknown>[] = []
    const waitUntil = vi.fn((p: Promise<unknown>) => { pending.push(p) })

    const reader = (await generate({ waitUntil } as unknown)).getReader()
    await reader.read()
    await reader.cancel()
    await Promise.all(pending)

    fail(new Error('late boom'))
    await new Promise((resolve) => setTimeout(resolve, 0))

    expect(finishMock).toHaveBeenCalledTimes(1)
  })
})

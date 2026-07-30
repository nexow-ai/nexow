// @vitest-environment node
//
// Unit tests for `runAndPersistBot` (server/utils/botRunner.ts), focused on the
// DELIVERY fan-out — the part with invariants that are easy to regress:
//
//   * 'db' must NOT produce a bot_signals row. Those rows exist to be routed by the
//     Realtime bridge (inbox vs widgets); a 'db' row has no reader, and the delivery
//     already happened inside the user's own database.
//   * a failing database sink must not cost the deliveries that succeeded, nor turn
//     an otherwise-healthy run into an error — it becomes a log line instead.
//
// The executor and the sink writer are mocked: what's under test is what the runner
// persists and who it calls, not candle math or SQL.

import { describe, it, expect, vi, beforeEach, beforeAll } from 'vitest'

const executeBotMock = vi.hoisted(() => vi.fn())
const writeSinkRowsMock = vi.hoisted(() => vi.fn(async (..._args: any[]) => 1))

// botSink is loaded for real (toSinkRows stays honest), and it imports `pg` — whose
// CJS/ESM interop blows up under vitest. Stub the driver; nothing here connects.
vi.mock('pg', () => ({ Client: class {}, default: { Client: class {} } }))
vi.mock('~~/server/utils/botRuntime', () => ({ executeBot: executeBotMock }))
vi.mock('~~/server/utils/botSink', async (importOriginal) => ({
  ...(await importOriginal<typeof import('~~/server/utils/botSink')>()),
  writeSinkRows: writeSinkRowsMock
}))
vi.mock('~~/server/utils/secretBox', () => ({
  decryptSecret: vi.fn(async () => JSON.stringify({ host: 'db.internal', database: 'trading', apiKey: 'pw' })),
  keyFingerprint: vi.fn(async () => 'abcd1234')
}))

type RunnerModule = typeof import('~~/server/utils/botRunner')
let runner: RunnerModule

beforeAll(async () => {
  runner = await import('~~/server/utils/botRunner')
})

interface Capture { table: string; op: string; value: unknown }

/** A minimal stand-in for the service-role client: records every write and answers
 *  the two reads the runner makes (the inserted run's id, the cloud connection). */
function fakeSupabase(captures: Capture[], connRow: unknown = CONN_ROW) {
  const from = (table: string) => {
    const api: Record<string, unknown> = {
      update: (value: unknown) => { captures.push({ table, op: 'update', value }); return api },
      insert: (value: unknown) => { captures.push({ table, op: 'insert', value }); return api },
      select: () => api,
      eq: () => api,
      single: async () =>
        table === 'bot_connections'
          ? { data: connRow, error: connRow ? null : { message: 'not found' } }
          : { data: { id: 'run-1' }, error: null },
      // Awaiting the builder itself (update/insert with no .select()) resolves here.
      then: (resolve: (v: unknown) => void) => resolve({ data: null, error: null })
    }
    return api
  }
  return { from } as never
}

const CONN_ROW = {
  provider_id: 'postgres',
  environment: null,
  account_id: null,
  secret_ciphertext: 'ct',
  secret_iv: 'iv'
}

const OUTCOME = {
  status: 'ok' as const,
  state: { matched: true },
  signals: [{ topic: 'bot:1', payload: { close: 42 } }],
  logs: [{ level: 'log' as const, message: 'fired', time: 1 }],
  nextRunMs: 900_000
}

const botRow = (delivery: string[], db_sink: unknown = null) => ({
  id: 'bot-1',
  user_id: 'user-1',
  spec: {},
  state: {},
  schedule: '15m',
  delivery,
  db_sink
}) as never

const SINK = { connectionId: 'conn-1', table: 'public.bot_signals' }

const signalInserts = (captures: Capture[]) =>
  captures.filter((c) => c.table === 'bot_signals' && c.op === 'insert')

const runInsert = (captures: Capture[]) =>
  captures.find((c) => c.table === 'bot_runs' && c.op === 'insert')?.value as { logs: { level: string; message: string }[] }

beforeEach(() => {
  executeBotMock.mockReset()
  executeBotMock.mockResolvedValue(OUTCOME)
  writeSinkRowsMock.mockReset()
  writeSinkRowsMock.mockResolvedValue(1)
})

describe('runAndPersistBot — database delivery', () => {
  it('writes to the sink and keeps db OUT of the bot_signals fan-out', async () => {
    const captures: Capture[] = []
    await runner.runAndPersistBot(fakeSupabase(captures), botRow(['notify', 'bus', 'db'], SINK), 1_700_000_000_000)

    expect(writeSinkRowsMock).toHaveBeenCalledTimes(1)
    const call = writeSinkRowsMock.mock.calls[0]![0] as { table: string; providerId: string; rows: unknown[] }
    expect(call.table).toBe('public.bot_signals')
    expect(call.providerId).toBe('postgres')
    expect(call.rows).toEqual([
      { bot_id: 'bot-1', topic: 'bot:1', fired_at: '2023-11-14T22:13:20.000Z', payload: '{"close":42}' }
    ])

    // One row per (signal × target) — for notify and bus only.
    const rows = signalInserts(captures)[0]!.value as { delivery: string }[]
    expect(rows.map((r) => r.delivery)).toEqual(['notify', 'bus'])
  })

  it('inserts no bot_signals row at all when db is the only target', async () => {
    const captures: Capture[] = []
    await runner.runAndPersistBot(fakeSupabase(captures), botRow(['db'], SINK), 1_700_000_000_000)

    expect(writeSinkRowsMock).toHaveBeenCalledTimes(1)
    expect(signalInserts(captures)).toHaveLength(0)
  })

  it('never touches the sink when db is not wired', async () => {
    const captures: Capture[] = []
    await runner.runAndPersistBot(fakeSupabase(captures), botRow(['notify'], SINK), 1_700_000_000_000)

    expect(writeSinkRowsMock).not.toHaveBeenCalled()
    expect(signalInserts(captures)).toHaveLength(1)
  })

  it('logs a sink failure without failing the run or losing the other deliveries', async () => {
    writeSinkRowsMock.mockRejectedValueOnce(new Error('relation "bot_signals" does not exist'))
    const captures: Capture[] = []
    const res = await runner.runAndPersistBot(fakeSupabase(captures), botRow(['notify', 'db'], SINK), 1_700_000_000_000)

    expect(res.outcome.status).toBe('ok')
    expect(signalInserts(captures)).toHaveLength(1)
    const logs = runInsert(captures).logs
    expect(logs.some((l) => l.level === 'error' && /does not exist/.test(l.message))).toBe(true)
    // The caller sees the same logs the run record got, so "Run now" surfaces it.
    expect(res.logs).toEqual(logs)
  })

  it('logs a missing cloud connection rather than throwing out of the run', async () => {
    const captures: Capture[] = []
    const res = await runner.runAndPersistBot(fakeSupabase(captures, null), botRow(['db'], SINK), 1_700_000_000_000)

    expect(res.outcome.status).toBe('ok')
    expect(runInsert(captures).logs.some((l) => /Cloud connection not found/.test(l.message))).toBe(true)
  })

  it('logs a malformed sink instead of silently dropping the signals', async () => {
    const captures: Capture[] = []
    await runner.runAndPersistBot(fakeSupabase(captures), botRow(['db'], { connectionId: 'c1' }), 1_700_000_000_000)

    expect(writeSinkRowsMock).not.toHaveBeenCalled()
    expect(runInsert(captures).logs.some((l) => l.level === 'error' && /no valid destination/.test(l.message))).toBe(true)
  })

  it('skips the write when the run emitted nothing', async () => {
    executeBotMock.mockResolvedValueOnce({ ...OUTCOME, signals: [] })
    const captures: Capture[] = []
    await runner.runAndPersistBot(fakeSupabase(captures), botRow(['db'], SINK), 1_700_000_000_000)

    expect(writeSinkRowsMock).not.toHaveBeenCalled()
  })
})

describe('deliverToWebhook', () => {
  const webhookRow = (url: string | null) => ({
    id: 'bot-1',
    title: 'My bot',
    webhook_sink: url ? { url } : null
  }) as never

  it('POSTs one JSON request per signal and logs the count', async () => {
    const calls: Array<{ url: string; init: RequestInit }> = []
    const post = (async (url: string, init: RequestInit) => {
      calls.push({ url, init })
      return new Response('ok', { status: 200 })
    }) as typeof fetch
    const logs = await runner.deliverToWebhook(webhookRow('https://example.com/hook'), OUTCOME, 5, post)
    expect(calls).toHaveLength(1)
    expect(calls[0]!.url).toBe('https://example.com/hook')
    expect(calls[0]!.init.redirect).toBe('error')
    const body = JSON.parse(String(calls[0]!.init.body))
    expect(body).toMatchObject({ botId: 'bot-1', bot: 'My bot', topic: 'bot:1', payload: { close: 42 } })
    expect(logs.some((l) => l.level === 'log' && l.message.includes('posted 1'))).toBe(true)
  })

  it('logs an error for a rejecting endpoint without throwing', async () => {
    const post = (async () => new Response('nope', { status: 500 })) as typeof fetch
    const logs = await runner.deliverToWebhook(webhookRow('https://example.com/hook'), OUTCOME, 5, post)
    expect(logs.some((l) => l.level === 'error' && l.message.includes('500'))).toBe(true)
  })

  it('logs an error when the stored sink is missing or invalid', async () => {
    const post = (async () => new Response('ok')) as typeof fetch
    const missing = await runner.deliverToWebhook(webhookRow(null), OUTCOME, 5, post)
    expect(missing[0]!.level).toBe('error')
    const insecure = await runner.deliverToWebhook(webhookRow('http://example.com/hook'), OUTCOME, 5, post)
    expect(insecure[0]!.level).toBe('error')
  })

  it('skips the network entirely when the run emitted nothing', async () => {
    const post = vi.fn() as unknown as typeof fetch
    const logs = await runner.deliverToWebhook(webhookRow('https://example.com/hook'), { signals: [] }, 5, post)
    expect(logs).toHaveLength(0)
    expect(post).not.toHaveBeenCalled()
  })
})

describe('runAndPersistBot — webhook delivery', () => {
  it('does not insert bot_signals rows for the webhook target', async () => {
    const captures: Capture[] = []
    // Webhook-only delivery: the POST happens inline (deliverToWebhook is
    // exercised above); no signal rows should reach the Realtime bridge.
    const row = { ...(botRow(['webhook']) as object), webhook_sink: null } as never
    await runner.runAndPersistBot(fakeSupabase(captures), row, 1_000)
    expect(signalInserts(captures)).toHaveLength(0)
    // The invalid sink is loud in the run record instead.
    expect(runInsert(captures).logs.some((l) => l.level === 'error' && l.message.includes('webhook'))).toBe(true)
  })
})

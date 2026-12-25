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

// connectionSink is loaded for real (toSinkRows stays honest), and it imports `pg` — whose
// CJS/ESM interop blows up under vitest. Stub the driver; nothing here connects.
vi.mock('pg', () => ({ Client: class {}, default: { Client: class {} } }))
vi.mock('~~/server/utils/botRuntime', () => ({ executeBot: executeBotMock }))
vi.mock('~~/server/utils/widgetApps/connectionSink', async (importOriginal) => ({
  ...(await importOriginal<typeof import('~~/server/utils/widgetApps/connectionSink')>()),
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

// bot_connections ids are uuids: openCloudConnection answers "not found" for anything else.
const SINK = { connectionId: '0b7c9a52-3f1e-4d8a-b6c4-9e2f1a7d5c30', table: 'public.bot_signals' }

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

  it('stops posting when it runs out of budget, and says how many it dropped', async () => {
    // Fifty signals × a slow endpoint would hold the whole sweep. The cap is fine;
    // a SILENT cap is not — a truncated delivery must not read as a clean run.
    const many = { ...OUTCOME, signals: Array.from({ length: 5 }, (_, i) => ({ topic: `t${i}`, payload: {} })) }
    const post = (async () => {
      // Burn the entire budget on the first request.
      await new Promise((r) => setTimeout(r, runner.WEBHOOK_BUDGET_MS + 5))
      return new Response('ok')
    }) as typeof fetch
    const logs = await runner.deliverToWebhook(
      { id: 'bot-1', title: 'My bot', webhook_sink: { url: 'https://example.com/hook' } } as never,
      many,
      5,
      post
    )
    const dropped = logs.find((l) => l.message.includes('not sent'))
    expect(dropped?.level).toBe('error')
    expect(dropped?.message).toContain('4 not sent')
  })
})

// ── the claim + failure policy ───────────────────────────────────────────────
// The reason bots stopped running twice, and the reason a broken one stops
// hammering a dead endpoint forever.

/** The bots-table UPDATE the runner settles with. */
const botUpdate = (captures: Capture[]) =>
  captures.find((c) => c.table === 'bots' && c.op === 'update')?.value as Record<string, unknown>

const healthyRow = (over: Record<string, unknown> = {}) => ({
  id: 'bot-1',
  user_id: 'user-1',
  title: 'BTC watch',
  spec: {},
  state: {},
  schedule: '15m',
  delivery: ['bus'],
  enabled: true,
  consecutive_failures: 0,
  ...over
}) as never

describe('runAndPersistBot — claim release + failure policy', () => {
  it('releases the claim on every settle', async () => {
    // The lease is what stops the next minute's sweep re-running this bot; leaving
    // it set would idle the bot until it expired.
    const captures: Capture[] = []
    await runner.runAndPersistBot(fakeSupabase(captures), healthyRow(), 1_700_000_000_000)
    expect(botUpdate(captures)).toMatchObject({ lease_until: null, attempts: 0 })
  })

  it('stamps last_ok_at and clears the streak after a good run', async () => {
    const captures: Capture[] = []
    await runner.runAndPersistBot(fakeSupabase(captures), healthyRow({ consecutive_failures: 4 }), 1_000)
    const update = botUpdate(captures)
    expect(update.consecutive_failures).toBe(0)
    expect(typeof update.last_ok_at).toBe('string')
  })

  it('grows the streak and backs the schedule off after a failure', async () => {
    executeBotMock.mockResolvedValue({ ...OUTCOME, status: 'error', error: 'venue down', signals: [], nextRunMs: 900_000 })
    const captures: Capture[] = []
    const now = 1_700_000_000_000
    await runner.runAndPersistBot(fakeSupabase(captures), healthyRow({ consecutive_failures: 2 }), now)
    const update = botUpdate(captures)
    expect(update.consecutive_failures).toBe(3)
    // Third consecutive failure of a 15m bot → 4× the interval, not 15m.
    expect(Date.parse(String(update.next_run_at)) - now).toBe(60 * 60_000)
    expect(update.enabled).toBeUndefined()
  })

  it('pauses the bot and announces it once the streak hits the limit', async () => {
    executeBotMock.mockResolvedValue({ ...OUTCOME, status: 'error', error: 'symbol delisted', signals: [], nextRunMs: 900_000 })
    const captures: Capture[] = []
    const res = await runner.runAndPersistBot(fakeSupabase(captures), healthyRow({ consecutive_failures: 9 }), 1_000)

    expect(res.autoPaused).toBe(true)
    expect(botUpdate(captures)).toMatchObject({ enabled: false, pause_reason: 'failing' })
    // A bot that quietly stops is the worst outcome of the feature, so the pause
    // lands in the alert inbox regardless of how the bot's own delivery is wired.
    const announced = signalInserts(captures)
      .map((c) => c.value as { topic?: string; delivery?: string })
      .find((v) => v.topic === 'bot.paused')
    expect(announced?.delivery).toBe('notify')
    // …and the run record explains itself.
    expect(runInsert(captures).logs.some((l) => l.message.includes('paused after 10'))).toBe(true)
  })

  it('does not re-pause (or re-announce) a bot the user is testing while paused', async () => {
    // "Run now" on an already-paused bot is how a user checks their fix. A failed
    // test must not fire another "your bot was paused" alert.
    executeBotMock.mockResolvedValue({ ...OUTCOME, status: 'error', error: 'still broken', signals: [], nextRunMs: 900_000 })
    const captures: Capture[] = []
    const res = await runner.runAndPersistBot(
      fakeSupabase(captures),
      healthyRow({ enabled: false, consecutive_failures: 12 }),
      1_000
    )
    expect(res.autoPaused).toBe(false)
    expect(botUpdate(captures).pause_reason).toBeUndefined()
    expect(signalInserts(captures).map((c) => (c.value as { topic?: string }).topic)).not.toContain('bot.paused')
  })
})

describe('claimBot', () => {
  /** Records the filters a claim applies and answers with `rows`. */
  function claimClient(rows: unknown[] | null) {
    const filters: [string, unknown][] = []
    let payload: unknown = null
    const api: Record<string, unknown> = {
      update: (value: unknown) => { payload = value; return api },
      eq: (col: string, v: unknown) => { filters.push(['eq:' + col, v]); return api },
      lte: (col: string, v: unknown) => { filters.push(['lte:' + col, v]); return api },
      lt: (col: string, v: unknown) => { filters.push(['lt:' + col, v]); return api },
      is: (col: string, v: unknown) => { filters.push(['is:' + col, v]); return api },
      select: async () => ({ data: rows, error: rows ? null : { message: 'lost' } })
    }
    return { client: { from: () => api } as never, filters, payload: () => payload as Record<string, unknown> }
  }

  const NOW_ISO = '2026-08-02T12:00:00.000Z'

  it('takes the lease and bumps attempts when the row is unleased', async () => {
    const { client, filters, payload } = claimClient([{ id: 'bot-1', attempts: 1 }])
    const attempts = await runner.claimBot(client, { id: 'bot-1', lease_until: null, attempts: 0 } as never, {
      nowIso: NOW_ISO,
      requireDue: true
    })
    expect(attempts).toBe(1)
    expect(payload().attempts).toBe(1)
    expect(typeof payload().lease_until).toBe('string')
    // The sweep's claim re-asserts due-ness, so a bot paused or rescheduled between
    // the SELECT and here is not claimed.
    expect(filters).toContainEqual(['eq:enabled', true])
    expect(filters).toContainEqual(['lte:next_run_at', NOW_ISO])
    // "still unleased" is asserted as a plain IS NULL — PostgREST rejects .or() on
    // UPDATE (42703), which is how the widgets:build claim silently never fired.
    expect(filters).toContainEqual(['is:lease_until', null])
  })

  it('re-asserts the EXPIRED branch when the row was leased', async () => {
    const { client, filters } = claimClient([{ id: 'bot-1', attempts: 3 }])
    await runner.claimBot(
      client,
      { id: 'bot-1', lease_until: '2026-08-02T11:58:00.000Z', attempts: 2 } as never,
      { nowIso: NOW_ISO, requireDue: true }
    )
    expect(filters).toContainEqual(['lt:lease_until', NOW_ISO])
    expect(filters).not.toContainEqual(['is:lease_until', null])
  })

  it('lets a manual run claim a bot that is paused or not due', async () => {
    const { client, filters } = claimClient([{ id: 'bot-1', attempts: 1 }])
    await runner.claimBot(client, { id: 'bot-1', lease_until: null, attempts: 0 } as never, { nowIso: NOW_ISO })
    expect(filters).not.toContainEqual(['eq:enabled', true])
    expect(filters.some(([k]) => k === 'lte:next_run_at')).toBe(false)
  })

  it('returns null when another runner won the race', async () => {
    const { client } = claimClient([])
    expect(
      await runner.claimBot(client, { id: 'bot-1', lease_until: null, attempts: 0 } as never, { nowIso: NOW_ISO })
    ).toBeNull()
  })
})

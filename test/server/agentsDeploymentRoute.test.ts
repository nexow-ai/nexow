// @vitest-environment node
//
// The agent runtime's HTTP surface: `agents/run.post` (the metered platform-mode
// chat turn), `agents/deploy.post` (push a snapshot live) and
// `agents/deployment.post` (pause / resume / run-now / undeploy).
//
// Everything here writes through the SERVICE ROLE, which bypasses RLS. That single
// fact is why these three files deserve tests of their own: the database will
// happily hand one account another account's deployment, so the `.eq('user_id', …)`
// filter and the explicit `existing.user_id !== userId` check ARE the authorization.
// Delete either one and every test in this file still compiles, the feature still
// works for the happy user, and any stranger who guesses a UUID owns your agent.
//
// The same goes for the mutating writes on `deployment.post`: they filter on the
// agent id ALONE (ownership was settled by the read above them), so a test that
// leaves a single row in the table cannot tell a scoped write from one that pauses,
// reschedules or DELETES the account's whole fleet. Every write case here therefore
// runs against a sibling deployment and asserts it came out untouched.
//
// The other guarantees under test:
//
//   * the credit gate opens BEFORE the operator's Anthropic key is spent, and is
//     SETTLED before the stream closes — post-close async work is dropped on
//     Workers, so a hold that is released "after" close is a hold that leaks. A
//     failed or abandoned turn still settles (the partial output is billed, the
//     rest refunded) rather than pinning the reservation until its TTL;
//   * a 402 refuses the turn without ever reaching the model — out of credits must
//     cost nothing, not "call anyway and reconcile later";
//   * the reservation MOVES with the payload (system prompt included) rather than
//     being a constant that happens to be positive;
//   * the operator's key goes to the SDK constructor and nowhere else — never into
//     the response body, a header or the request the caller can read back;
//   * the request sent upstream is built field by field, so a hand-rolled body
//     cannot smuggle `tools`, `metadata` or its own `max_tokens` onto someone
//     else's account;
//   * deploy is idempotent (a re-deploy updates the one row and is NOT re-charged
//     against the plan quota) AND revives it — a row the sweep parked comes back
//     enabled, unleased and scheduled;
//   * the quota counts only the caller's own rows, is sized from the caller's own
//     plan, and `>= limit` is pinned on both sides of the boundary.
//
// Harness: the in-memory PostgREST stand-in from test/server/devices.test.ts (Nitro
// auto-imports on globalThis, `#supabase/server` mocked for auth, serviceRoleClient
// replaced), plus the Anthropic-SDK + credit-gate mocking shape from
// test/server/title.post.test.ts. The deployed run engine behind the sweep is
// covered separately by test/server/agentRunner.test.ts.

import { describe, it, expect, vi, beforeAll, beforeEach } from 'vitest'
import { createError, createEvent, defineEventHandler, setHeader, type H3Event } from 'h3'
import { IncomingMessage, ServerResponse } from 'node:http'
import { Socket } from 'node:net'
import { CODEGEN_TIMEOUT_MS } from '~~/server/utils/requestGuards'
import { AGENT_RUN_MAX_TOKENS, DEFAULT_AGENT_RUN_MODEL } from '~/agents/runContract'
import { AGENT_QUOTAS, DEFAULT_AGENT_QUOTA } from '~/agents/deployContract'
import { splitUsageTrailer, USAGE_MARKER } from '~/codegen/usage'

// ---- Nuxt runtime-config mock ---------------------------------------------------
// A bare `useRuntimeConfig()` auto-import resolves to #app/nuxt under vitest
// (title.post.test.ts precedent); the h3 helpers do not, and are shimmed below.
const cfgState = vi.hoisted(() => ({ runtimeConfig: {} as Record<string, unknown> }))
vi.mock('#app/nuxt', () => ({ useRuntimeConfig: () => cfgState.runtimeConfig }))

// ---- auth -----------------------------------------------------------------------
const authState = vi.hoisted(() => ({
  user: { sub: 'user-1' } as Record<string, unknown> | null
}))
vi.mock('#supabase/server', () => ({
  serverSupabaseUser: vi.fn(async () => authState.user)
}))

// ---- credit gate ----------------------------------------------------------------
const gateState = vi.hoisted(() => ({
  behavior: 'ok' as 'ok' | '402' | '401',
  /** Force a cappedMaxTokens smaller than the ask (a thin balance). */
  cap: null as number | null,
  /** When set, `finish` blocks on this until the test releases it. */
  hold: null as Promise<void> | null,
  opened: [] as Record<string, unknown>[],
  finished: [] as { usage: Record<string, number>, outChars?: number, label?: string }[]
}))

vi.mock('~~/server/utils/billing/credits', () => ({
  estimateTokens: (chars: number) => Math.ceil(Math.max(0, chars) / 3.5),
  openCreditGate: vi.fn(async (_event: unknown, opts: Record<string, unknown>) => {
    gateState.opened.push(opts)
    if (gateState.behavior === '402') {
      throw Object.assign(new Error('insufficient_credits'), {
        statusCode: 402,
        data: { error: 'insufficient_credits', balance: 0 }
      })
    }
    if (gateState.behavior === '401') {
      throw Object.assign(new Error('Sign in to use platform AI'), { statusCode: 401 })
    }
    return {
      userId: 'user-1',
      holdId: 'hold-1',
      granted: 1_000_000,
      cappedMaxTokens: gateState.cap ?? (opts.maxTokens as number),
      finish: async (args: { usage: Record<string, number>, outChars?: number, label?: string }) => {
        gateState.finished.push(args)
        if (gateState.hold) await gateState.hold
      }
    }
  })
}))

// ---- Anthropic SDK --------------------------------------------------------------
const sdkState = vi.hoisted(() => ({
  ctorArgs: undefined as unknown,
  calls: [] as Record<string, unknown>[],
  /** Text deltas emitted (through the route's own `on('text')` handler) per turn. */
  deltas: [] as string[],
  final: {} as Record<string, unknown>,
  mode: 'ok' as 'ok' | 'throw' | 'hang',
  aborted: false
}))

vi.mock('@anthropic-ai/sdk', () => {
  class FakeAnthropic {
    messages: {
      stream: (args: Record<string, unknown>, opts?: { signal?: AbortSignal }) => {
        on: (evt: string, cb: (delta: string) => void) => void
        finalMessage: () => Promise<Record<string, unknown>>
      }
    }

    constructor(args: unknown) {
      sdkState.ctorArgs = args
      this.messages = {
        stream: (args2: Record<string, unknown>, opts?: { signal?: AbortSignal }) => {
          sdkState.calls.push(args2)
          const textHandlers: ((delta: string) => void)[] = []
          const signal = opts?.signal
          return {
            on(evt: string, cb: (delta: string) => void) {
              if (evt === 'text') textHandlers.push(cb)
            },
            async finalMessage() {
              // The route registers its handler synchronously right after stream(),
              // so replaying the deltas here reproduces the real streaming order.
              for (const d of sdkState.deltas) for (const cb of textHandlers) cb(d)
              if (sdkState.mode === 'throw') throw new Error('upstream exploded')
              if (sdkState.mode === 'hang') {
                await new Promise<never>((_resolve, reject) => {
                  signal?.addEventListener('abort', () => {
                    sdkState.aborted = true
                    reject(new Error('aborted'))
                  })
                })
              }
              return sdkState.final
            }
          }
        }
      }
    }
  }
  return { default: FakeAnthropic }
})

// ---- in-memory PostgREST --------------------------------------------------------

type Row = Record<string, any>

// Concrete keys, not an index signature: the assertions read
// `db.tables.agent_deployments` directly and noUncheckedIndexedAccess would make
// every one of those `Row[] | undefined`.
const db = vi.hoisted(() => ({
  tables: {
    agent_deployments: [] as Row[],
    credit_accounts: [] as Row[]
  },
  /** Inject a PostgREST error for one table+op, to exercise the 500 branches. */
  fail: null as null | { table: string, op: string, message: string },
  /** Answer a `head + count` select with no count at all. */
  countNull: false
}))

const tablesByName = () => db.tables as unknown as Record<string, Row[]>

vi.mock('~~/server/utils/supabaseService', () => {
  type Filter = { col: string, value: unknown }

  /** A thenable query builder covering the subset of PostgREST these routes use. */
  class Query {
    private filters: Filter[] = []
    private one: 'maybe' | null = null
    private head = false
    private counting = false

    constructor(
      private table: string,
      private op: 'select' | 'update' | 'upsert' | 'delete',
      private payload?: Row,
      private conflict?: string[]
    ) {}

    select(_cols?: string, opts?: { count?: string, head?: boolean }) {
      if (opts?.count) this.counting = true
      if (opts?.head) this.head = true
      return this
    }

    eq(col: string, value: unknown) {
      this.filters.push({ col, value })
      return this
    }

    maybeSingle() {
      this.one = 'maybe'
      return this
    }

    private rows(): Row[] {
      const tables = tablesByName()
      return tables[this.table] ?? (tables[this.table] = [])
    }

    private matches(row: Row): boolean {
      return this.filters.every((f) => row[f.col] === f.value)
    }

    private run(): { data: unknown, error: { message: string } | null, count: number | null } {
      if (db.fail && db.fail.table === this.table && db.fail.op === this.op) {
        return { data: null, error: { message: db.fail.message }, count: null }
      }
      const rows = this.rows()
      switch (this.op) {
        case 'select': {
          const hit = rows.filter((r) => this.matches(r))
          if (this.head) {
            return { data: null, error: null, count: this.counting && !db.countNull ? hit.length : null }
          }
          if (this.one === 'maybe') return { data: hit[0] ?? null, error: null, count: null }
          return { data: hit, error: null, count: this.counting ? hit.length : null }
        }
        case 'upsert': {
          const row = this.payload as Row
          const keys = this.conflict ?? []
          const found = rows.find((r) => keys.every((k) => r[k] === row[k]))
          if (found) Object.assign(found, row)
          else rows.push({ created_at: NOW, ...row })
          return { data: null, error: null, count: null }
        }
        case 'update': {
          for (const r of rows.filter((x) => this.matches(x))) Object.assign(r, this.payload)
          return { data: null, error: null, count: null }
        }
        case 'delete': {
          const hit = rows.filter((r) => this.matches(r))
          tablesByName()[this.table] = rows.filter((r) => !hit.includes(r))
          return { data: null, error: null, count: null }
        }
      }
    }

    // Awaiting the builder is what executes it, exactly like PostgREST.
    then(resolve: (v: unknown) => unknown, reject?: (e: unknown) => unknown) {
      try {
        return Promise.resolve(this.run()).then(resolve, reject)
      } catch (e) {
        return Promise.reject(e).then(resolve, reject)
      }
    }
  }

  const NOW = '2026-07-31T10:00:00.000Z'

  return {
    serviceRoleClient: () => ({
      from: (table: string) => ({
        select: (cols?: string, opts?: { count?: string, head?: boolean }) =>
          new Query(table, 'select').select(cols, opts),
        update: (payload: Row) => new Query(table, 'update', payload),
        upsert: (payload: Row, opts?: { onConflict?: string }) =>
          new Query(table, 'upsert', payload, opts?.onConflict?.split(',')),
        delete: () => new Query(table, 'delete')
      })
    })
  }
})

// ---- request plumbing -----------------------------------------------------------
// A REAL H3Event over node req/res stubs: `run.post` sets response headers, and
// `readEventEnv` reads the Cloudflare binding off `event.context`. Only readBody is
// shimmed — the genuine one would drain a request stream nothing ever wrote to.

let bodyToReturn: unknown
let lastRes: ServerResponse

function makeEvent(): H3Event {
  const req = new IncomingMessage(new Socket())
  req.method = 'POST'
  req.url = '/'
  lastRes = new ServerResponse(req)
  return createEvent(req, lastRes)
}

const header = (name: string) => lastRes.getHeader(name)
const tick = () => new Promise((r) => setTimeout(r, 0))

beforeAll(() => {
  const g = globalThis as Record<string, unknown>
  g.defineEventHandler = defineEventHandler
  g.createError = createError
  g.setHeader = setHeader
  g.readBody = vi.fn(async () => bodyToReturn)
})

type JsonHandler = (event: H3Event) => Promise<any>

let deploymentHandler: JsonHandler

beforeAll(async () => {
  deploymentHandler = (await import('~~/server/api/agents/deployment.post')).default as unknown as JsonHandler
})

beforeEach(() => {
  cfgState.runtimeConfig = { openrouterApiKey: 'sk-config-key' }
  authState.user = { sub: 'user-1' }
  bodyToReturn = undefined

  gateState.behavior = 'ok'
  gateState.cap = null
  gateState.hold = null
  gateState.opened = []
  gateState.finished = []

  sdkState.ctorArgs = undefined
  sdkState.calls = []
  sdkState.deltas = ['All quiet.']
  sdkState.final = { usage: { input_tokens: 100, output_tokens: 20 } }
  sdkState.mode = 'ok'
  sdkState.aborted = false

  for (const key of Object.keys(db.tables)) tablesByName()[key] = []
  db.fail = null
  db.countNull = false

  delete process.env.NUXT_OPENROUTER_API_KEY
  delete process.env.NUXT_OPENROUTER_API_KEY
})

/** Read a route's ReadableStream to the end (rejects if the route errors it). */
async function drain(stream: ReadableStream<Uint8Array>): Promise<string> {
  const reader = stream.getReader()
  const decoder = new TextDecoder()
  let out = ''
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    if (value) out += decoder.decode(value, { stream: true })
  }
  return out + decoder.decode()
}

/** Like `drain`, but keeps the chunk BOUNDARIES (and any partial output that
 *  arrived before an error). What the client sees arrive, in the order it arrives —
 *  a route that buffered everything and enqueued once is indistinguishable from a
 *  streaming one under `drain` alone. */
async function readChunks(
  stream: ReadableStream<Uint8Array>
): Promise<{ chunks: string[], error: unknown }> {
  const reader = stream.getReader()
  const decoder = new TextDecoder()
  const chunks: string[] = []
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      if (value) chunks.push(decoder.decode(value))
    }
  } catch (error) {
    return { chunks, error }
  }
  return { chunks, error: null }
}


// =================================================================================
// POST /api/agents/deploy
// =================================================================================

const AGENT_ID = '3f2b8c9d-1e4a-4b6c-9d0e-5a7f8b9c0d1e'
const OTHER_ID = '9a1c2d3e-4f5a-4b6c-8d9e-0f1a2b3c4d5e'

function spec(patch: Record<string, unknown> = {}) {
  return {
    agentId: AGENT_ID,
    name: 'Scout',
    instructions: 'Watch BTC.',
    model: 'claude-sonnet-5',
    cadence: '1h',
    tools: { grants: { web: false, market: true, signals: true } },
    memoryEnabled: true,
    skills: ['charting'],
    knowledge: '',
    ...patch
  }
}

/** A pre-existing deployment row, as the sweep would see it. */
function deployedRow(patch: Record<string, unknown> = {}): Row {
  return {
    id: AGENT_ID,
    user_id: 'user-1',
    snapshot: spec(),
    enabled: true,
    pause_reason: null,
    next_run_at: '2026-07-31T09:00:00.000Z',
    attempts: 3,
    manual_requested: false,
    lease_until: '2026-07-31T09:05:00.000Z',
    deployed_at: '2026-07-30T09:00:00.000Z',
    ...patch
  }
}

const rows = () => db.tables.agent_deployments
const rowFor = (id: string) => rows().find((r) => r.id === id)


// =================================================================================
// POST /api/agents/deployment
// =================================================================================

describe('POST /api/agents/deployment', () => {
  beforeEach(() => {
    rows().push(deployedRow())
  })

  it('pauses a running deployment and drops any pending run-now', async () => {
    bodyToReturn = { agentId: AGENT_ID, op: 'pause' }
    await expect(deploymentHandler(makeEvent())).resolves.toEqual({ ok: true })
    expect(rowFor(AGENT_ID)!).toMatchObject({ enabled: false, pause_reason: 'user', manual_requested: false })
  })

  it('pausing twice is a no-op, not an error', async () => {
    bodyToReturn = { agentId: AGENT_ID, op: 'pause' }
    await deploymentHandler(makeEvent())
    await expect(deploymentHandler(makeEvent())).resolves.toEqual({ ok: true })
    expect(rowFor(AGENT_ID)!).toMatchObject({ enabled: false, pause_reason: 'user' })
  })

  it('resumes with a clean slate — attempts reset, lease released, next run due', async () => {
    rowFor(AGENT_ID)!.enabled = false
    rowFor(AGENT_ID)!.pause_reason = 'credits'
    bodyToReturn = { agentId: AGENT_ID, op: 'resume' }
    await expect(deploymentHandler(makeEvent())).resolves.toEqual({ ok: true })

    const row = rowFor(AGENT_ID)!
    expect(row).toMatchObject({ enabled: true, pause_reason: null, attempts: 0, lease_until: null })
    expect(Date.parse(row.next_run_at)).toBeLessThanOrEqual(Date.now())
  })

  it('resuming a manual agent leaves it waiting for run-now', async () => {
    rowFor(AGENT_ID)!.snapshot = spec({ cadence: 'manual' })
    bodyToReturn = { agentId: AGENT_ID, op: 'resume' }
    await deploymentHandler(makeEvent())
    expect(rowFor(AGENT_ID)!).toMatchObject({ enabled: true, next_run_at: null })
  })

  it('treats an unreadable stored snapshot as manual rather than trusting it', async () => {
    // A stored row is still untrusted input: garbage must not schedule a sweep.
    rowFor(AGENT_ID)!.snapshot = { cadence: '15m', agentId: 'nope' }
    bodyToReturn = { agentId: AGENT_ID, op: 'resume' }
    await deploymentHandler(makeEvent())
    expect(rowFor(AGENT_ID)!.next_run_at).toBeNull()
  })

  it('run-now marks the row due and flags the manual request', async () => {
    bodyToReturn = { agentId: AGENT_ID, op: 'run-now' }
    await expect(deploymentHandler(makeEvent())).resolves.toEqual({ ok: true })
    const row = rowFor(AGENT_ID)!
    expect(row.manual_requested).toBe(true)
    expect(Date.parse(row.next_run_at)).toBeLessThanOrEqual(Date.now())
  })

  it('refuses run-now on a migrated deployment, pointing at the widget that replaced it', async () => {
    // The widget app runs in its place; a legacy run would spend credits on a loop
    // the user no longer sees. 409 with the widget id, and the row stays as marked.
    Object.assign(rowFor(AGENT_ID)!, { migrated_to: 'widget-1', enabled: false, pause_reason: 'migrated' })
    bodyToReturn = { agentId: AGENT_ID, op: 'run-now' }
    await expect(deploymentHandler(makeEvent())).rejects.toMatchObject({
      statusCode: 409,
      data: { reason: 'migrated', widgetId: 'widget-1' }
    })
    expect(rowFor(AGENT_ID)!).toMatchObject({ manual_requested: false, enabled: false, pause_reason: 'migrated' })
  })

  it('refuses run-now on a paused deployment', async () => {
    // Otherwise "run once" would quietly override the pause the user asked for.
    rowFor(AGENT_ID)!.enabled = false
    bodyToReturn = { agentId: AGENT_ID, op: 'run-now' }
    await expect(deploymentHandler(makeEvent())).rejects.toMatchObject({
      statusCode: 400,
      statusMessage: 'Resume this agent before running it'
    })
    expect(rowFor(AGENT_ID)!.manual_requested).toBe(false)
  })

  it('undeploys, and a second undeploy leaves the same end state', async () => {
    bodyToReturn = { agentId: AGENT_ID, op: 'undeploy' }
    await expect(deploymentHandler(makeEvent())).resolves.toEqual({ ok: true })
    expect(rows()).toHaveLength(0)

    // Repeating it cannot resurrect or corrupt anything; the row is simply gone.
    await expect(deploymentHandler(makeEvent())).rejects.toMatchObject({ statusCode: 404 })
    expect(rows()).toHaveLength(0)
  })

  it('writes to the addressed row ONLY, never the caller\'s other deployments', async () => {
    // Every mutating write here filters on the agent id alone. With a single row in
    // the table a dropped filter is invisible — and in production it would pause,
    // reschedule or DELETE the account's entire fleet from one button press.
    const untouched = {
      enabled: true,
      pause_reason: null,
      attempts: 3,
      manual_requested: false,
      next_run_at: '2026-07-31T09:00:00.000Z',
      lease_until: '2026-07-31T09:05:00.000Z'
    }

    for (const op of ['pause', 'resume', 'run-now']) {
      rows().length = 0
      rows().push(deployedRow(), deployedRow({ id: OTHER_ID }))

      bodyToReturn = { agentId: AGENT_ID, op }
      await expect(deploymentHandler(makeEvent()), op).resolves.toEqual({ ok: true })
      expect(rowFor(OTHER_ID)!, op).toMatchObject(untouched)
    }

    rows().length = 0
    rows().push(deployedRow(), deployedRow({ id: OTHER_ID }))
    bodyToReturn = { agentId: AGENT_ID, op: 'undeploy' }
    await expect(deploymentHandler(makeEvent())).resolves.toEqual({ ok: true })
    expect(rows().map((r) => r.id)).toEqual([OTHER_ID])
  })

  it('never touches another account\'s deployment', async () => {
    rows().length = 0
    rows().push(deployedRow({ id: OTHER_ID, user_id: 'user-2' }))

    for (const op of ['pause', 'resume', 'run-now', 'undeploy']) {
      bodyToReturn = { agentId: OTHER_ID, op }
      await expect(deploymentHandler(makeEvent()), op).rejects.toMatchObject({
        statusCode: 404,
        statusMessage: 'This agent is not deployed'
      })
    }
    // Untouched: still there, still running, still theirs.
    expect(rows()).toHaveLength(1)
    expect(rowFor(OTHER_ID)!).toMatchObject({ user_id: 'user-2', enabled: true, manual_requested: false })
  })

  it('404s for an agent that was never deployed', async () => {
    bodyToReturn = { agentId: OTHER_ID, op: 'pause' }
    await expect(deploymentHandler(makeEvent())).rejects.toMatchObject({ statusCode: 404 })
  })

  it('requires an agent id and a known op', async () => {
    const bad = [
      undefined,
      { op: 'pause' },
      { agentId: '   ', op: 'pause' },
      { agentId: AGENT_ID },
      { agentId: AGENT_ID, op: 'delete-everything' },
      { agentId: AGENT_ID, op: 42 },
      { agentId: 42, op: 'pause' }
    ]
    for (const body of bad) {
      bodyToReturn = body
      await expect(deploymentHandler(makeEvent()), JSON.stringify(body)).rejects.toMatchObject({ statusCode: 400 })
    }
    expect(rowFor(AGENT_ID)!).toMatchObject({ enabled: true })
  })

  it('requires a session', async () => {
    authState.user = null
    bodyToReturn = { agentId: AGENT_ID, op: 'undeploy' }
    await expect(deploymentHandler(makeEvent())).rejects.toMatchObject({ statusCode: 401 })
    expect(rows()).toHaveLength(1)
  })

  it('rejects a session with no subject claim rather than owning nothing', async () => {
    // A claimless session would resolve to an undefined owner filter — the one shape
    // that could match a row it has no business matching.
    authState.user = {}
    bodyToReturn = { agentId: AGENT_ID, op: 'undeploy' }
    await expect(deploymentHandler(makeEvent())).rejects.toMatchObject({ statusCode: 401 })
    expect(rows()).toHaveLength(1)
  })

  it('surfaces database failures per operation instead of reporting success', async () => {
    const cases: [string, 'select' | 'update' | 'delete', string][] = [
      ['pause', 'select', 'Could not read the deployment'],
      ['pause', 'update', 'Pause failed: write timeout'],
      ['resume', 'update', 'Resume failed: write timeout'],
      ['run-now', 'update', 'Run-now failed: write timeout'],
      ['undeploy', 'delete', 'Undeploy failed: write timeout']
    ]
    for (const [op, failing, message] of cases) {
      db.fail = { table: 'agent_deployments', op: failing, message: 'write timeout' }
      bodyToReturn = { agentId: AGENT_ID, op }
      await expect(deploymentHandler(makeEvent()), op).rejects.toMatchObject({
        statusCode: 500,
        statusMessage: message
      })
    }
  })
})

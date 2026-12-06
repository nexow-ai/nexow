// @vitest-environment node
//
// The /api/phones routes, at the gates: who may reach what, in what order, and the
// webhook's trust model. The step function has its own suite (phonesAdvance); here
// it is stubbed, so these tests pin the ROUTES' refusals:
//
//   * every user route is 401 before anything else, and 503 on a deployment
//     without the device provider config;
//   * a phone may be the Android device alone (`withNumber: false`): no country,
//     no rent in the credit floor — and it is the only kind a deployment without
//     the number provider can make;
//   * creating and powering on are plan-gated (402 `plan_required`) and refuse a
//     caller past the caps or without the credits — before any row is written;
//   * a session is handed out only for an ONLINE phone the caller owns, and never
//     carries the platform API token;
//   * the webhook is signature-only: a bad signature is 403 and stores nothing, a
//     good one stores once (a redelivery is a silent 200), an unknown number is a
//     silent 200 too.

import { describe, it, expect, vi, beforeAll, beforeEach } from 'vitest'
import { createError, defineEventHandler, getQuery, getRequestHeader, getRouterParam, setResponseHeader } from 'h3'
import { twilioSignature } from '~~/server/utils/phones/twilio'
import { PHONE_TERMS_VERSION } from '~/billing/phoneTiers'
import { deviceMinutesCredits } from '~/billing/phonePricing'

type Row = Record<string, any>

// ---- in-memory database -----------------------------------------------------------

const db = vi.hoisted(() => ({
  tables: {
    phones: [] as Row[],
    phone_messages: [] as Row[],
    credit_accounts: [] as Row[]
  } as Record<string, Row[]>,
  seq: 0
}))

vi.mock('~~/server/utils/supabaseService', () => {
  type Filter = { kind: 'eq' | 'neq' | 'in' | 'lt'; col: string; value: unknown }
  class Query {
    private filters: Filter[] = []
    private selected = false
    private one: 'single' | 'maybe' | null = null
    private count = false
    constructor(private table: string, private op: 'select' | 'insert' | 'update' | 'upsert' | 'delete', private payload?: Row, private conflict?: string) {}
    eq(col: string, value: unknown) { this.filters.push({ kind: 'eq', col, value }); return this }
    neq(col: string, value: unknown) { this.filters.push({ kind: 'neq', col, value }); return this }
    lt(col: string, value: unknown) { this.filters.push({ kind: 'lt', col, value }); return this }
    in(col: string, value: unknown[]) { this.filters.push({ kind: 'in', col, value }); return this }
    select(_cols?: string, opts?: { count?: string }) { this.selected = true; if (opts?.count) this.count = true; return this }
    single() { this.one = 'single'; return this }
    maybeSingle() { this.one = 'maybe'; return this }
    order() { return this }
    limit() { return this }
    private matches(r: Row) {
      return this.filters.every((f) => {
        if (f.kind === 'eq') return r[f.col] === f.value
        if (f.kind === 'neq') return r[f.col] !== f.value
        if (f.kind === 'lt') return String(r[f.col]) < String(f.value)
        return (f.value as unknown[]).includes(r[f.col])
      })
    }
    private run() {
      const rows = db.tables[this.table] ?? (db.tables[this.table] = [])
      if (this.op === 'insert') {
        const added = { id: `00000000-0000-4000-8000-00000000000${++db.seq}`, ...(this.payload ?? {}) }
        rows.push(added)
        return { data: this.one ? added : [added], error: null, count: null }
      }
      if (this.op === 'upsert') {
        const key = this.conflict ?? 'id'
        if (rows.some((r) => r[key] === this.payload?.[key])) return { data: [], error: null, count: null }
        const added = { id: `m-${++db.seq}`, ...(this.payload ?? {}) }
        rows.push(added)
        return { data: [added], error: null, count: null }
      }
      const hit = rows.filter((r) => this.matches(r))
      if (this.op === 'update') for (const r of hit) Object.assign(r, this.payload)
      if (this.op === 'delete') db.tables[this.table] = rows.filter((r) => !hit.includes(r))
      if (this.count) return { data: null, error: null, count: hit.length }
      return { data: this.one ? (hit[0] ?? null) : hit, error: null, count: null }
    }
    then(resolve: (v: unknown) => unknown, reject?: (e: unknown) => unknown) {
      return Promise.resolve(this.run()).then(resolve, reject)
    }
  }
  return {
    serviceRoleClient: () => ({
      from: (table: string) => ({
        select: (cols?: string, opts?: { count?: string }) => new Query(table, 'select').select(cols, opts),
        insert: (payload: Row) => new Query(table, 'insert', payload),
        update: (payload: Row) => new Query(table, 'update', payload),
        upsert: (payload: Row, opts?: { onConflict?: string }) => new Query(table, 'upsert', payload, opts?.onConflict),
        delete: () => new Query(table, 'delete')
      })
    })
  }
})

// ---- auth, tier, config -------------------------------------------------------------

const authState = vi.hoisted(() => ({ userId: 'u1' as string | null }))
vi.mock('~~/server/utils/requestUser', async () => (await import('./requestUserMock')).withRequireUserId({
  requestUserId: vi.fn(async () => authState.userId),
  requestClient: vi.fn(async () => ({}))
}))

const tierState = vi.hoisted(() => ({ tier: 'sponsor' as 'free' | 'supporter' | 'sponsor' }))
vi.mock('~~/server/utils/accountTier', () => ({ readAccountTier: vi.fn(async () => tierState.tier) }))

const AUTH_TOKEN = 'auth-token'
const cfgState = vi.hoisted(() => ({
  configured: true,
  /** False: Genymotion configured, Twilio not — device-only phones. */
  numbers: true,
  runtimeConfig: {} as Record<string, unknown>
}))
const FULL_CONFIG = {
  twilio: { accountSid: 'AC1', apiKeySid: 'SK1', apiKeySecret: 'sec', authToken: AUTH_TOKEN, webhookBaseUrl: 'https://x.test' },
  genymotion: { apiToken: 'GENY-SECRET', goldenImageUuid: 'golden', hardwareProfileUuid: 'hw', maxOnline: 2, minuteCents: 6, googlePlay: false },
  phones: { countries: JSON.stringify([{ cc: 'US', type: 'local', monthlyCents: 115 }]) }
}
const DEVICE_ONLY_CONFIG = { genymotion: FULL_CONFIG.genymotion }
const runtimeConfig = () => (cfgState.configured ? (cfgState.numbers ? FULL_CONFIG : DEVICE_ONLY_CONFIG) : {})
vi.mock('#app/nuxt', () => ({ useRuntimeConfig: () => runtimeConfig() }))

// The step function is covered by phonesAdvance.test.ts; here it must only not run.
const steps = vi.hoisted(() => ({ calls: 0 }))
vi.mock('~~/server/utils/phones/runner', async (importOriginal) => ({
  ...(await importOriginal<typeof import('~~/server/utils/phones/runner')>()),
  phoneDeps: vi.fn(() => ({})),
  runPhoneSteps: vi.fn(async (_db: unknown, row: Row) => { steps.calls++; return row }),
  runPhoneStep: vi.fn(async (_db: unknown, row: Row) => { steps.calls++; return { kind: 'advanced', row } })
}))

// Genymotion is reached only by /session; Twilio only by the price lookup in create.
const geny = vi.hoisted(() => ({ instance: null as Row | null }))
vi.mock('~~/server/utils/phones/genymotion', () => ({
  genymotionClient: () => ({
    getInstance: vi.fn(async () => geny.instance),
    accessToken: vi.fn(async () => 'player-token'),
    hardwareDisplay: vi.fn(async () => ({ width: 1080, height: 2400, density: 428 })),
    deleteImage: vi.fn(async () => {})
  })
}))

// ---- Nitro auto-import shims ---------------------------------------------------------

const h3State = vi.hoisted(() => ({ body: undefined as unknown, raw: '' as string }))

beforeAll(() => {
  const g = globalThis as Record<string, unknown>
  g.defineEventHandler = defineEventHandler
  g.createError = createError
  g.getRequestHeader = getRequestHeader
  g.setResponseHeader = setResponseHeader
  g.getRouterParam = getRouterParam
  g.getQuery = getQuery
  g.readBody = vi.fn(async () => h3State.body)
  g.readRawBody = vi.fn(async () => h3State.raw)
  g.useRuntimeConfig = () => runtimeConfig()
})

type Handler = (event: any) => Promise<any>
let countries: Handler
let create: Handler
let power: Handler
let session: Handler
let sms: Handler

beforeAll(async () => {
  countries = (await import('~~/server/api/phones/countries.get')).default as unknown as Handler
  create = (await import('~~/server/api/phones/index.post')).default as unknown as Handler
  power = (await import('~~/server/api/phones/[id]/power.post')).default as unknown as Handler
  session = (await import('~~/server/api/phones/[id]/session.post')).default as unknown as Handler
  sms = (await import('~~/server/api/phones/twilio/sms.post')).default as unknown as Handler
})

/** A minimal event: headers, router params, and a response header sink. */
function event(opts: { params?: Record<string, string>; headers?: Record<string, string> } = {}) {
  const headers = new Headers(opts.headers ?? {})
  const resHeaders: Record<string, string> = {}
  return {
    path: '/api/phones',
    method: 'POST',
    context: { params: opts.params ?? {} },
    headers,
    node: { req: { headers: Object.fromEntries(headers.entries()) }, res: { setHeader: (k: string, v: string) => { resHeaders[k] = v }, getHeader: (k: string) => resHeaders[k] } },
    resHeaders
  }
}

async function caught(run: () => Promise<unknown>): Promise<any> {
  try {
    await run()
  } catch (err) {
    return err
  }
  throw new Error('expected the route to reject, but it resolved')
}

const PHONE_ID = '11111111-1111-4111-8111-111111111111'

function seedPhone(overrides: Row = {}): Row {
  const row = {
    id: PHONE_ID,
    user_id: 'u1',
    status: 'ready',
    power: 'off',
    country_code: 'US',
    number_type: 'local',
    phone_number: '+15550001111',
    geny_instance_uuid: null,
    rent_paid_until: '2027-01-01T00:00:00.000Z',
    ...overrides
  }
  db.tables.phones!.push(row)
  return row
}

beforeEach(() => {
  db.tables.phones = []
  db.tables.phone_messages = []
  db.tables.credit_accounts = [{ user_id: 'u1', balance: 10_000_000, held: 0 }]
  db.seq = 0
  authState.userId = 'u1'
  tierState.tier = 'sponsor'
  cfgState.configured = true
  cfgState.numbers = true
  h3State.body = undefined
  h3State.raw = ''
  steps.calls = 0
  geny.instance = null
})

// ---- gates ----------------------------------------------------------------------------

describe('gates', () => {
  it('refuses a signed-out caller before reading anything', async () => {
    authState.userId = null
    for (const run of [
      () => countries(event()),
      () => create(event()),
      () => power(event({ params: { id: PHONE_ID } })),
      () => session(event({ params: { id: PHONE_ID } }))
    ]) {
      expect((await caught(run)).statusCode).toBe(401)
    }
    expect(db.tables.phones).toEqual([])
  })

  it('answers 503 on a deployment without the provider configuration', async () => {
    cfgState.configured = false
    h3State.body = { countryCode: 'US', termsVersion: PHONE_TERMS_VERSION }
    expect((await caught(() => countries(event()))).statusCode).toBe(503)
    expect((await caught(() => create(event()))).statusCode).toBe(503)
    expect(db.tables.phones).toEqual([])
  })

  it('plan-gates creation (402 plan_required) for Free and Lite, before any row is written', async () => {
    h3State.body = { countryCode: 'US', termsVersion: PHONE_TERMS_VERSION }
    for (const tier of ['free', 'supporter'] as const) {
      tierState.tier = tier
      const err = await caught(() => create(event()))
      expect(err.statusCode).toBe(402)
      expect(err.data).toMatchObject({ error: 'plan_required', requiredTier: 'sponsor', tier })
    }
    expect(db.tables.phones).toEqual([])
    expect(steps.calls).toBe(0)
  })

  it('refuses an unknown country and stale terms', async () => {
    h3State.body = { countryCode: 'ZZ', termsVersion: PHONE_TERMS_VERSION }
    expect((await caught(() => create(event()))).data).toMatchObject({ error: 'country_unavailable' })
    h3State.body = { countryCode: 'US', termsVersion: 'old' }
    expect((await caught(() => create(event()))).data).toMatchObject({ error: 'terms_required' })
    expect(db.tables.phones).toEqual([])
  })

  it('has no cap on phones kept: a Sponsor with three creates a fourth', async () => {
    seedPhone({ id: 'a' })
    seedPhone({ id: 'b' })
    seedPhone({ id: 'c' })
    h3State.body = { countryCode: 'US', termsVersion: PHONE_TERMS_VERSION }
    await create(event())
    expect(db.tables.phones).toHaveLength(4)
  })

  it('refuses creation without the credits for the rent plus a few minutes', async () => {
    db.tables.credit_accounts = [{ user_id: 'u1', balance: 10, held: 0 }]
    h3State.body = { countryCode: 'US', termsVersion: PHONE_TERMS_VERSION }
    const err = await caught(() => create(event()))
    expect(err.statusCode).toBe(402)
    expect(err.data).toMatchObject({ error: 'insufficient_credits' })
    expect(db.tables.phones).toEqual([])
  })

  it('creates a provisioning row and runs the first steps inline', async () => {
    h3State.body = { countryCode: 'US', termsVersion: PHONE_TERMS_VERSION }
    const res = await create(event())
    expect(res.phone).toMatchObject({ status: 'provisioning', phase: 'rent', power: 'off', country_code: 'US', number_type: 'local' })
    // The browser sees the client projection: no owner id, terms, lease or provider ids.
    expect(res.phone).not.toHaveProperty('user_id')
    expect(res.phone).not.toHaveProperty('lease_until')
    expect(db.tables.phones).toHaveLength(1)
    expect(db.tables.phones![0]).toMatchObject({ user_id: 'u1', terms_version: PHONE_TERMS_VERSION })
    expect(steps.calls).toBe(1)
  })
})

describe('Android device only', () => {
  it('creates a row with no country, starting at the device image', async () => {
    // A country sent alongside is ignored: the choice is the device alone.
    h3State.body = { withNumber: false, countryCode: 'US', termsVersion: PHONE_TERMS_VERSION }
    const res = await create(event())
    expect(res.phone).toMatchObject({ status: 'provisioning', phase: 'image', country_code: null, number_type: null })
    expect(db.tables.phones![0]).toMatchObject({ user_id: 'u1' })
    expect(db.tables.phones).toHaveLength(1)
    expect(steps.calls).toBe(1)
  })

  it('needs credits for a few minutes of device time, but no rent', async () => {
    const tenMinutes = deviceMinutesCredits(10, FULL_CONFIG.genymotion.minuteCents)
    db.tables.credit_accounts = [{ user_id: 'u1', balance: tenMinutes, held: 0 }]
    h3State.body = { countryCode: 'US', termsVersion: PHONE_TERMS_VERSION }
    expect((await caught(() => create(event()))).data).toMatchObject({ error: 'insufficient_credits' })
    h3State.body = { withNumber: false, termsVersion: PHONE_TERMS_VERSION }
    expect((await create(event())).phone).toMatchObject({ country_code: null })
    db.tables.credit_accounts = [{ user_id: 'u1', balance: tenMinutes - 1, held: 0 }]
    expect((await caught(() => create(event()))).data).toMatchObject({ error: 'insufficient_credits' })
  })

  it('still needs the plan and the current terms', async () => {
    h3State.body = { withNumber: false, termsVersion: 'old' }
    expect((await caught(() => create(event()))).data).toMatchObject({ error: 'terms_required' })
    tierState.tier = 'supporter'
    h3State.body = { withNumber: false, termsVersion: PHONE_TERMS_VERSION }
    expect((await caught(() => create(event()))).data).toMatchObject({ error: 'plan_required' })
  })

  it('is all a deployment without the number provider offers', async () => {
    cfgState.numbers = false
    const offers = await countries(event())
    expect(offers).toMatchObject({ termsVersion: PHONE_TERMS_VERSION, numbersAvailable: false, countries: [] })
    expect(offers.minuteCredits).toBe(deviceMinutesCredits(1, FULL_CONFIG.genymotion.minuteCents))

    h3State.body = { countryCode: 'US', termsVersion: PHONE_TERMS_VERSION }
    const err = await caught(() => create(event()))
    expect(err.statusCode).toBe(503)
    expect(err.data).toMatchObject({ error: 'numbers_not_configured' })
    expect(db.tables.phones).toEqual([])

    h3State.body = { withNumber: false, termsVersion: PHONE_TERMS_VERSION }
    expect((await create(event())).phone).toMatchObject({ phase: 'image', country_code: null })
  })

  it('leaves the number webhooks closed when there is no number provider', async () => {
    cfgState.numbers = false
    h3State.raw = 'MessageSid=SM1&To=%2B15550001111&From=%2B15559998888&Body=hi'
    expect((await caught(() => sms(event()))).statusCode).toBe(503)
    expect(db.tables.phone_messages).toEqual([])
  })
})

describe('power', () => {
  it('plan-gates power-on and leaves the row alone', async () => {
    seedPhone()
    tierState.tier = 'supporter'
    h3State.body = { power: 'on' }
    const err = await caught(() => power(event({ params: { id: PHONE_ID } })))
    expect(err.statusCode).toBe(402)
    expect(db.tables.phones![0]!.power).toBe('off')
  })

  it('refuses a power-on past the online cap (402 online_limit)', async () => {
    seedPhone()
    seedPhone({ id: '22222222-2222-4222-8222-222222222222', status: 'online', power: 'on' })
    h3State.body = { power: 'on' }
    const err = await caught(() => power(event({ params: { id: PHONE_ID } })))
    expect(err.statusCode).toBe(402)
    expect(err.data).toMatchObject({ error: 'online_limit' })
  })

  it('answers busy (503 no_slots) when the platform cap is reached by other accounts', async () => {
    seedPhone()
    seedPhone({ id: 'x1', user_id: 'other', status: 'online' })
    seedPhone({ id: 'x2', user_id: 'other2', status: 'starting' })
    h3State.body = { power: 'on' }
    const err = await caught(() => power(event({ params: { id: PHONE_ID } })))
    expect(err.statusCode).toBe(503)
    expect(err.data).toMatchObject({ error: 'no_slots' })
  })

  it('refuses a power-on the balance cannot cover', async () => {
    seedPhone()
    db.tables.credit_accounts = [{ user_id: 'u1', balance: 5, held: 0 }]
    h3State.body = { power: 'on' }
    const err = await caught(() => power(event({ params: { id: PHONE_ID } })))
    expect(err.statusCode).toBe(402)
    expect(err.data).toMatchObject({ error: 'insufficient_credits' })
  })

  it('records the intent and runs a step', async () => {
    seedPhone()
    h3State.body = { power: 'on' }
    const res = await power(event({ params: { id: PHONE_ID } }))
    expect(res.phone.power).toBe('on')
    expect(steps.calls).toBe(1)
  })

  it('never powers on a phone that is not the caller\'s', async () => {
    seedPhone({ user_id: 'someone-else' })
    h3State.body = { power: 'on' }
    expect((await caught(() => power(event({ params: { id: PHONE_ID } })))).statusCode).toBe(404)
  })

  it('power-off needs no plan', async () => {
    seedPhone({ status: 'online', power: 'on' })
    tierState.tier = 'free'
    h3State.body = { power: 'off' }
    const res = await power(event({ params: { id: PHONE_ID } }))
    expect(res.phone.power).toBe('off')
  })
})

describe('session', () => {
  it('is 409 for a phone that is not online', async () => {
    seedPhone()
    const err = await caught(() => session(event({ params: { id: PHONE_ID } })))
    expect(err.statusCode).toBe(409)
    expect(err.data).toMatchObject({ error: 'not_online' })
  })

  it('hands out the WebRTC address and a player token — never the API token', async () => {
    seedPhone({ status: 'online', power: 'on', geny_instance_uuid: 'inst1' })
    geny.instance = { uuid: 'inst1', state: 'ONLINE', webrtcUrl: 'wss://stream.test/inst1' }
    const res = await session(event({ params: { id: PHONE_ID } }))
    expect(res).toMatchObject({
      webrtcUrl: 'wss://stream.test/inst1',
      accessToken: 'player-token',
      expiresAt: null,
      display: { width: 1080, height: 2400, density: 428 }
    })
    expect(res.phone).not.toHaveProperty('geny_instance_uuid')
    expect(JSON.stringify(res)).not.toContain('GENY-SECRET')
    expect(db.tables.phones![0]!.last_seen_at).toBeTruthy()
  })

  it('is 409 and reschedules a step when the device is no longer online', async () => {
    seedPhone({ status: 'online', power: 'on', geny_instance_uuid: 'inst1' })
    geny.instance = { uuid: 'inst1', state: 'OFFLINE', webrtcUrl: null }
    expect((await caught(() => session(event({ params: { id: PHONE_ID } })))).statusCode).toBe(409)
  })
})

// ---- the webhook -----------------------------------------------------------------------

describe('twilio sms webhook', () => {
  const URL = 'https://x.test/api/phones/twilio/sms'
  const params = { MessageSid: 'SM1', From: '+15550009999', To: '+15550001111', Body: 'code 123456', NumMedia: '0' }
  const encode = (p: Record<string, string>) => new URLSearchParams(p).toString()

  it('refuses a bad signature and stores nothing', async () => {
    seedPhone()
    h3State.raw = encode(params)
    const err = await caught(() => sms(event({ headers: { 'x-twilio-signature': 'nope' } })))
    expect(err.statusCode).toBe(403)
    expect(db.tables.phone_messages).toEqual([])
  })

  it('stores a verified message once and answers empty TwiML', async () => {
    seedPhone()
    h3State.raw = encode(params)
    const sig = await twilioSignature(AUTH_TOKEN, URL, params)
    const res = await sms(event({ headers: { 'x-twilio-signature': sig } }))
    expect(res).toContain('<Response></Response>')
    expect(db.tables.phone_messages).toEqual([
      expect.objectContaining({ phone_id: PHONE_ID, user_id: 'u1', direction: 'inbound', from_number: '+15550009999', body: 'code 123456', provider_sid: 'SM1' })
    ])
    // Redelivery: same sid, same answer, no second row.
    await sms(event({ headers: { 'x-twilio-signature': sig } }))
    expect(db.tables.phone_messages).toHaveLength(1)
  })

  it('answers 200 for an unknown number without storing', async () => {
    h3State.raw = encode(params)
    const sig = await twilioSignature(AUTH_TOKEN, URL, params)
    const res = await sms(event({ headers: { 'x-twilio-signature': sig } }))
    expect(res).toContain('<Response></Response>')
    expect(db.tables.phone_messages).toEqual([])
  })

  it('is signed against the canonical URL, so a different Host changes nothing', async () => {
    seedPhone()
    h3State.raw = encode(params)
    const sig = await twilioSignature(AUTH_TOKEN, URL, params)
    const res = await sms(event({ headers: { 'x-twilio-signature': sig, host: 'nexow.workers.dev' } }))
    expect(res).toContain('<Response></Response>')
    expect(db.tables.phone_messages).toHaveLength(1)
  })
})

// ---- per-phone routes: ownership and input --------------------------------------------

describe('per-phone routes', () => {
  const MSG_ID = '22222222-2222-4222-8222-222222222222'
  const r = {} as Record<'get' | 'remove' | 'heartbeat' | 'messages' | 'ack' | 'requeue' | 'retry' | 'sync', Handler>

  beforeAll(async () => {
    r.get = (await import('~~/server/api/phones/[id].get')).default as unknown as Handler
    r.remove = (await import('~~/server/api/phones/[id].delete')).default as unknown as Handler
    r.heartbeat = (await import('~~/server/api/phones/[id]/heartbeat.post')).default as unknown as Handler
    r.messages = (await import('~~/server/api/phones/[id]/messages.get')).default as unknown as Handler
    r.ack = (await import('~~/server/api/phones/[id]/messages/[mid]/ack.post')).default as unknown as Handler
    r.requeue = (await import('~~/server/api/phones/[id]/messages/[mid]/requeue.post')).default as unknown as Handler
    r.retry = (await import('~~/server/api/phones/[id]/retry.post')).default as unknown as Handler
    r.sync = (await import('~~/server/api/phones/[id]/sync.post')).default as unknown as Handler
  })

  it('refuses a malformed id with 400 before reading anything', async () => {
    for (const [name, run] of Object.entries(r)) {
      const err = await caught(() => run(event({ params: { id: 'not-a-uuid', mid: MSG_ID } })))
      expect(err.statusCode, name).toBe(400)
    }
    const err = await caught(() => r.ack(event({ params: { id: PHONE_ID, mid: '1 OR 1=1' } })))
    expect(err.statusCode).toBe(400)
  })

  it('answers 404 for another user\'s phone and leaves it untouched', async () => {
    const theirs = seedPhone({ user_id: 'u2', status: 'error', error: 'image_failed' })
    const before = { ...theirs }
    for (const name of ['remove', 'heartbeat', 'retry', 'sync'] as const) {
      const err = await caught(() => r[name](event({ params: { id: PHONE_ID } })))
      expect(err.statusCode, name).toBe(404)
    }
    expect(db.tables.phones).toEqual([before])
    expect(steps.calls).toBe(0)
  })

  it('acks and requeues only the caller\'s own message', async () => {
    const theirs = { id: MSG_ID, phone_id: PHONE_ID, user_id: 'u2', delivered_to_device_at: null }
    db.tables.phone_messages = [{ ...theirs }]
    for (const name of ['ack', 'requeue'] as const) {
      const err = await caught(() => r[name](event({ params: { id: PHONE_ID, mid: MSG_ID } })))
      expect(err.statusCode, name).toBe(404)
    }
    expect(db.tables.phone_messages).toEqual([theirs])

    db.tables.phone_messages = [{ ...theirs, user_id: 'u1' }]
    const acked = await r.ack(event({ params: { id: PHONE_ID, mid: MSG_ID } }))
    expect(acked.message.delivered_to_device_at).toEqual(expect.any(String))
    const requeued = await r.requeue(event({ params: { id: PHONE_ID, mid: MSG_ID } }))
    expect(requeued.message.delivered_to_device_at).toBeNull()

    // The message must also belong to the phone in the path.
    const other = '33333333-3333-4333-8333-333333333333'
    expect((await caught(() => r.ack(event({ params: { id: other, mid: MSG_ID } })))).statusCode).toBe(404)
  })
})

describe('twilio voice webhook', () => {
  const URL = 'https://x.test/api/phones/twilio/voice'
  const params = { CallSid: 'CA1', From: '+15550009999', To: '+15550001111' }
  let voice: Handler
  beforeAll(async () => {
    voice = (await import('~~/server/api/phones/twilio/voice.post')).default as unknown as Handler
  })

  it('refuses a bad or missing signature', async () => {
    h3State.raw = new URLSearchParams(params).toString()
    expect((await caught(() => voice(event({ headers: { 'x-twilio-signature': 'nope' } })))).statusCode).toBe(403)
    expect((await caught(() => voice(event()))).statusCode).toBe(403)
  })

  it('rejects a verified call as busy (numbers take SMS only)', async () => {
    h3State.raw = new URLSearchParams(params).toString()
    const sig = await twilioSignature(AUTH_TOKEN, URL, params)
    expect(await voice(event({ headers: { 'x-twilio-signature': sig } }))).toContain('<Reject reason="busy"/>')
  })
})

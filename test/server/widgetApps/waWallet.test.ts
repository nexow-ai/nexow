// @vitest-environment node
//
// `_wa/wallet/intent` + `_wa/wallet/verify`: the intent row fixes recipient and
// amount BEFORE the payer signs; verify compares the chain (mocked here) against
// that row, never against the client's claim. One signature settles one intent —
// a second intent presenting it is 'replay' and is recorded as such.

import { describe, it, expect, vi, beforeEach } from 'vitest'
import { makeFakeDb, rowsIn } from './fakeAppDb'
import { DEPLOYMENT_ID, MEMBER, deploymentRow, installSigningKey, makeWaEvent, manifest, mintToken } from './waHarness'

const fake = vi.hoisted(() => ({ db: null as unknown as ReturnType<typeof import('./fakeAppDb').makeFakeDb> }))
vi.mock('#supabase/server', () => ({ serverSupabaseServiceRole: () => fake.db.client }))

const chain = vi.hoisted(() => ({
  verdict: { ok: true, amountPaid: '2500000', slot: 123 } as unknown,
  throws: null as Error | null,
  calls: [] as unknown[]
}))
vi.mock('~~/server/utils/solana', () => ({
  solanaSettings: () => ({ cluster: 'devnet', rpcUrl: 'https://rpc.test', usdcMint: 'MINT' }),
  verifyUsdcPayment: vi.fn(async (_settings: unknown, input: unknown) => {
    chain.calls.push(input)
    if (chain.throws) throw chain.throws
    return chain.verdict
  })
}))

// The payment.verified event runs a second invocation of the backend; capture it
// instead of running an engine.
const events = vi.hoisted(() => ({ invoked: [] as Array<Record<string, unknown>>, runs: [] as Array<Record<string, unknown>> }))
vi.mock('~~/server/utils/widgetApps/deployments', async (importOriginal) => ({
  ...(await importOriginal<typeof import('~~/server/utils/widgetApps/deployments')>()),
  invokeDeployment: vi.fn(async (i: Record<string, unknown>) => {
    events.invoked.push(i)
    return { envelope: { ok: true, result: null, logs: [], usage: { waCalls: 0, wallMs: 1 } }, durationMs: 1, token: {} }
  }),
  recordRun: vi.fn(async (_s: unknown, run: Record<string, unknown>) => { events.runs.push(run) })
}))

let body: unknown = {}
vi.mock('h3', async (importOriginal) => ({
  ...(await importOriginal<typeof import('h3')>()),
  readRawBody: vi.fn(async () => JSON.stringify(body))
}))

const intentRoute = (await import('~~/server/routes/_wa/wallet/intent.post')).default as unknown as (e: unknown) => Promise<any>
const verifyRoute = (await import('~~/server/routes/_wa/wallet/verify.post')).default as unknown as (e: unknown) => Promise<any>

const RECEIVE = '7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU'
const OTHER = 'DRpbCBMxVnDK7maPM5tGv6MvB3v1sRMC86PZ8okm21hy'
const SIG = '5'.repeat(88)
const SIG2 = '4'.repeat(88)

async function intent(i: unknown) {
  body = { intent: i }
  const { event, res } = makeWaEvent(await mintToken())
  return { envelope: await intentRoute(event), status: res.statusCode }
}
async function verify(proof: unknown) {
  body = { proof }
  const { event, res } = makeWaEvent(await mintToken())
  return { envelope: await verifyRoute(event), status: res.statusCode }
}

beforeEach(() => {
  fake.db = makeFakeDb(['widget_app_deployments', 'widget_app_payments'])
  rowsIn(fake.db, 'widget_app_deployments').push(deploymentRow())
  installSigningKey()
  chain.verdict = { ok: true, amountPaid: '2500000', slot: 123 }
  chain.throws = null
  chain.calls = []
  events.invoked = []
  events.runs = []
})

describe('_wa/wallet/intent', () => {
  it('inserts a pending row: manifest recipient, base units, the caller as payer, and spells the memo', async () => {
    const r = await intent({ amountUsdc: 2.5 })
    expect(r.status).toBe(200)
    const row = rowsIn(fake.db, 'widget_app_payments')[0]!
    expect(row).toEqual({ id: expect.any(String), deployment_id: DEPLOYMENT_ID, payer_id: MEMBER, to_wallet: RECEIVE, amount_base: 2_500_000, status: 'pending' })
    expect(r.envelope).toEqual({ ok: true, result: { paymentId: row.id, to: RECEIVE, amountUsdc: 2.5, memo: `nexow:${row.id}` } })
  })

  it('honours a well-formed `to` override and an explicit payerId; refuses junk', async () => {
    const r = await intent({ amountUsdc: 1, to: OTHER, payerId: MEMBER })
    expect(r.envelope.result.to).toBe(OTHER)
    expect((await intent({ amountUsdc: 1, to: 'not-an-address' })).envelope.error.code).toBe('badRequest')
    expect((await intent({ amountUsdc: 0 })).envelope.error.code).toBe('badRequest')
    expect((await intent({ amountUsdc: 1e9 })).envelope.error.code).toBe('badRequest')
    expect((await intent({ amountUsdc: 1, payerId: 'nope' })).envelope.error.code).toBe('badRequest')
    expect(rowsIn(fake.db, 'widget_app_payments')).toHaveLength(1)
  })
})

describe('payment.verified event', () => {
  function declare(events: string[]) {
    rowsIn(fake.db, 'widget_app_deployments').splice(0, 1, deploymentRow({ manifest: manifest({ events }) }))
  }

  it('fires once, on the transition, with the payer as the caller and the payment as input', async () => {
    declare(['payment.verified'])
    body = { intent: { amountUsdc: 2.5 } }
    const made = makeWaEvent(await mintToken())
    const id = (await (await import('~~/server/routes/_wa/wallet/intent.post')).default(made.event as never) as any).result.paymentId as string
    expect((await verify({ paymentId: id, signature: SIG })).envelope.result).toEqual({ status: 'verified', slot: 123 })
    await vi.waitFor(() => expect(events.runs).toHaveLength(1))
    expect(events.invoked).toHaveLength(1)
    const call = events.invoked[0]!
    expect(call).toMatchObject({ kind: 'event', name: 'payment.verified', trigger: 'event' })
    expect((call.input as Record<string, unknown>).paymentId).toBe(id)
    expect((call.input as Record<string, unknown>).signature).toBe(SIG)
    expect((call.budget as Record<string, unknown>).depth).toBe(1)
    expect(events.runs[0]).toMatchObject({ trigger: 'event', name: 'payment.verified', status: 'ok' })
    // Re-verifying the same proof is idempotent and fires nothing new.
    await verify({ paymentId: id, signature: SIG })
    await new Promise((r) => setTimeout(r, 10))
    expect(events.invoked).toHaveLength(1)
  })

  it('fires nothing when the manifest does not declare it, nor for a rejection', async () => {
    declare([])
    const a = (await intent({ amountUsdc: 2.5 })).envelope.result.paymentId as string
    await verify({ paymentId: a, signature: SIG })
    declare(['payment.verified'])
    chain.verdict = { ok: false, reason: 'memoMismatch' }
    const b = (await intent({ amountUsdc: 2.5 })).envelope.result.paymentId as string
    expect((await verify({ paymentId: b, signature: SIG2 })).envelope.result).toEqual({ status: 'rejected', reason: 'memoMismatch' })
    await new Promise((r) => setTimeout(r, 10))
    expect(events.invoked).toHaveLength(0)
  })
})

describe('_wa/wallet/verify', () => {
  async function pendingIntent(): Promise<string> {
    return (await intent({ amountUsdc: 2.5 })).envelope.result.paymentId as string
  }

  it('success: asks the chain for THIS intent (memo = paymentId, seller = to_wallet, amount from the row) and marks it verified', async () => {
    const id = await pendingIntent()
    const r = await verify({ paymentId: id, signature: SIG })
    expect(r.envelope).toEqual({ ok: true, result: { status: 'verified', slot: 123 } })
    expect(chain.calls).toEqual([{ signature: SIG, orderId: id, sellerWallet: RECEIVE, amount: '2.500000' }])
    const row = rowsIn(fake.db, 'widget_app_payments')[0]!
    expect(row.status).toBe('verified')
    expect(row.signature).toBe(SIG)
    expect(row.slot).toBe(123)
    expect(row.verified_at).toEqual(expect.any(String))
    // Re-presenting the same proof is idempotent; another signature is refused.
    expect((await verify({ paymentId: id, signature: SIG })).envelope.result).toEqual({ status: 'verified', slot: 123 })
    expect((await verify({ paymentId: id, signature: SIG2 })).envelope.result).toEqual({ status: 'rejected', reason: 'alreadyVerified' })
    expect(chain.calls).toHaveLength(1)
  })

  it('replay: a signature that settled another intent is rejected without a chain call and recorded', async () => {
    const first = await pendingIntent()
    await verify({ paymentId: first, signature: SIG })
    const second = await pendingIntent()
    const r = await verify({ paymentId: second, signature: SIG })
    expect(r.envelope.result).toEqual({ status: 'rejected', reason: 'replay' })
    expect(chain.calls).toHaveLength(1)
    const row = rowsIn(fake.db, 'widget_app_payments').find((p) => p.id === second)!
    expect(row.status).toBe('rejected')
    expect(row.reason).toBe('replay')
    expect((await verify({ paymentId: second, signature: SIG })).envelope.result).toEqual({ status: 'rejected', reason: 'replay' })
  })

  it('rejected: the chain\'s reason is recorded on the row', async () => {
    chain.verdict = { ok: false, reason: 'underpaid' }
    const id = await pendingIntent()
    expect((await verify({ paymentId: id, signature: SIG })).envelope.result).toEqual({ status: 'rejected', reason: 'underpaid' })
    expect(rowsIn(fake.db, 'widget_app_payments')[0]!.status).toBe('rejected')
    expect(rowsIn(fake.db, 'widget_app_payments')[0]!.reason).toBe('underpaid')
  })

  it('a chain lookup failure leaves the intent pending so the backend can retry', async () => {
    chain.throws = new Error('rpc down')
    const id = await pendingIntent()
    const r = await verify({ paymentId: id, signature: SIG })
    expect(r.envelope.result.status).toBe('pending')
    expect(rowsIn(fake.db, 'widget_app_payments')[0]!.status).toBe('pending')
  })

  it('an intent of another deployment, or malformed input, is refused', async () => {
    const id = await pendingIntent()
    rowsIn(fake.db, 'widget_app_payments')[0]!.deployment_id = 'other-deployment'
    expect((await verify({ paymentId: id, signature: SIG })).envelope.error.code).toBe('notFound')
    expect((await verify({ paymentId: '', signature: SIG })).envelope.error.code).toBe('badRequest')
    expect((await verify({ paymentId: id, signature: 'short' })).envelope.error.code).toBe('badRequest')
    expect(chain.calls).toHaveLength(0)
  })
})

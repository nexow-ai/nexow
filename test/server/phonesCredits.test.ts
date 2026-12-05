// @vitest-environment node
//
// chargeFlatCredits / refundFlatCredits (server/utils/billing/credits.ts): the
// non-token path phones bill through. The RPCs are faked at the seam; what is
// pinned is the protocol — reserve with the caller's key, record what was
// granted, settle, and report a short account honestly rather than charging it
// anyway or failing the step.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

vi.mock('~~/server/utils/requestUser', async () => (await import('./requestUserMock')).withRequireUserId({ requestUserId: vi.fn() }))
vi.mock('~~/server/utils/supabaseService', () => ({ serviceRoleClient: () => ({}) }))

import { chargeFlatCredits, holdFlatCredits, refundFlatCredits, settleFlatHold, type FlatChargeInput } from '~~/server/utils/billing/credits'

type RpcCall = { fn: string; args: Record<string, unknown> }
let calls: RpcCall[]
let grant: number | null
let reserveError: { message: string } | null

const db = {
  rpc: vi.fn(async (fn: string, args: Record<string, unknown>) => {
    calls.push({ fn, args })
    if (fn === 'reserve_credits') {
      if (reserveError) return { data: null, error: reserveError }
      if (grant === null || grant <= 0) return { data: [{ hold_id: null, granted: 0 }], error: null }
      return { data: [{ hold_id: 'hold-1', granted: grant }], error: null }
    }
    return { data: null, error: null }
  })
} as any

const input: FlatChargeInput = {
  credits: 4000,
  min: 1,
  kind: 'phone',
  model: 'genymotion-android',
  label: 'Phone +1 · 1 min',
  route: 'test',
  idempotencyKey: 'phone:p1:on:2026-10-19T10:00:00.000Z',
  usage: { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 }
}

beforeEach(() => {
  calls = []
  grant = 4000
  reserveError = null
  delete process.env.NEXOW_CREDIT_GATE
})

afterEach(() => {
  delete process.env.NEXOW_CREDIT_GATE
})

describe('chargeFlatCredits', () => {
  it('reserves under the caller key, records the grant and settles', async () => {
    const result = await chargeFlatCredits(db, 'u1', input)
    expect(result).toEqual({ charged: 4000, granted: 4000, insufficient: false })
    expect(calls.map((c) => c.fn)).toEqual(['reserve_credits', 'record_pending', 'settle_credits'])
    expect(calls[0]!.args).toMatchObject({ p_user_id: 'u1', p_estimate: 4000, p_min: 1, p_idempotency_key: input.idempotencyKey, p_route: 'test' })
    expect(calls[1]!.args).toMatchObject({ p_hold_id: 'hold-1', p_actual: 4000, p_kind: 'phone', p_model: 'genymotion-android' })
    expect(calls[2]!.args).toEqual({ p_hold_id: 'hold-1' })
  })

  it('takes what a short account can pay and says so', async () => {
    grant = 1500
    const result = await chargeFlatCredits(db, 'u1', input)
    expect(result).toEqual({ charged: 1500, granted: 1500, insufficient: true })
    expect(calls[1]!.args).toMatchObject({ p_actual: 1500 })
  })

  it('charges nothing and reports insufficient when no hold can be opened', async () => {
    grant = 0
    const result = await chargeFlatCredits(db, 'u1', input)
    expect(result).toEqual({ charged: 0, granted: 0, insufficient: true })
    expect(calls.map((c) => c.fn)).toEqual(['reserve_credits'])
  })

  it('makes an all-or-nothing charge by passing min = credits', async () => {
    await chargeFlatCredits(db, 'u1', { ...input, min: 4000 })
    expect(calls[0]!.args).toMatchObject({ p_min: 4000 })
  })

  it('fails closed when the ledger is unreachable', async () => {
    reserveError = { message: 'connection refused' }
    await expect(chargeFlatCredits(db, 'u1', input)).rejects.toThrow(/unavailable/i)
  })

  it('does nothing for a zero charge', async () => {
    expect(await chargeFlatCredits(db, 'u1', { ...input, credits: 0 })).toEqual({ charged: 0, granted: 0, insufficient: false })
    expect(calls).toEqual([])
  })

  it('honours the NEXOW_CREDIT_GATE=0 off-switch', async () => {
    process.env.NEXOW_CREDIT_GATE = '0'
    expect(await chargeFlatCredits(db, 'u1', input)).toEqual({ charged: 0, granted: 4000, insufficient: false })
    expect(calls).toEqual([])
  })
})

// A hold whose real price is only known later (a video renders for minutes): reserve
// now, settle at the actual price — clamped to what was held — or release on zero.
describe('holdFlatCredits / settleFlatHold', () => {
  it('reserves under the caller key without settling, clamping the TTL to the hold bounds', async () => {
    const hold = await holdFlatCredits(db, 'u1', input, 10)
    expect(hold).toEqual({ holdId: 'hold-1', granted: 4000 })
    expect(calls.map((c) => c.fn)).toEqual(['reserve_credits'])
    const short = calls[0]!.args.p_ttl_seconds as number
    await holdFlatCredits(db, 'u1', input, 10_000_000)
    const long = calls[1]!.args.p_ttl_seconds as number
    expect(short).toBeGreaterThan(10)
    expect(long).toBeLessThan(10_000_000)
    expect(long).toBeGreaterThanOrEqual(short)
  })

  it('returns null when the account cannot pay', async () => {
    grant = 0
    expect(await holdFlatCredits(db, 'u1', input)).toBeNull()
  })

  it('settles the actual price, never more than was held', async () => {
    await settleFlatHold(db, { holdId: 'hold-1', granted: 4000 }, 9000, input)
    expect(calls.map((c) => c.fn)).toEqual(['record_pending', 'settle_credits'])
    expect(calls[0]!.args).toMatchObject({ p_hold_id: 'hold-1', p_actual: 4000, p_kind: 'phone' })
  })

  it('releases the hold on a zero charge', async () => {
    await settleFlatHold(db, { holdId: 'hold-1', granted: 4000 }, 0, input)
    expect(calls).toEqual([{ fn: 'release_hold', args: { p_hold_id: 'hold-1' } }])
  })

  it('keeps a failed settle off the caller (the sweep reconciles the hold)', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    db.rpc.mockRejectedValueOnce(new Error('ledger down'))
    await expect(settleFlatHold(db, { holdId: 'hold-1', granted: 4000 }, 100, input)).resolves.toBeUndefined()
    expect(error).toHaveBeenCalled()
    error.mockRestore()
  })

  it('is a no-op placeholder with metering off', async () => {
    process.env.NEXOW_CREDIT_GATE = '0'
    const hold = await holdFlatCredits(db, 'u1', input)
    expect(hold).toEqual({ holdId: 'ungated', granted: 4000 })
    await settleFlatHold(db, hold!, 4000, input)
    expect(calls).toEqual([])
  })
})

describe('refundFlatCredits', () => {
  it('grants a refund lot under the caller key', async () => {
    await refundFlatCredits(db, 'u1', { credits: 700, idempotencyKey: 'phone:p1:rent:first:refund', label: 'Phone number rent refund' })
    expect(calls).toEqual([
      { fn: 'grant_credits', args: expect.objectContaining({ p_user_id: 'u1', p_amount: 700, p_source: 'refund', p_idempotency_key: 'phone:p1:rent:first:refund' }) }
    ])
  })

  it('skips a zero refund', async () => {
    await refundFlatCredits(db, 'u1', { credits: 0, idempotencyKey: 'k', label: 'x' })
    expect(calls).toEqual([])
  })
})

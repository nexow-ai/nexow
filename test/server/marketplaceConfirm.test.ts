// @vitest-environment node
//
// `server/api/marketplace/confirm.post.ts` — where a buyer's claim ("I sent signature
// X for order Y") becomes an order marked paid, which is what
// marketplace_has_asset_access reads and therefore what releases the asset payload.
//
// The chain verification itself lives in server/utils/solana (covered by
// test/server/solanaVerify.test.ts); it is mocked here so each verdict — confirmed,
// not-yet-on-chain, underpaid, wrong recipient — can be played against the route.
// What this file protects is everything the route decides AROUND that verdict:
//
//   * the amount and the payee are read from the SERVER's order row. The client sends
//     only an order id and a signature, so a buyer cannot name their own price or
//     redirect the payment;
//   * an order belonging to someone else is refused (403) — the service role bypasses
//     RLS, so that check is the authorization;
//   * poll-safety: "not on chain yet" is `pending` and settles nothing, an already-paid
//     order returns paid WITHOUT re-reading the chain, and a lost settle race still
//     answers paid;
//   * replay: the unique index on tx_signature (23505) becomes `signatureUsed`, so one
//     transfer can never pay for a second asset;
//   * an `expired` order still settles once the money is genuinely on the chain —
//     refusing because a one-hour window lapsed mid-payment would be taking it for
//     nothing.

import { describe, it, expect, vi, beforeAll, beforeEach } from 'vitest'
import { createError, defineEventHandler } from 'h3'

type Row = Record<string, any>

const authState = vi.hoisted(() => ({ user: { sub: 'buyer-1' } as { sub?: string } | null }))
const db = vi.hoisted(() => ({
  orders: [] as Row[],
  /** The order's payout legs (0111): the seller's remainder plus any upstream
   *  royalties. Read back server-side so the verifier checks every recipient — a
   *  buyer who could describe their own split could cancel a royalty by omitting it. */
  payouts: [] as Row[],
  readError: false,
  /** A failed payout read must NOT settle: verifying against the seller alone would
   *  silently wave through a payment that skipped the royalties. */
  payoutReadError: false,
  /** PostgREST error the settle UPDATE should answer with, if any. */
  settleError: null as { code?: string, message: string } | null,
  /** Simulate another poll winning the race: the UPDATE matches nothing. */
  settleMissesRace: false
}))

const verify = vi.hoisted(() => ({
  fn: vi.fn(async (..._args: any[]) => ({ ok: true }) as any)
}))

vi.mock('#supabase/server', () => ({
  serverSupabaseUser: vi.fn(async () => authState.user)
}))

const chain = vi.hoisted(() => ({ cluster: 'mainnet-beta' as 'mainnet-beta' | 'devnet' }))

vi.mock('~~/server/utils/solana', () => ({
  solanaSettings: () => ({ cluster: chain.cluster, rpcUrl: 'https://rpc.test', usdcMint: 'MINT' }),
  verifyUsdcPayment: verify.fn
}))

vi.mock('~~/server/utils/supabaseService', () => ({
  serviceRoleClient: () => ({
    from: (table: string) => {
      if (table === 'marketplace_order_payouts') {
        return {
          select: () => ({
            async eq(_col: string, value: unknown) {
              if (db.payoutReadError) return { data: null, error: { message: 'payout read failed' } }
              return { data: db.payouts.filter((p) => p.order_id === value), error: null }
            }
          })
        }
      }
      if (table !== 'marketplace_orders') throw new Error(`unexpected table ${table}`)
      return {
        select: () => {
          const filters: Record<string, unknown> = {}
          const b = {
            eq(col: string, value: unknown) { filters[col] = value; return b },
            async maybeSingle() {
              if (db.readError) return { data: null, error: { message: 'read failed' } }
              const hit = db.orders.find((o) => Object.entries(filters).every(([c, v]) => o[c] === v))
              return { data: hit ?? null, error: null }
            }
          }
          return b
        },
        update: (patch: Row) => {
          const filters: Record<string, unknown> = {}
          let allowed: string[] = []
          const b = {
            eq(col: string, value: unknown) { filters[col] = value; return b },
            in(col: string, values: string[]) { allowed = values; void col; return b },
            select() { return b },
            async maybeSingle() {
              if (db.settleError) return { data: null, error: db.settleError }
              const hit = db.orders.find((o) =>
                Object.entries(filters).every(([c, v]) => o[c] === v) && allowed.includes(o.status)
              )
              if (!hit || db.settleMissesRace) return { data: null, error: null }
              Object.assign(hit, patch)
              return { data: { id: hit.id, asset_id: hit.asset_id }, error: null }
            }
          }
          return b
        }
      }
    }
  })
}))

// ---- Nitro auto-import shims ---------------------------------------------------

let bodyToReturn: unknown

beforeAll(() => {
  const g = globalThis as Record<string, unknown>
  g.defineEventHandler = defineEventHandler
  g.createError = createError
  g.readBody = vi.fn(async () => bodyToReturn)
  vi.spyOn(console, 'error').mockImplementation(() => {})
})

type Handler = (event: unknown) => Promise<any>
let confirm: Handler

beforeAll(async () => {
  confirm = (await import('~~/server/api/marketplace/confirm.post')).default as unknown as Handler
})

const event = () => ({ context: {} }) as unknown

const ORDER_ID = '11111111-2222-4333-8444-555555555555'
const SIG = '5'.repeat(88) // base58, inside the route's 64-120 length window

function order(over: Row = {}): Row {
  return {
    id: ORDER_ID,
    buyer_id: 'buyer-1',
    asset_id: 'asset-9',
    status: 'pending',
    amount_usdc: '12.500000',
    seller_wallet: 'SELLERWALLET111',
    tx_signature: null,
    ...over
  }
}

beforeEach(() => {
  db.orders = [order()]
  db.payouts = []
  db.payoutReadError = false
  db.readError = false
  db.settleError = null
  db.settleMissesRace = false
  authState.user = { sub: 'buyer-1' }
  bodyToReturn = { orderId: ORDER_ID, signature: SIG }
  chain.cluster = 'mainnet-beta'
  vi.unstubAllEnvs()
  verify.fn.mockReset()
  verify.fn.mockResolvedValue({ ok: true })
})

// Devnet USDC is free and the database is shared across environments, so a devnet
// settlement on x-dev or x-stg would unlock the asset on production too.
describe('marketplace confirm — devnet settlement', () => {
  it('refuses to settle on devnet, and never asks the chain', async () => {
    chain.cluster = 'devnet'
    const res = await confirm(event())

    expect(res).toEqual({ status: 'rejected', reason: 'testNetwork' })
    expect(verify.fn).not.toHaveBeenCalled()
    expect(db.orders[0]!.status).toBe('pending')
    expect(db.orders[0]!.tx_signature).toBeNull()
  })

  it('still answers paid for an order that was already settled', async () => {
    chain.cluster = 'devnet'
    db.orders = [order({ status: 'paid', tx_signature: SIG })]
    expect(await confirm(event())).toMatchObject({ status: 'paid', signature: SIG })
  })

  it('settles on devnet only when the deployment opts in', async () => {
    chain.cluster = 'devnet'
    vi.stubEnv('NEXOW_MARKET_ALLOW_DEVNET', '1')
    expect(await confirm(event())).toMatchObject({ status: 'paid' })
    expect(db.orders[0]!.status).toBe('paid')
  })

  it('ignores the opt-in value unless it is exactly 1', async () => {
    chain.cluster = 'devnet'
    vi.stubEnv('NEXOW_MARKET_ALLOW_DEVNET', 'true')
    expect(await confirm(event())).toEqual({ status: 'rejected', reason: 'testNetwork' })
  })
})

describe('marketplace confirm — what it verifies against', () => {
  it('checks the chain against the SERVER\'s amount and payee, not anything the client sent', async () => {
    // A hostile client naming its own price and payee alongside the real order id.
    bodyToReturn = {
      orderId: ORDER_ID,
      signature: SIG,
      amount: '0.000001',
      sellerWallet: 'ATTACKERWALLET',
      amount_usdc: '0.01'
    }
    await confirm(event())

    expect(verify.fn).toHaveBeenCalledTimes(1)
    const args = verify.fn.mock.calls[0]![1] as Record<string, unknown>
    expect(args.sellerWallet).toBe('SELLERWALLET111')
    expect(args.amount).toBe('12.500000')
    expect(args.orderId).toBe(ORDER_ID)
    expect(args.signature).toBe(SIG)
  })

  it('settles the order, recording the signature and a paid timestamp', async () => {
    const res = await confirm(event())
    expect(res).toMatchObject({ status: 'paid', assetId: 'asset-9', signature: SIG })

    const settled = db.orders[0]!
    expect(settled.status).toBe('paid')
    expect(settled.tx_signature).toBe(SIG)
    expect(typeof settled.paid_at).toBe('string')
  })

  it('settles an EXPIRED order too — the money is on the chain either way', async () => {
    db.orders = [order({ status: 'expired' })]
    const res = await confirm(event())
    expect(res.status).toBe('paid')
    expect(db.orders[0]!.status).toBe('paid')
  })
})

describe('marketplace confirm — authorization', () => {
  it('refuses a signed-out caller before reading anything', async () => {
    authState.user = null
    await expect(confirm(event())).rejects.toMatchObject({ statusCode: 401 })
    expect(verify.fn).not.toHaveBeenCalled()
  })

  it('refuses an order that belongs to someone else, and settles nothing', async () => {
    authState.user = { sub: 'not-the-buyer' }
    await expect(confirm(event())).rejects.toMatchObject({ statusCode: 403 })
    expect(db.orders[0]!.status).toBe('pending')
    expect(verify.fn).not.toHaveBeenCalled()
  })

  it('404s an unknown order', async () => {
    db.orders = []
    await expect(confirm(event())).rejects.toMatchObject({ statusCode: 404 })
  })
})

describe('marketplace confirm — input validation', () => {
  it('rejects an order id that is not a uuid', async () => {
    for (const orderId of [undefined, '', 'not-a-uuid', '../../etc/passwd', `${ORDER_ID}x`]) {
      bodyToReturn = { orderId, signature: SIG }
      await expect(confirm(event()), String(orderId)).rejects.toMatchObject({ statusCode: 400 })
    }
    expect(verify.fn).not.toHaveBeenCalled()
  })

  it('rejects a signature that is not plausible base58', async () => {
    for (const signature of [undefined, '', 'short', '0'.repeat(88), `${'5'.repeat(130)}`]) {
      bodyToReturn = { orderId: ORDER_ID, signature }
      await expect(confirm(event()), String(signature)).rejects.toMatchObject({ statusCode: 400 })
    }
    expect(verify.fn).not.toHaveBeenCalled()
  })
})

describe('marketplace confirm — polling and replay', () => {
  it('returns pending, and settles nothing, while the transfer is not yet on chain', async () => {
    verify.fn.mockResolvedValue({ ok: false, reason: 'notFound' })
    const res = await confirm(event())
    expect(res).toEqual({ status: 'pending', reason: 'notFound' })
    expect(db.orders[0]!.status).toBe('pending')
  })

  it('rejects a real mismatch rather than leaving the buyer polling forever', async () => {
    for (const reason of ['underpaid', 'wrongRecipient', 'wrongMint', 'memoMismatch', 'failedOnChain']) {
      db.orders = [order()]
      verify.fn.mockResolvedValue({ ok: false, reason })
      const res = await confirm(event())
      expect(res, reason).toEqual({ status: 'rejected', reason })
      expect(db.orders[0]!.status, reason).toBe('pending')
    }
  })

  it('answers paid for an already-settled order WITHOUT re-reading the chain', async () => {
    db.orders = [order({ status: 'paid', tx_signature: 'EARLIER_SIG' })]
    const res = await confirm(event())
    expect(res).toEqual({ status: 'paid', assetId: 'asset-9', signature: 'EARLIER_SIG' })
    expect(verify.fn).not.toHaveBeenCalled()
  })

  it('409s an order that was already closed as failed', async () => {
    db.orders = [order({ status: 'failed' })]
    await expect(confirm(event())).rejects.toMatchObject({ statusCode: 409 })
    expect(verify.fn).not.toHaveBeenCalled()
  })

  it('turns the tx_signature unique violation into signatureUsed — one transfer, one order', async () => {
    db.settleError = { code: '23505', message: 'duplicate key value violates unique constraint' }
    const res = await confirm(event())
    expect(res).toEqual({ status: 'rejected', reason: 'signatureUsed' })
  })

  it('still answers paid when a concurrent poll won the settle race', async () => {
    db.settleMissesRace = true
    const res = await confirm(event())
    expect(res).toMatchObject({ status: 'paid', assetId: 'asset-9', signature: SIG })
  })

  it('surfaces an unexpected settle failure as 500 rather than a false paid', async () => {
    db.settleError = { code: '08006', message: 'connection failure' }
    await expect(confirm(event())).rejects.toMatchObject({ statusCode: 500 })
  })

  it('surfaces an order-read failure as 500', async () => {
    db.readError = true
    await expect(confirm(event())).rejects.toMatchObject({ statusCode: 500 })
  })
})

// ---------------------------------------------------------------------------------
// The split (0111)
// ---------------------------------------------------------------------------------
//
// A sale of a remake pays several people out of one price. The endpoint's job is to
// hand the verifier the legs THE DATABASE recorded — never anything from the request —
// so a payment that skipped an upstream author cannot settle.

describe('POST /api/marketplace/confirm · royalties', () => {
  const SPLIT = [
    { order_id: ORDER_ID, kind: 'seller', recipient_wallet: 'SELLERWALLET111', amount_usdc: '10.000000' },
    { order_id: ORDER_ID, kind: 'royalty', recipient_wallet: 'ADAWALLET222', amount_usdc: '2.000000' },
    { order_id: ORDER_ID, kind: 'royalty', recipient_wallet: 'LINWALLET333', amount_usdc: '0.500000' }
  ]

  it("verifies against the seller's OWN leg, not the order total", async () => {
    db.payouts = SPLIT
    await confirm(event())
    // 12.50 was the price; 10.00 is what the seller is actually owed once the
    // royalties come out of it. Checking the seller for 12.50 would refuse every
    // correct payment of a remake.
    expect(verify.fn).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ sellerWallet: 'SELLERWALLET111', amount: '10.000000' })
    )
  })

  it('passes every royalty leg to the verifier', async () => {
    db.payouts = SPLIT
    await confirm(event())
    expect(verify.fn).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        royalties: [
          { wallet: 'ADAWALLET222', amount: '2.000000' },
          { wallet: 'LINWALLET333', amount: '0.500000' }
        ]
      })
    )
  })

  it('does not settle when a royalty leg went unpaid', async () => {
    db.payouts = SPLIT
    verify.fn.mockResolvedValue({ ok: false, reason: 'royaltyUnpaid', recipient: 'ADAWALLET222' })
    const result = await confirm(event())
    expect(result).toMatchObject({ status: 'rejected', reason: 'royaltyUnpaid' })
    expect(db.orders[0]!.status).toBe('pending')
  })

  it('ignores any split the CLIENT tries to describe', async () => {
    db.payouts = SPLIT
    // A buyer claiming there are no royalties to pay.
    bodyToReturn = { orderId: ORDER_ID, signature: SIG, payouts: [], royalties: [] }
    await confirm(event())
    expect(verify.fn).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        royalties: expect.arrayContaining([{ wallet: 'ADAWALLET222', amount: '2.000000' }])
      })
    )
  })

  it('falls back to the order total for an order quoted before payouts existed', async () => {
    db.payouts = []
    await confirm(event())
    expect(verify.fn).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ amount: '12.500000', royalties: [] })
    )
  })

  it('refuses to settle at all when the split cannot be read', async () => {
    db.payoutReadError = true
    await expect(confirm(event())).rejects.toMatchObject({ statusCode: 500 })
    expect(verify.fn).not.toHaveBeenCalled()
    expect(db.orders[0]!.status).toBe('pending')
  })
})

// @vitest-environment node
//
// The lock, with royalties in it.
//
// A sale of a remake pays several people in one transaction: the seller's remainder,
// plus each upstream author whose work it was built on. The whole guarantee rests on
// this function checking EVERY leg — because the alternative is a transaction that pays
// the seller in full, skips the royalty, and unlocks the asset anyway. That is not a
// partial success to be waved through; it is a payment that did not do what it was
// quoted to do, and settling it would silently cancel the royalty while handing over
// the goods.
//
// Every case below is either a way an upstream author could be cut out, or a way an
// honest multi-leg payment could be wrongly refused.

import { describe, it, expect, vi, beforeEach, beforeAll } from 'vitest'
import { createError } from 'h3'

beforeAll(() => {
  ;(globalThis as Record<string, unknown>).createError = createError
})

const SETTINGS = {
  cluster: 'mainnet-beta' as const,
  rpcUrl: 'https://rpc.example/solana',
  usdcMint: 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v'
}

const SELLER = '7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU'
const ADA = '9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM'
const LIN = 'FhVEcxk9nD3sSXWJHJqLLzGqoVN1kX4nWkFvUsSqjPmZ'
const ORDER = '3f2a1b0c-1111-2222-3333-444455556666'

interface Credit { owner: string; before: string; after: string; mint?: string }

/** A confirmed transaction crediting each named owner. Balances are absolute, as the
 *  chain reports them, so the verifier's own pre/post arithmetic is under test too. */
function tx(credits: Credit[], over: Record<string, unknown> = {}) {
  return {
    slot: 42,
    meta: {
      err: null,
      logMessages: [`Program log: Memo (len 43): "nexow:${ORDER}"`],
      preTokenBalances: credits.map((c, i) => ({
        accountIndex: i + 1,
        mint: c.mint ?? SETTINGS.usdcMint,
        owner: c.owner,
        uiTokenAmount: { amount: c.before, decimals: 6 }
      })),
      postTokenBalances: credits.map((c, i) => ({
        accountIndex: i + 1,
        mint: c.mint ?? SETTINGS.usdcMint,
        owner: c.owner,
        uiTokenAmount: { amount: c.after, decimals: 6 }
      }))
    },
    ...over
  }
}

let response: unknown
const fetchMock = vi.fn(async (..._args: unknown[]) => ({
  ok: true,
  json: async () => ({ result: response })
}))

beforeEach(() => {
  fetchMock.mockClear()
  ;(globalThis as Record<string, unknown>).fetch = fetchMock
})

async function verify(input: {
  amount: number | string
  royalties?: { wallet: string; amount: number | string }[]
}) {
  const { verifyUsdcPayment } = await import('~~/server/utils/solana')
  return verifyUsdcPayment(SETTINGS, {
    signature: 'sig',
    orderId: ORDER,
    sellerWallet: SELLER,
    amount: input.amount,
    royalties: input.royalties
  })
}

describe('verifyUsdcPayment with royalties', () => {
  // 20 USDC listing, 10% to Ada, 5% to Lin: 17 + 2 + 1.
  const SPLIT = [
    { wallet: ADA, amount: 2 },
    { wallet: LIN, amount: 1 }
  ]

  it('settles when every leg landed', async () => {
    response = tx([
      { owner: SELLER, before: '0', after: '17000000' },
      { owner: ADA, before: '0', after: '2000000' },
      { owner: LIN, before: '0', after: '1000000' }
    ])
    const result = await verify({ amount: 17, royalties: SPLIT })
    expect(result.ok).toBe(true)
    // The reported total is what actually moved to the people owed it.
    expect(result).toMatchObject({ amountPaid: '20000000', slot: 42 })
  })

  it('REFUSES a payment that pays the seller in full and skips a royalty', async () => {
    // The whole point. Without the per-leg check this transaction — 20 USDC, correct
    // memo, seller more than satisfied — would settle and Ada would get nothing.
    response = tx([
      { owner: SELLER, before: '0', after: '20000000' }
    ])
    const result = await verify({ amount: 17, royalties: SPLIT })
    expect(result).toMatchObject({ ok: false, reason: 'royaltyUnpaid', recipient: ADA })
  })

  it('refuses a royalty leg that is short, and names who was underpaid', async () => {
    response = tx([
      { owner: SELLER, before: '0', after: '17000000' },
      { owner: ADA, before: '0', after: '2000000' },
      { owner: LIN, before: '0', after: '500000' }
    ])
    expect(await verify({ amount: 17, royalties: SPLIT })).toMatchObject({
      ok: false,
      reason: 'royaltyUnpaid',
      recipient: LIN
    })
  })

  it('still reports the seller\'s own shortfall as underpaid, not as a royalty problem', async () => {
    response = tx([
      { owner: SELLER, before: '0', after: '10000000' },
      { owner: ADA, before: '0', after: '2000000' },
      { owner: LIN, before: '0', after: '1000000' }
    ])
    expect(await verify({ amount: 17, royalties: SPLIT })).toMatchObject({
      ok: false,
      reason: 'underpaid',
      recipient: SELLER
    })
  })

  it('rejects a royalty paid in the wrong token', async () => {
    response = tx([
      { owner: SELLER, before: '0', after: '17000000' },
      { owner: ADA, before: '0', after: '2000000', mint: 'So11111111111111111111111111111111111111112' },
      { owner: LIN, before: '0', after: '1000000' }
    ])
    expect(await verify({ amount: 17, royalties: SPLIT })).toMatchObject({ ok: false, reason: 'wrongMint' })
  })

  it('reads each leg as a GAIN, so a recipient who already held USDC is measured correctly', async () => {
    response = tx([
      { owner: SELLER, before: '900000000', after: '917000000' },
      { owner: ADA, before: '5000000', after: '7000000' },
      { owner: LIN, before: '1000000', after: '2000000' }
    ])
    expect((await verify({ amount: 17, royalties: SPLIT })).ok).toBe(true)
  })

  it('folds legs that share a wallet instead of counting one credit twice', async () => {
    // Ada appears twice in the lineage under one payout address. Owed 2 + 1 = 3; a
    // verifier checking each leg against her total gain would pass a 2 USDC payment.
    response = tx([
      { owner: SELLER, before: '0', after: '17000000' },
      { owner: ADA, before: '0', after: '2000000' }
    ])
    expect(await verify({
      amount: 17,
      royalties: [{ wallet: ADA, amount: 2 }, { wallet: ADA, amount: 1 }]
    })).toMatchObject({ ok: false, reason: 'royaltyUnpaid', recipient: ADA })

    response = tx([
      { owner: SELLER, before: '0', after: '17000000' },
      { owner: ADA, before: '0', after: '3000000' }
    ])
    expect((await verify({
      amount: 17,
      royalties: [{ wallet: ADA, amount: 2 }, { wallet: ADA, amount: 1 }]
    })).ok).toBe(true)
  })

  it('accepts an overpayment on any leg — everyone got at least what they were owed', async () => {
    response = tx([
      { owner: SELLER, before: '0', after: '18000000' },
      { owner: ADA, before: '0', after: '2500000' },
      { owner: LIN, before: '0', after: '1000000' }
    ])
    expect((await verify({ amount: 17, royalties: SPLIT })).ok).toBe(true)
  })

  it('behaves exactly as before for an order with no royalties', async () => {
    response = tx([{ owner: SELLER, before: '5000000', after: '25000000' }])
    expect(await verify({ amount: 20 })).toEqual({ ok: true, amountPaid: '20000000', slot: 42 })
    expect(await verify({ amount: 20, royalties: [] })).toEqual({ ok: true, amountPaid: '20000000', slot: 42 })
  })

  it('still refuses on a bad memo before looking at any leg', async () => {
    response = tx(
      [
        { owner: SELLER, before: '0', after: '17000000' },
        { owner: ADA, before: '0', after: '2000000' },
        { owner: LIN, before: '0', after: '1000000' }
      ],
      { meta: undefined }
    )
    // No meta at all → no memo to match (and nothing to read balances from).
    expect(await verify({ amount: 17, royalties: SPLIT })).toMatchObject({ ok: false })
  })

  it('refuses a transaction that failed on chain, however its balances read', async () => {
    const good = tx([
      { owner: SELLER, before: '0', after: '17000000' },
      { owner: ADA, before: '0', after: '2000000' },
      { owner: LIN, before: '0', after: '1000000' }
    ])
    response = { ...good, meta: { ...good.meta, err: { InstructionError: [1, 'Custom'] } } }
    expect(await verify({ amount: 17, royalties: SPLIT })).toMatchObject({ ok: false, reason: 'failedOnChain' })
  })
})

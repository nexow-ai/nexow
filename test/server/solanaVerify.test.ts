// @vitest-environment node
//
// The paywall's actual lock. Everything else in the purchase flow is UI; THIS is
// what decides whether a buyer's claim ("I sent signature X") unlocks an asset, and
// every one of these cases is a way somebody could otherwise get paid content for
// free — or a way an honest buyer could be told their real payment didn't happen.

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
const ORDER = '3f2a1b0c-1111-2222-3333-444455556666'
const OTHER_MINT = 'So11111111111111111111111111111111111111112'

/** A confirmed transaction that pays `amount` base units of `mint` to `owner`. */
function tx(over: Record<string, unknown> = {}) {
  return {
    slot: 42,
    meta: {
      err: null,
      logMessages: [`Program log: Memo (len 43): "nexow:${ORDER}"`],
      preTokenBalances: [
        { accountIndex: 1, mint: SETTINGS.usdcMint, owner: SELLER, uiTokenAmount: { amount: '5000000', decimals: 6 } }
      ],
      postTokenBalances: [
        { accountIndex: 1, mint: SETTINGS.usdcMint, owner: SELLER, uiTokenAmount: { amount: '25000000', decimals: 6 } }
      ]
    },
    ...over
  }
}

let response: unknown
const fetchMock = vi.fn(async (..._args: any[]) => ({
  ok: true,
  json: async () => ({ result: response })
}))

beforeEach(() => {
  response = tx()
  fetchMock.mockClear()
  ;(globalThis as Record<string, unknown>).fetch = fetchMock
})

async function verify(amount: number | string = 20) {
  const { verifyUsdcPayment } = await import('~~/server/utils/solana')
  return verifyUsdcPayment(SETTINGS, { signature: 'sig', orderId: ORDER, sellerWallet: SELLER, amount })
}

describe('verifyUsdcPayment', () => {
  it('accepts a confirmed transfer of the right token, amount and memo', async () => {
    const result = await verify(20)
    expect(result).toEqual({ ok: true, amountPaid: '20000000', slot: 42 })
  })

  it('accepts an overpayment — the seller got at least what was asked', async () => {
    expect((await verify(15)).ok).toBe(true)
  })

  it('reports notFound while the transaction is still confirming, so the client polls', async () => {
    response = null
    expect(await verify()).toEqual({ ok: false, reason: 'notFound' })
  })

  it('rejects a transaction that failed on chain', async () => {
    response = tx({ meta: { ...tx().meta, err: { InstructionError: [0, 'Custom'] } } })
    expect(await verify()).toEqual({ ok: false, reason: 'failedOnChain' })
  })

  it('rejects a payment carrying another order’s memo — one transfer settles one order', async () => {
    response = tx({ meta: { ...tx().meta, logMessages: ['Program log: Memo (len 12): "nexow:other"'] } })
    expect(await verify()).toEqual({ ok: false, reason: 'memoMismatch' })
  })

  it('rejects a payment with no memo at all', async () => {
    response = tx({ meta: { ...tx().meta, logMessages: [] } })
    expect(await verify()).toEqual({ ok: false, reason: 'memoMismatch' })
  })

  it('rejects a transfer of a different token to the right wallet', async () => {
    const base = tx()
    response = tx({
      meta: {
        ...base.meta,
        preTokenBalances: [{ accountIndex: 1, mint: OTHER_MINT, owner: SELLER, uiTokenAmount: { amount: '0', decimals: 9 } }],
        postTokenBalances: [{ accountIndex: 1, mint: OTHER_MINT, owner: SELLER, uiTokenAmount: { amount: '9000000000', decimals: 9 } }]
      }
    })
    expect(await verify()).toMatchObject({ ok: false, reason: 'wrongMint' })
  })

  it('rejects USDC that reached somebody else', async () => {
    const base = tx()
    response = tx({
      meta: {
        ...base.meta,
        preTokenBalances: [],
        postTokenBalances: [
          { accountIndex: 1, mint: SETTINGS.usdcMint, owner: 'BADwa11etXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXX', uiTokenAmount: { amount: '20000000', decimals: 6 } }
        ]
      }
    })
    expect(await verify()).toMatchObject({ ok: false, reason: 'wrongRecipient' })
  })

  it('rejects an underpayment', async () => {
    expect(await verify(25)).toMatchObject({ ok: false, reason: 'underpaid' })
  })

  it('reads the memo from a parsed spl-memo instruction when the logs are empty', async () => {
    const base = tx()
    response = tx({
      meta: { ...base.meta, logMessages: [] },
      transaction: { message: { instructions: [{ program: 'spl-memo', parsed: `nexow:${ORDER}` }] } }
    })
    expect((await verify()).ok).toBe(true)
  })

  it('asks the chain rather than trusting the caller', async () => {
    await verify()
    expect(fetchMock).toHaveBeenCalledTimes(1)
    const body = JSON.parse((fetchMock.mock.calls[0]![1] as { body: string }).body)
    expect(body.method).toBe('getTransaction')
    expect(body.params[0]).toBe('sig')
    expect(body.params[1]).toMatchObject({ commitment: 'confirmed', encoding: 'jsonParsed' })
  })
})

describe('creditedAmount', () => {
  it('nets several accounts of the same owner in one transaction', async () => {
    const { creditedAmount } = await import('~~/server/utils/solana')
    const credited = creditedAmount(
      {
        meta: {
          err: null,
          preTokenBalances: [
            { accountIndex: 1, mint: SETTINGS.usdcMint, owner: SELLER, uiTokenAmount: { amount: '1000000', decimals: 6 } }
          ],
          postTokenBalances: [
            { accountIndex: 1, mint: SETTINGS.usdcMint, owner: SELLER, uiTokenAmount: { amount: '3000000', decimals: 6 } },
            { accountIndex: 2, mint: SETTINGS.usdcMint, owner: SELLER, uiTokenAmount: { amount: '500000', decimals: 6 } }
          ]
        }
      },
      SELLER,
      SETTINGS.usdcMint
    )
    expect(credited).toBe(2_500_000n)
  })

  it('counts an account created in the same transaction (no pre-balance)', async () => {
    const { creditedAmount } = await import('~~/server/utils/solana')
    expect(
      creditedAmount(
        {
          meta: {
            err: null,
            preTokenBalances: [],
            postTokenBalances: [
              { accountIndex: 3, mint: SETTINGS.usdcMint, owner: SELLER, uiTokenAmount: { amount: '20000000', decimals: 6 } }
            ]
          }
        },
        SELLER,
        SETTINGS.usdcMint
      )
    ).toBe(20_000_000n)
  })
})

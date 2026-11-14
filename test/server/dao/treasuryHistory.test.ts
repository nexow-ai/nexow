// @vitest-environment node
//
// The treasury's USDC over time: each movement's change comes from the treasury USDC
// account's own pre/post token balances, and the series walks BACK from the balance
// now — so a history cut short still ends on the true number. A failed chain read is
// an empty history, never an error.

import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createError } from 'h3'
import { Keypair } from '@solana/web3.js'
import {
  forgetTreasuryHistory,
  tokenDelta,
  treasuryHistory,
  treasuryHistoryFrom,
  type TreasuryParsedTx
} from '../../../server/utils/dao/treasuryHistory'
import { daoKeys, treasuryAddresses } from '../../../server/utils/dao/build'
import { daoFixtureSettings, stubNet, usdcMint } from './nxwFixture'

beforeAll(() => {
  ;(globalThis as Record<string, unknown>).createError = createError
})

beforeEach(() => {
  forgetTreasuryHistory()
})

afterEach(() => {
  vi.unstubAllGlobals()
})

const USDC = usdcMint.toBase58()
const T0 = Date.parse('2026-11-10T00:00:00Z')

function parsedTx(account: string, pre: string | null, post: string | null, over: Partial<TreasuryParsedTx> = {}): TreasuryParsedTx {
  const other = Keypair.generate().publicKey.toBase58()
  return {
    blockTime: T0 / 1000,
    meta: {
      err: null,
      preTokenBalances: pre == null ? [] : [{ accountIndex: 2, mint: USDC, uiTokenAmount: { amount: pre } }, { accountIndex: 1, mint: USDC, uiTokenAmount: { amount: '777' } }],
      postTokenBalances: post == null ? [] : [{ accountIndex: 2, mint: USDC, uiTokenAmount: { amount: post } }, { accountIndex: 1, mint: USDC, uiTokenAmount: { amount: '0' } }]
    },
    transaction: { message: { accountKeys: [{ pubkey: other }, { pubkey: Keypair.generate().publicKey.toBase58() }, { pubkey: account }] } },
    ...over
  }
}

describe('tokenDelta', () => {
  const account = Keypair.generate().publicKey.toBase58()

  it('is post − pre of that account, in base units', () => {
    expect(tokenDelta(parsedTx(account, '1000000', '26000000'), account, USDC)).toBe(25_000_000n)
    expect(tokenDelta(parsedTx(account, '26000000', '6000000'), account, USDC)).toBe(-20_000_000n)
  })

  it('counts an account opened in the same transaction from zero', () => {
    expect(tokenDelta(parsedTx(account, null, '5000000'), account, USDC)).toBe(5_000_000n)
  })

  it('ignores a failed transaction, one that doesn’t name the account, and another mint', () => {
    expect(tokenDelta(parsedTx(account, '0', '5', { meta: { err: { InstructionError: [0, 'x'] } } }), account, USDC)).toBeNull()
    expect(tokenDelta(parsedTx(Keypair.generate().publicKey.toBase58(), '0', '5'), account, USDC)).toBeNull()
    expect(tokenDelta(parsedTx(account, '0', '5'), account, Keypair.generate().publicKey.toBase58())).toBe(0n)
  })

  it('reads plain string account keys too', () => {
    const tx = parsedTx(account, '0', '3000000')
    tx.transaction!.message!.accountKeys = ['a', 'b', account]
    expect(tokenDelta(tx, account, USDC)).toBe(3_000_000n)
  })
})

describe('treasuryHistoryFrom', () => {
  it('walks back from the balance now: oldest first, a starting point, ending at now', () => {
    const history = treasuryHistoryFrom([
      { t: T0 + 3000, signature: 'c', units: -20_000_000n },
      { t: T0 + 1000, signature: 'a', units: 100_000_000n },
      { t: T0 + 2000, signature: 'b', units: 25_500_000n }
    ], 105_500_000n, T0 + 9000)

    expect(history.series).toEqual([
      { t: T0 + 999, usdc: 0 },
      { t: T0 + 1000, usdc: 100 },
      { t: T0 + 2000, usdc: 125.5 },
      { t: T0 + 3000, usdc: 105.5 },
      { t: T0 + 9000, usdc: 105.5 }
    ])
    expect(history.flows).toEqual([
      { t: T0 + 3000, signature: 'c', usdc: 20, direction: 'out' },
      { t: T0 + 2000, signature: 'b', usdc: 25.5, direction: 'in' },
      { t: T0 + 1000, signature: 'a', usdc: 100, direction: 'in' }
    ])
  })

  it('opens above zero when older movements fell outside the window, and skips no-op movements', () => {
    const history = treasuryHistoryFrom([
      { t: T0 + 2000, signature: 'noop', units: 0n },
      { t: T0 + 1000, signature: 'a', units: 10_000_000n }
    ], 510_000_000n, T0 + 5000)
    expect(history.series).toEqual([
      { t: T0 + 999, usdc: 500 },
      { t: T0 + 1000, usdc: 510 },
      { t: T0 + 5000, usdc: 510 }
    ])
    expect(history.flows.map(f => f.signature)).toEqual(['a'])
  })

  it('lists the latest 12 movements, newest first', () => {
    const moves = Array.from({ length: 20 }, (_, i) => ({ t: T0 + i * 1000, signature: `s${i}`, units: 1_000_000n }))
    const history = treasuryHistoryFrom(moves, 20_000_000n, T0 + 60_000)
    expect(history.flows).toHaveLength(12)
    expect(history.flows[0]!.signature).toBe('s19')
    expect(history.flows[11]!.signature).toBe('s8')
    expect(history.series).toHaveLength(22)
    expect(history.series[0]).toEqual({ t: T0 - 1, usdc: 0 })
  })

  it('is a single "now" point before anything moved', () => {
    expect(treasuryHistoryFrom([], 0n, T0)).toEqual({ series: [{ t: T0, usdc: 0 }], flows: [] })
  })
})

describe('treasuryHistory', () => {
  const settings = daoFixtureSettings()
  let account: string

  beforeAll(async () => {
    account = (await treasuryAddresses(daoKeys(settings))).treasuryUsdc.toBase58()
  })

  it('reads the treasury USDC account’s latest signatures and their parsed transactions', async () => {
    const txs: Record<string, TreasuryParsedTx> = {
      s3: parsedTx(account, '125000000', '105000000', { blockTime: T0 / 1000 + 3 }),
      s2: parsedTx(account, '100000000', '125000000', { blockTime: T0 / 1000 + 2 }),
      s1: parsedTx(account, null, '100000000', { blockTime: T0 / 1000 + 1 })
    }
    const net = stubNet({
      rpc: {
        getSignaturesForAddress: ([address, opts]) => {
          expect(address).toBe(account)
          expect(opts).toMatchObject({ limit: 100 })
          return [
            { signature: 's3', blockTime: T0 / 1000 + 3, err: null },
            { signature: 'failed', blockTime: T0 / 1000 + 2, err: { InstructionError: [0, 'x'] } },
            { signature: 's2', blockTime: T0 / 1000 + 2, err: null },
            { signature: 's1', blockTime: T0 / 1000 + 1, err: null }
          ]
        },
        getTokenAccountBalance: () => ({ value: { amount: '105000000' } }),
        getTransaction: ([signature]) => txs[String(signature)] ?? null
      }
    })

    const { value, ok } = await treasuryHistory(settings)
    expect(ok).toBe(true)
    expect(value.series.slice(0, 4)).toEqual([
      { t: T0 + 999, usdc: 0 },
      { t: T0 + 1000, usdc: 100 },
      { t: T0 + 2000, usdc: 125 },
      { t: T0 + 3000, usdc: 105 }
    ])
    expect(value.series.at(-1)!.usdc).toBe(105)
    expect(value.flows).toEqual([
      { t: T0 + 3000, signature: 's3', usdc: 20, direction: 'out' },
      { t: T0 + 2000, signature: 's2', usdc: 25, direction: 'in' },
      { t: T0 + 1000, signature: 's1', usdc: 100, direction: 'in' }
    ])
    // The failed one is never fetched.
    expect(net.calls.filter(c => c.method === 'getTransaction').map(c => c.params[0])).toEqual(['s3', 's2', 's1'])

    // Cached a minute.
    const before = net.calls.length
    await treasuryHistory(settings)
    expect(net.calls).toHaveLength(before)
  })

  it('is empty arrays when the chain fails, never an error', async () => {
    stubNet({ rpc: { getTokenAccountBalance: () => ({ value: { amount: '1' } }) } })
    await expect(treasuryHistory(settings)).resolves.toEqual({ value: { series: [], flows: [] }, ok: false })
  })

  it('does not keep a history missing a movement it could not read', async () => {
    const net = stubNet({
      rpc: {
        getSignaturesForAddress: () => [{ signature: 's1', blockTime: T0 / 1000, err: null }],
        getTokenAccountBalance: () => ({ value: { amount: '5000000' } }),
        getTransaction: () => {
          throw new Error('Transaction history is not available')
        }
      }
    })
    const first = await treasuryHistory(settings)
    expect(first.ok).toBe(false)
    expect(first.value.series).toHaveLength(1)
    await treasuryHistory(settings)
    expect(net.calls.filter(c => c.method === 'getSignaturesForAddress')).toHaveLength(2)
  })
})

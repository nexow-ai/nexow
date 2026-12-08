// @vitest-environment node
//
// Pure-logic tests for the Phantom watch-only wallet connector: the
// browser-safe mappers in app/connections/providers/phantom.ts plus
// catalog/registry wiring. Jupiter's lite API is keyless and CORS-open (no
// proxy, no signing), so the network section is integration-only; the
// deterministic helpers are here.

import { describe, it, expect } from 'vitest'
import {
  phantom,
  WSOL_MINT,
  normalizeSolanaAddress,
  mintSymbol,
  splitJupiterBalances,
  buildSolanaHoldings,
  chunkMints,
  mapSolanaSignature,
  type JupiterTokenInfo
} from '~/connections/providers/phantom'
import { PROVIDERS, DIRECT_FLAG_KEYS, DIRECT_BLOCKED_VENUES } from '~/connections'
import { getVenue } from '~/connections/connectionCatalog'

const ADDRESS = '5tzFkiKscXHK5ZXCGbXZxdw7gTjjD1mBwuoFbhUvuAi9'
const USDC_MINT = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v'

describe('normalizeSolanaAddress', () => {
  it('accepts a base58 pubkey and preserves its case (base58 is case-sensitive)', () => {
    expect(normalizeSolanaAddress(ADDRESS)).toBe(ADDRESS)
    expect(normalizeSolanaAddress(`  ${ADDRESS} `)).toBe(ADDRESS)
  })

  it('rejects non-base58 shapes with guidance', () => {
    for (const bad of ['', '0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045', 'tooshort', `${ADDRESS}0`]) {
      expect(() => normalizeSolanaAddress(bad)).toThrow(/valid Solana wallet address/)
    }
  })
})

describe('splitJupiterBalances', () => {
  it('separates SOL from held token mints, dropping zero and frozen balances', () => {
    const { sol, tokens } = splitJupiterBalances({
      SOL: { uiAmount: 1.5 },
      [USDC_MINT]: { uiAmount: 250 },
      FrozenScamMint1111111111111111111111111111: { uiAmount: 9999, isFrozen: true },
      EmptyMint111111111111111111111111111111111: { uiAmount: 0 }
    })
    expect(sol).toBe(1.5)
    expect(tokens).toEqual([{ mint: USDC_MINT, units: 250 }])
  })

  it('tolerates an empty (unseen wallet) response', () => {
    expect(splitJupiterBalances({})).toEqual({ sol: 0, tokens: [] })
  })
})

describe('buildSolanaHoldings', () => {
  const info = new Map<string, JupiterTokenInfo>([
    [WSOL_MINT, { id: WSOL_MINT, symbol: 'SOL', usdPrice: 80 }],
    [USDC_MINT, { id: USDC_MINT, symbol: 'USDC', usdPrice: 1 }]
  ])

  it('prices SOL via the wrapped-SOL mint and marks it native', () => {
    const holdings = buildSolanaHoldings(2, [], info)
    expect(holdings).toEqual([{ symbol: 'SOL', units: 2, price: 80, usd: 160, native: true }])
  })

  it('names and prices known mints; unknown mints keep a short label and 0 value', () => {
    const unknown = 'Unkn0wnMintxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx'
    const holdings = buildSolanaHoldings(1, [
      { mint: USDC_MINT, units: 500 },
      { mint: unknown, units: 42 }
    ], info)
    expect(holdings.map((h) => h.symbol)).toEqual(['USDC', 'SOL', mintSymbol(unknown)])
    expect(holdings.find((h) => h.symbol === 'USDC')).toMatchObject({ usd: 500 })
    expect(holdings.find((h) => h.symbol === mintSymbol(unknown))).toMatchObject({ price: 0, usd: 0, units: 42 })
  })

  it('omits SOL entirely for a 0-lamport wallet', () => {
    expect(buildSolanaHoldings(0, [], info)).toEqual([])
  })
})

describe('chunkMints', () => {
  it('splits the mint list into batches for the token-info query', () => {
    expect(chunkMints(['a', 'b', 'c', 'd', 'e'], 2)).toEqual([['a', 'b'], ['c', 'd'], ['e']])
    expect(chunkMints([], 2)).toEqual([])
  })
})

describe('catalog / registry wiring', () => {
  it('is registered and marks the venue available (not BETA: shipped before the flag) on the Wallets tab', () => {
    expect(PROVIDERS.phantom).toBe(phantom)
    const venue = getVenue('phantom')
    expect(venue?.available).toBe(true)
    expect(venue?.beta).toBe(false)
    expect(venue?.kind).toBe('wallet')
    expect(venue?.capabilities).toEqual(['wallet_tracking'])
  })

  it('serves account + positions but is not a candle source and cannot trade', () => {
    expect(typeof phantom.fetchAccount).toBe('function')
    expect(typeof phantom.fetchPositions).toBe('function')
    expect(phantom.placeOrder).toBeUndefined()
    expect(phantom.closePosition).toBeUndefined()
    expect(phantom.scopes).toEqual(['data'])
    expect(() => phantom.fetchHistory({ symbol: 'SOL' }, null)).toThrow(/watch-only wallet/)
  })

  it('pairs with the installed wallet (drives the Connect button)', () => {
    expect(typeof phantom.pairWallet).toBe('function')
  })

  it('is browser-direct keyless (the polymarket shape): no direct flag, not blocked', () => {
    expect('phantom' in DIRECT_FLAG_KEYS).toBe(false)
    expect('phantom' in DIRECT_BLOCKED_VENUES).toBe(false)
  })
})

describe('mapSolanaSignature (best-effort activity feed)', () => {
  it('maps a signature to a feed item (memo preferred, Solscan link, failed prefix)', () => {
    const sig = { signature: '5'.repeat(80), blockTime: 1750000000, err: null, memo: null }
    const post = mapSolanaSignature(sig, ADDRESS)
    expect(post).toMatchObject({ provider: 'phantom', channel: ADDRESS, createdAt: 1750000000 })
    expect(post?.url).toBe(`https://solscan.io/tx/${sig.signature}`)
    expect(post?.text).toMatch(/^Transaction /)
    expect(mapSolanaSignature({ ...sig, memo: 'rent payment' }, ADDRESS)?.text).toBe('rent payment')
    expect(mapSolanaSignature({ ...sig, err: {} }, ADDRESS)?.text).toMatch(/^\[failed\] /)
    expect(mapSolanaSignature({ blockTime: 1 }, ADDRESS)).toBeNull()
  })

  it('phantom now serves a feed surface', () => {
    expect(typeof phantom.fetchFeed).toBe('function')
  })
})

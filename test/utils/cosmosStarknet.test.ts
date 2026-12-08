// @vitest-environment node
//
// Keplr (Cosmos) and Argent (Starknet) watch-only wallets: bech32 checksum and
// cross-chain re-encoding, the Starknet address/u256 handling, and how each venue
// routes an address (0x…40 → the shared EVM engine). Live reads are checked by hand
// against real addresses; the network here is mocked.

import { afterEach, describe, it, expect, vi } from 'vitest'
import {
  COSMOS_CHAINS,
  argent,
  bech32Decode,
  bech32Encode,
  cosmosHoldings,
  cosmosTargets,
  fromBaseUnits,
  isStarknetAddress,
  keplr,
  normalizeStarknetAddress,
  starknetHoldings,
  u256
} from '~/connections/providers/cosmosStarknet'
import { PROVIDERS } from '~/connections'
import { getVenue } from '~/connections/connectionCatalog'

const HUB = 'cosmos1c4k24jzduc365kywrsvf5ujz4ya6mwymy8vq4q'

afterEach(() => vi.unstubAllGlobals())

describe('bech32', () => {
  it('round-trips a real address and rejects a bad checksum or mixed case', () => {
    const d = bech32Decode(HUB)!
    expect(d.prefix).toBe('cosmos')
    expect(bech32Encode('cosmos', d.words)).toBe(HUB)
    expect(bech32Decode(HUB.slice(0, -1) + 'x')).toBeNull()
    expect(bech32Decode('Cosmos1c4k24jzduc365kywrsvf5ujz4ya6mwymy8vq4q')).toBeNull()
  })

  it('reads the same key on every coin-type-118 chain with "all"', () => {
    expect(cosmosTargets(HUB).map((t) => t.address)).toEqual([HUB])
    const all = cosmosTargets(HUB, 'all')
    expect(all.length).toBe(COSMOS_CHAINS.filter((c) => c.coin118).length)
    expect(all.find((t) => t.chain.dir === 'osmosis')!.address).toBe('osmo1c4k24jzduc365kywrsvf5ujz4ya6mwymvulsrj')
    for (const t of all) expect(bech32Decode(t.address)!.words).toEqual(bech32Decode(HUB)!.words)
    expect(() => cosmosTargets('terra1abc')).toThrow(/supported chain/)
  })
})

describe('Cosmos holdings', () => {
  it('values native, known IBC and staked balances and skips unknown IBC denoms', async () => {
    vi.stubGlobal(
      '$fetch',
      vi.fn(async (url: string) => {
        if (url.includes('/bank/v1beta1/balances/')) {
          return { balances: [{ denom: 'uatom', amount: '2500000' }, { denom: 'ibc/AAA', amount: '1000000' }, { denom: 'ibc/BBB', amount: '5' }] }
        }
        if (url.includes('/staking/v1beta1/delegations/')) return { delegation_responses: [{ balance: { denom: 'uatom', amount: '1000000' } }] }
        if (url.endsWith('/denoms/AAA')) return { denom: { base: 'uosmo' } }
        if (url.endsWith('/denoms/BBB')) throw new Error('501')
        if (url.endsWith('/denom_traces/BBB')) return { denom_trace: { base_denom: 'uweird' } }
        if (url.startsWith('https://coins.llama.fi/')) return { coins: { 'coingecko:cosmos': { price: 10 }, 'coingecko:osmosis': { price: 0.5 } } }
        throw new Error(`unexpected ${url}`)
      })
    )
    const h = await cosmosHoldings(cosmosTargets(HUB))
    expect(h).toEqual([
      { symbol: 'ATOM', units: 2.5, price: 10, usd: 25, native: true },
      { symbol: 'ATOM (staked)', units: 1, price: 10, usd: 10, native: false },
      { symbol: 'OSMO', units: 1, price: 0.5, usd: 0.5, native: true }
    ])
  })
})

describe('Starknet', () => {
  it('tells a Starknet felt from an Ethereum address and pads it', () => {
    expect(isStarknetAddress('0x' + 'a'.repeat(40))).toBe(false)
    expect(isStarknetAddress('0x' + 'a'.repeat(63))).toBe(true)
    expect(normalizeStarknetAddress('0x' + 'A'.repeat(63))).toBe('0x0' + 'a'.repeat(63))
    expect(() => normalizeStarknetAddress('0x123')).toThrow(/Starknet/)
  })

  it('decodes u256 [low, high] and token units', () => {
    expect(u256(['0x1', '0x1'])).toBe((1n << 128n) + 1n)
    expect(fromBaseUnits(1_500_000_000_000_000_000n, 18)).toBe(1.5)
    expect(fromBaseUnits('123456', 6)).toBeCloseTo(0.123456)
  })

  it('reads balance_of on each known token and prices what is held', async () => {
    vi.stubGlobal(
      '$fetch',
      vi.fn(async (url: string, opts?: { body?: { params?: { request?: { contract_address?: string; calldata?: string[] } } } }) => {
        if (url.startsWith('https://coins.llama.fi/')) return { coins: { 'coingecko:starknet': { price: 0.1 } } }
        const req = opts!.body!.params!.request!
        expect(req.calldata).toEqual(['0x0' + 'b'.repeat(63)])
        // Only STRK is held: 20 STRK.
        return { result: req.contract_address!.startsWith('0x04718') ? ['0x' + (20n * 10n ** 18n).toString(16), '0x0'] : ['0x0', '0x0'] }
      })
    )
    expect(await starknetHoldings('0x' + 'b'.repeat(63))).toEqual([{ symbol: 'STRK', units: 20, price: 0.1, usd: 2, native: true }])
  })
})

describe('venues', () => {
  it('routes 0x…40 to the EVM engine and refuses other formats', async () => {
    await expect(keplr.validate!({ apiKey: 'bc1qxyz', meta: {} })).rejects.toThrow(/Keplr public address/)
    await expect(argent.validate!({ apiKey: HUB, meta: {} })).rejects.toThrow(/Argent public address/)
    await expect(keplr.fetchAccount!({ providerId: 'keplr', apiKey: '', meta: {} })).rejects.toThrow(/Add a wallet address/)
  })

  it('are registered, available, BETA wallets', () => {
    for (const id of ['keplr', 'argent']) {
      expect(PROVIDERS[id], id).toBeDefined()
      const v = getVenue(id)!
      expect(v).toMatchObject({ status: 'available', available: true, beta: true, kind: 'wallet' })
      expect(v.auth!.fields[0]!.key).toBe('apiKey')
    }
    expect(getVenue('keplr')!.auth!.fields[1]!.key).toBe('cosmosChain')
  })
})

// @vitest-environment node
//
// Pure-logic tests for the paste-an-address wallet venues (Rainbow, Rabby,
// Safe, Solflare, Trezor, Exodus, Backpack, Bitget Wallet): the Bitcoin
// mempool.space mappers, the address-format router of the multi-chain venues,
// and their catalog/registry wiring. Network reads are covered live in
// test/live/live-wallets.test.ts.

import { describe, it, expect } from 'vitest'
import {
  bitcoinHoldings,
  isBitcoinAddress,
  mapEsploraTx,
  normalizeBitcoinAddress,
  satsBalance
} from '~/connections/providers/lib/btcWallet'
import { walletChainFamily } from '~/connections/providers/lib/multichainWallet'
import { WATCH_WALLET_PROVIDERS } from '~/connections/providers/watchWallets'
import { phantom } from '~/connections/providers/phantom'
import { PROVIDERS } from '~/connections'
import { getVenue } from '~/connections/connectionCatalog'

const BECH32 = 'bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq'
const LEGACY = '1A1zP1eP5QGefi2DMPTfTL5SLmv7DivfNa'
const P2SH = '3J98t1WpEZ73CNmQviecrnyiWrnqRhWNLy'
const EVM = '0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045'
const SOL = '9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM'

describe('Bitcoin addresses', () => {
  it('accepts mainnet bech32, P2PKH and P2SH; lowercases an all-caps bech32', () => {
    for (const a of [BECH32, LEGACY, P2SH]) expect(normalizeBitcoinAddress(` ${a} `)).toBe(a)
    expect(normalizeBitcoinAddress(BECH32.toUpperCase())).toBe(BECH32)
  })

  it('refuses testnet, xpubs, mixed-case bech32 and other chains', () => {
    const bad = [
      'tb1qw508d6qejxtdg4y5r3zarvary0c5xw7kxpjzsx',
      'mipcBbFg9gMiCh81Kj8tqqdgoZub1ZJRfn',
      'xpub661MyMwAqRbcFtXgS5sYJABqqG9YLmC4Q1Rdap9gSE8NqtwybGhePY2gZ29ESFjqJoCu1Rupje8YtGqsefD265TMg7usUDFdp6W1EGMcet8',
      'bc1QAR0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq',
      EVM,
      SOL,
      ''
    ]
    for (const a of bad) expect(isBitcoinAddress(a), a).toBe(false)
    expect(() => normalizeBitcoinAddress('nope')).toThrow(/valid Bitcoin mainnet address/)
  })
})

describe('Bitcoin balance and holdings', () => {
  it('sums confirmed and unconfirmed funded minus spent, never below zero', () => {
    expect(
      satsBalance({
        chain_stats: { funded_txo_sum: 300_000_000, spent_txo_sum: 100_000_000 },
        mempool_stats: { funded_txo_sum: 5_000, spent_txo_sum: 0 }
      })
    ).toBe(200_005_000)
    expect(satsBalance({ chain_stats: { funded_txo_sum: 1, spent_txo_sum: 5 } })).toBe(0)
    expect(satsBalance(null)).toBe(0)
  })

  it('turns sats into one native BTC holding priced in USD', () => {
    expect(bitcoinHoldings(150_000_000, 50_000)).toEqual([
      { symbol: 'BTC', units: 1.5, price: 50_000, usd: 75_000, native: true }
    ])
    expect(bitcoinHoldings(0, 50_000)).toEqual([])
    // A failed price read keeps the units and values the holding at 0.
    expect(bitcoinHoldings(100_000_000, 0)[0]).toMatchObject({ units: 1, price: 0, usd: 0 })
  })
})

describe('mapEsploraTx', () => {
  const me = BECH32
  const other = 'bc1qxy2kgdygjrsqtzq2n0yrf2493p83kkfjhx0wlh'

  it('reports a receive as the outputs paying the address', () => {
    const post = mapEsploraTx(
      {
        txid: 'aa',
        vin: [{ prevout: { scriptpubkey_address: other, value: 300_000 } }],
        vout: [
          { scriptpubkey_address: me, value: 120_000 },
          { scriptpubkey_address: other, value: 170_000 }
        ],
        status: { confirmed: true, block_time: 1_700_000_000 }
      },
      me,
      'trezor'
    )
    expect(post).toMatchObject({
      id: 'aa',
      provider: 'trezor',
      channel: me,
      text: 'Received 0.0012 BTC',
      createdAt: 1_700_000_000,
      url: 'https://mempool.space/tx/aa'
    })
  })

  it('reports a send net of change, and marks unconfirmed ones', () => {
    const post = mapEsploraTx(
      {
        txid: 'bb',
        vin: [{ prevout: { scriptpubkey_address: me, value: 1_000_000 } }],
        vout: [
          { scriptpubkey_address: other, value: 600_000 },
          { scriptpubkey_address: me, value: 390_000 }
        ],
        status: { confirmed: false }
      },
      me,
      'exodus',
      42
    )
    expect(post?.text).toBe('[unconfirmed] Sent 0.0061 BTC')
    expect(post?.createdAt).toBe(42)
  })

  it('drops entries without a txid', () => {
    expect(mapEsploraTx({}, me, 'trezor')).toBeNull()
  })
})

describe('walletChainFamily', () => {
  it('routes each address format to its engine', () => {
    expect(walletChainFamily(EVM)).toBe('evm')
    expect(walletChainFamily(BECH32)).toBe('bitcoin')
    expect(walletChainFamily(LEGACY)).toBe('bitcoin')
    expect(walletChainFamily(P2SH)).toBe('bitcoin')
    expect(walletChainFamily(SOL)).toBe('solana')
    expect(walletChainFamily('cosmos1abc')).toBeNull()
    expect(walletChainFamily('')).toBeNull()
  })
})

describe('multi-chain venues', () => {
  it('refuse a format the wallet does not hold, before any network call', async () => {
    await expect(WATCH_WALLET_PROVIDERS.backpack!.fetchAccount!({ providerId: 'backpack', apiKey: BECH32 })).rejects.toThrow(
      /Backpack public address — supported formats: Solana \(base58\), EVM/
    )
    await expect(WATCH_WALLET_PROVIDERS.trezor!.validate!({ apiKey: 'cosmos1abc', meta: {} })).rejects.toThrow(/supported formats/)
  })

  it('ask for an address when the connection has none', async () => {
    await expect(WATCH_WALLET_PROVIDERS.exodus!.fetchPositions!(null)).rejects.toThrow(/Add a wallet address to this Exodus/)
  })

  it('keep history() and subscribe() pointed at the account surfaces', () => {
    const p = WATCH_WALLET_PROVIDERS.bitget_wallet!
    expect(() => p.fetchHistory({ symbol: 'BTC', interval: '1h' } as never, null)).toThrow(/watch-only wallet/)
    let err = ''
    p.subscribe({ symbol: 'BTC' } as never, null, () => {}, (e) => (err = String(e)))
    expect(err).toMatch(/watch-only wallet/)
  })
})

describe('Phantom after the Solana factory refactor', () => {
  it('keeps its identity and extension pairing; Solflare is paste-only', () => {
    expect(phantom.id).toBe('phantom')
    expect(typeof phantom.pairWallet).toBe('function')
    expect(WATCH_WALLET_PROVIDERS.solflare!.id).toBe('solflare')
    expect(WATCH_WALLET_PROVIDERS.solflare!.pairWallet).toBeUndefined()
  })
})

describe('catalog and registry wiring', () => {
  const ids = ['rainbow', 'rabby', 'safe', 'solflare', 'trezor', 'exodus', 'backpack', 'bitget_wallet']

  it('registers every venue under its own id, keyed and watch-only', () => {
    for (const id of ids) {
      const p = PROVIDERS[id]
      expect(p?.id, id).toBe(id)
      expect(p?.requiresKey, id).toBe(true)
      expect(p?.scopes, id).toEqual(['data'])
      expect(p?.pairWallet, id).toBeUndefined()
    }
  })

  it('marks them available with an address field in the apiKey slot and their docs', () => {
    for (const id of ids) {
      const v = getVenue(id)
      expect(v?.status, id).toBe('available')
      expect(v?.auth?.fields?.[0]?.key, id).toBe('apiKey')
      expect(v?.docs, id).toEqual(['watch_wallets/WATCH_WALLETS.md'])
      expect(v?.chains, id).not.toContain('bnb')
    }
    expect(getVenue('solflare')?.auth?.fields).toHaveLength(1)
    for (const id of ['rainbow', 'trezor']) expect(getVenue(id)?.auth?.fields?.[1]?.key, id).toBe('chain')
  })

  it('reads Cosmos (Keplr) and Starknet (Argent) with their own engines', () => {
    expect(getVenue('keplr')?.status).toBe('available')
    expect(getVenue('argent')?.status).toBe('available')
  })
})

// @vitest-environment node
//
// Pure-logic tests for the MetaMask watch-only wallet connector: the
// browser-safe mappers in app/connections/providers/metamask.ts and the shared
// wallet helpers in providers/lib/wallet.ts, plus catalog/registry wiring.
// Blockscout is keyless and CORS `*` (no proxy, no signing), so the network
// section is integration-only; the deterministic helpers are here.

import { describe, it, expect } from 'vitest'
import {
  metamask,
  METAMASK_CHAINS,
  metamaskChain,
  chainFromChainId,
  EVM_CHAIN_IDS,
  normalizeEvmAddress,
  unitsFromRaw,
  mapBlockscoutToken,
  nativeHolding
} from '~/connections/providers/metamask'
import {
  shortAddress,
  sortHoldings,
  walletAccountSummary,
  walletPosition,
  type WalletHolding
} from '~/connections/providers/lib/wallet'
import { isUserRejection } from '~/connections/providers/lib/injectedWallets'
import { PROVIDERS, DIRECT_FLAG_KEYS, DIRECT_BLOCKED_VENUES } from '~/connections'
import { getVenue } from '~/connections/connectionCatalog'

const ADDRESS = '0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045'

describe('normalizeEvmAddress', () => {
  it('accepts a 0x…40-hex address and lowercases it', () => {
    expect(normalizeEvmAddress(ADDRESS)).toBe(ADDRESS.toLowerCase())
    expect(normalizeEvmAddress(`  ${ADDRESS}  `)).toBe(ADDRESS.toLowerCase())
  })

  it('rejects anything else with guidance', () => {
    for (const bad of ['', 'vitalik.eth', '0x1234', ADDRESS + 'ff', ADDRESS.slice(2)]) {
      expect(() => normalizeEvmAddress(bad)).toThrow(/valid EVM wallet address/)
    }
  })
})

describe('metamaskChain', () => {
  it('defaults to Ethereum when meta has no chain', () => {
    expect(metamaskChain(undefined).id).toBe('ethereum')
    expect(metamaskChain({}).id).toBe('ethereum')
    expect(metamaskChain({ chain: '' }).id).toBe('ethereum')
  })

  it('resolves every offered chain', () => {
    for (const id of Object.keys(METAMASK_CHAINS)) {
      expect(metamaskChain({ chain: id }).id).toBe(id)
    }
  })

  it('throws on an unknown chain instead of silently reading the wrong one', () => {
    expect(() => metamaskChain({ chain: 'dogechain' })).toThrow(/Unknown MetaMask network/)
  })
})

describe('chainFromChainId (wallet pairing)', () => {
  it('maps every supported EIP-155 id to a chain the connector can read', () => {
    for (const [hex, id] of Object.entries(EVM_CHAIN_IDS)) {
      expect(chainFromChainId(hex)).toBe(id)
      expect(METAMASK_CHAINS[id]).toBeDefined()
    }
    expect(chainFromChainId('0X89')).toBe('polygon')
  })

  it('falls back to Ethereum for unknown or missing ids', () => {
    expect(chainFromChainId('0x38')).toBe('ethereum')
    expect(chainFromChainId(null)).toBe('ethereum')
    expect(chainFromChainId(undefined)).toBe('ethereum')
  })
})

describe('unitsFromRaw', () => {
  it('scales a raw integer amount by its decimals (string inputs, like Blockscout)', () => {
    expect(unitsFromRaw('1000000000000000000', '18')).toBe(1)
    expect(unitsFromRaw('1500000', '6')).toBe(1.5)
    expect(unitsFromRaw('42', '0')).toBe(42)
  })

  it('returns null on unusable input', () => {
    expect(unitsFromRaw('100', null)).toBeNull()
    expect(unitsFromRaw('100', '-1')).toBeNull()
    expect(unitsFromRaw('nope', '18')).toBeNull()
    expect(unitsFromRaw('-5', '18')).toBeNull()
  })
})

describe('mapBlockscoutToken (spam filter)', () => {
  const usdc = {
    value: '2500000000',
    token: { symbol: 'USDC', decimals: '6', exchange_rate: '1.0', type: 'ERC-20', name: 'USD Coin' }
  }

  it('maps a priced ERC-20 balance to a holding', () => {
    expect(mapBlockscoutToken(usdc)).toEqual({ symbol: 'USDC', units: 2500, price: 1, usd: 2500 })
  })

  it('drops unpriced tokens (airdrop spam has no exchange_rate)', () => {
    expect(mapBlockscoutToken({ ...usdc, token: { ...usdc.token, exchange_rate: null } })).toBeNull()
  })

  it('drops non-ERC-20 (NFTs), missing symbols, and zero balances', () => {
    expect(mapBlockscoutToken({ ...usdc, token: { ...usdc.token, type: 'ERC-721' } })).toBeNull()
    expect(mapBlockscoutToken({ ...usdc, token: { ...usdc.token, symbol: '' } })).toBeNull()
    expect(mapBlockscoutToken({ ...usdc, value: '0' })).toBeNull()
    expect(mapBlockscoutToken({})).toBeNull()
  })
})

describe('nativeHolding', () => {
  it('maps wei + exchange rate to the chain coin holding', () => {
    const h = nativeHolding({ coin_balance: '2000000000000000000', exchange_rate: '1948.1' }, METAMASK_CHAINS.ethereum!)
    expect(h).toEqual({ symbol: 'ETH', units: 2, price: 1948.1, usd: 3896.2, native: true })
  })

  it('is null for an empty (or never-seen / 404) address', () => {
    expect(nativeHolding({ coin_balance: '0' }, METAMASK_CHAINS.ethereum!)).toBeNull()
    expect(nativeHolding(null, METAMASK_CHAINS.ethereum!)).toBeNull()
  })

  it('uses the chain-specific native symbol', () => {
    const h = nativeHolding({ coin_balance: '1000000000000000000', exchange_rate: '0.5' }, METAMASK_CHAINS.polygon!)
    expect(h?.symbol).toBe('POL')
  })
})

describe('shared wallet helpers', () => {
  const holdings: WalletHolding[] = [
    { symbol: 'ETH', units: 2, price: 2000, usd: 4000, native: true },
    { symbol: 'USDC', units: 1000, price: 1, usd: 1000 },
    { symbol: 'JUNK', units: 9999, price: 0, usd: 0 }
  ]

  it('shortAddress abbreviates long addresses only', () => {
    expect(shortAddress(ADDRESS.toLowerCase())).toBe('0xd8da…6045')
    expect(shortAddress('short')).toBe('short')
  })

  it('sortHoldings orders by USD value then units, and caps', () => {
    const sorted = sortHoldings([holdings[1]!, holdings[2]!, holdings[0]!], 2)
    expect(sorted.map((h) => h.symbol)).toEqual(['ETH', 'USDC'])
  })

  it('walletAccountSummary: balance is the native sleeve, nav the whole portfolio, P/L honestly 0', () => {
    const s = walletAccountSummary('metamask', '0xabc', holdings)
    expect(s).toMatchObject({
      provider: 'metamask',
      accountId: '0xabc',
      currency: 'USD',
      balance: 4000,
      nav: 5000,
      unrealizedPL: 0,
      realizedPL: 0,
      openPositionCount: 3
    })
  })

  it('walletPosition: long-only, current price as averagePrice, USD value as capital at work', () => {
    expect(walletPosition('metamask', holdings[1]!)).toEqual({
      provider: 'metamask',
      symbol: 'USDC',
      units: 1000,
      side: 'long',
      averagePrice: 1,
      unrealizedPL: 0,
      realizedPL: 0,
      marginUsed: 1000
    })
  })
})

describe('catalog / registry wiring', () => {
  it('is registered and marks the venue available (BETA) on the Wallets tab', () => {
    expect(PROVIDERS.metamask).toBe(metamask)
    const venue = getVenue('metamask')
    expect(venue?.available).toBe(true)
    expect(venue?.beta).toBe(true)
    expect(venue?.kind).toBe('wallet')
    expect(venue?.capabilities).toEqual(['wallet_tracking'])
  })

  it('serves account + positions but is not a candle source and cannot trade', () => {
    expect(typeof metamask.fetchAccount).toBe('function')
    expect(typeof metamask.fetchPositions).toBe('function')
    expect(metamask.placeOrder).toBeUndefined()
    expect(metamask.closePosition).toBeUndefined()
    expect(metamask.scopes).toEqual(['data'])
    expect(() => metamask.fetchHistory({ symbol: 'ETH' }, null)).toThrow(/watch-only wallet/)
  })

  it('pairs with the installed wallet (drives the Connect button)', () => {
    expect(typeof metamask.pairWallet).toBe('function')
  })

  it('classifies an EIP-1193 declined popup (code 4001) as a user rejection', () => {
    expect(isUserRejection({ code: 4001 })).toBe(true)
    expect(isUserRejection({ code: -32002 })).toBe(false)
    expect(isUserRejection(new Error('boom'))).toBe(false)
  })

  it('is browser-direct keyless (the polymarket shape): no direct flag, not blocked', () => {
    expect('metamask' in DIRECT_FLAG_KEYS).toBe(false)
    expect('metamask' in DIRECT_BLOCKED_VENUES).toBe(false)
  })
})

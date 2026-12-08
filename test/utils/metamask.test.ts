// @vitest-environment node
//
// Pure-logic tests for the EVM watch-only wallet connectors (MetaMask /
// Coinbase Wallet / Trust Wallet): the shared browser-safe mappers in
// providers/lib/evmWallet.ts + providers/lib/wallet.ts, plus catalog/registry
// wiring. Blockscout is keyless and CORS `*` (no proxy, no signing), so the
// network section is integration-only; the deterministic helpers are here.

import { describe, it, expect } from 'vitest'
import {
  EVM_CHAINS,
  EVM_CHAIN_IDS,
  evmChain,
  chainFromChainId,
  normalizeEvmAddress,
  unitsFromRaw,
  mapBlockscoutToken,
  nativeHolding,
  mapBlockscoutTx,
  mergeEvmHoldings,
  mapNftCollection
} from '~/connections/providers/lib/evmWallet'
import { ledger } from '~/connections/providers/ledger'
import {
  shortAddress,
  sortHoldings,
  walletAccountSummary,
  walletPosition,
  type WalletHolding
} from '~/connections/providers/lib/wallet'
import { EVM_WALLET_SPECS, isUserRejection } from '~/connections/providers/lib/injectedWallets'
import { metamask } from '~/connections/providers/metamask'
import { coinbaseWallet } from '~/connections/providers/coinbase-wallet'
import { trustWallet } from '~/connections/providers/trust-wallet'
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

describe('evmChain', () => {
  it('defaults to Ethereum when meta has no chain', () => {
    expect(evmChain(undefined).id).toBe('ethereum')
    expect(evmChain({}).id).toBe('ethereum')
    expect(evmChain({ chain: '' }).id).toBe('ethereum')
  })

  it('resolves every offered chain', () => {
    for (const id of Object.keys(EVM_CHAINS)) {
      expect(evmChain({ chain: id }).id).toBe(id)
    }
  })

  it('offers the two 2026-07 additions (Scroll is deliberately absent — its Blockscout moved to scrollscan)', () => {
    expect(EVM_CHAINS.gnosis?.coin).toBe('xDAI')
    expect(EVM_CHAINS.zksync?.coin).toBe('ETH')
    expect(EVM_CHAINS.scroll).toBeUndefined()
  })

  it('throws on an unknown chain instead of silently reading the wrong one', () => {
    expect(() => evmChain({ chain: 'dogechain' })).toThrow(/Unknown EVM network/)
  })
})

describe('chainFromChainId (wallet pairing)', () => {
  it('maps every supported EIP-155 id to a chain the connector can read', () => {
    for (const [hex, id] of Object.entries(EVM_CHAIN_IDS)) {
      expect(chainFromChainId(hex)).toBe(id)
      expect(EVM_CHAINS[id]).toBeDefined()
    }
    expect(chainFromChainId('0X89')).toBe('polygon')
    expect(chainFromChainId('0x64')).toBe('gnosis')
    expect(chainFromChainId('0x144')).toBe('zksync')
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
    const h = nativeHolding({ coin_balance: '2000000000000000000', exchange_rate: '1948.1' }, EVM_CHAINS.ethereum!)
    expect(h).toEqual({ symbol: 'ETH', units: 2, price: 1948.1, usd: 3896.2, native: true })
  })

  it('is null for an empty (or never-seen / 404) address', () => {
    expect(nativeHolding({ coin_balance: '0' }, EVM_CHAINS.ethereum!)).toBeNull()
    expect(nativeHolding(null, EVM_CHAINS.ethereum!)).toBeNull()
  })

  it('uses the chain-specific native symbol', () => {
    const h = nativeHolding({ coin_balance: '1000000000000000000', exchange_rate: '0.5' }, EVM_CHAINS.polygon!)
    expect(h?.symbol).toBe('POL')
  })
})

describe('mapBlockscoutTx (activity feed)', () => {
  const me = ADDRESS.toLowerCase()
  const other = '0x1111111111111111111111111111111111111117'
  const chain = EVM_CHAINS.ethereum!
  const base = {
    hash: '0xabc123',
    timestamp: '2026-07-27T00:00:00.000000Z',
    from: { hash: me },
    to: { hash: other },
    value: '250000000000000000',
    method: null,
    status: 'ok'
  }

  it('renders an outgoing native transfer', () => {
    const post = mapBlockscoutTx(base, me, chain, 'metamask')
    expect(post).toMatchObject({
      id: '0xabc123',
      provider: 'metamask',
      channel: me,
      text: `Sent 0.25 ETH to ${shortAddress(other)}`,
      url: `${chain.base}/tx/0xabc123`
    })
    expect(post?.createdAt).toBe(Math.floor(Date.parse(base.timestamp) / 1000))
  })

  it('renders an incoming transfer and a valueless contract call', () => {
    const incoming = mapBlockscoutTx({ ...base, from: { hash: other }, to: { hash: me } }, me, chain, 'metamask')
    expect(incoming?.text).toBe(`Received 0.25 ETH from ${shortAddress(other)}`)
    const call = mapBlockscoutTx({ ...base, value: '0', method: 'approve' }, me, chain, 'metamask')
    expect(call?.text).toBe(`Called approve on ${shortAddress(other)}`)
  })

  it('prefixes failed transactions and drops entries without a hash', () => {
    expect(mapBlockscoutTx({ ...base, status: 'error' }, me, chain, 'metamask')?.text).toMatch(/^\[failed\] /)
    expect(mapBlockscoutTx({ ...base, hash: undefined }, me, chain, 'metamask')).toBeNull()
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

  it('walletAccountSummary: balance SUMS every native row (all-chains merge), not just the largest', () => {
    // An `all` chains read merges into several native rows — only same-symbol
    // rows merge, so ETH + POL + xDAI all survive. This used to be a .find(),
    // which reported 4000 and disagreed with the bots' snapshot path.
    const multiChain: WalletHolding[] = [
      { symbol: 'ETH', units: 2, price: 2000, usd: 4000, native: true },
      { symbol: 'POL', units: 500, price: 0.4, usd: 200, native: true },
      { symbol: 'xDAI', units: 50, price: 1, usd: 50, native: true },
      { symbol: 'USDC', units: 1000, price: 1, usd: 1000 }
    ]
    const s = walletAccountSummary('metamask', '0xabc', multiChain)
    expect(s.balance).toBe(4250)
    expect(s.nav).toBe(5250)
  })

  it('walletAccountSummary: balance is 0 when no native row is present', () => {
    const noNative: WalletHolding[] = [{ symbol: 'USDC', units: 10, price: 1, usd: 10 }]
    expect(walletAccountSummary('metamask', '0xabc', noNative).balance).toBe(0)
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

describe('catalog / registry wiring (all EVM wallets)', () => {
  const wallets = [
    { id: 'metamask', provider: metamask },
    { id: 'coinbase_wallet', provider: coinbaseWallet },
    { id: 'trust_wallet', provider: trustWallet }
  ]

  it('each is registered and marks its venue available (not BETA: shipped before the flag) on the Wallets tab', () => {
    for (const { id, provider } of wallets) {
      expect(PROVIDERS[id], id).toBe(provider)
      const venue = getVenue(id)
      expect(venue?.available, id).toBe(true)
      expect(venue?.beta, id).toBe(false)
      expect(venue?.kind, id).toBe('wallet')
      expect(venue?.capabilities, id).toEqual(['wallet_tracking'])
    }
  })

  it('each serves account + positions + activity feed, pairs with its wallet, and cannot trade', () => {
    for (const { id, provider } of wallets) {
      expect(typeof provider.fetchAccount, id).toBe('function')
      expect(typeof provider.fetchPositions, id).toBe('function')
      expect(typeof provider.fetchFeed, id).toBe('function')
      expect(typeof provider.pairWallet, id).toBe('function')
      expect(provider.placeOrder, id).toBeUndefined()
      expect(provider.closePosition, id).toBeUndefined()
      expect(provider.scopes, id).toEqual(['data'])
      expect(() => provider.fetchHistory({ symbol: 'ETH' }, null), id).toThrow(/watch-only wallet/)
    }
  })

  it('has an injected-wallet spec per venue, keyed consistently', () => {
    for (const { id } of wallets) {
      const spec = EVM_WALLET_SPECS[id as keyof typeof EVM_WALLET_SPECS]
      expect(spec?.key, id).toBe(id)
      expect(spec?.installUrl, id).toMatch(/^https:\/\/chromewebstore\.google\.com\//)
    }
    // Only the default wallet may claim a lone unflagged window.ethereum.
    expect(EVM_WALLET_SPECS.metamask.acceptLoneProvider).toBe(true)
    expect(EVM_WALLET_SPECS.coinbase_wallet.acceptLoneProvider).toBeUndefined()
    expect(EVM_WALLET_SPECS.trust_wallet.acceptLoneProvider).toBeUndefined()
  })

  it('is browser-direct keyless (the polymarket shape): no direct flag, not blocked', () => {
    for (const { id } of wallets) {
      expect(id in DIRECT_FLAG_KEYS, id).toBe(false)
      expect(id in DIRECT_BLOCKED_VENUES, id).toBe(false)
    }
  })

  it('classifies an EIP-1193 declined popup (code 4001) as a user rejection', () => {
    expect(isUserRejection({ code: 4001 })).toBe(true)
    expect(isUserRejection({ code: -32002 })).toBe(false)
    expect(isUserRejection(new Error('boom'))).toBe(false)
  })
})

describe('all-chains aggregate + NFT holdings', () => {
  it('mergeEvmHoldings merges same-symbol rows across chains and keeps the native flag', () => {
    const merged = mergeEvmHoldings([
      [{ symbol: 'ETH', units: 1, price: 2000, usd: 2000, native: true }, { symbol: 'USDC', units: 100, price: 1, usd: 100 }],
      [{ symbol: 'ETH', units: 0.5, price: 2000, usd: 1000, native: true }],
      [{ symbol: 'POL', units: 50, price: 0.5, usd: 25, native: true }]
    ])
    const eth = merged.find((h) => h.symbol === 'ETH')
    expect(eth).toMatchObject({ units: 1.5, usd: 3000, price: 2000, native: true })
    expect(merged.map((h) => h.symbol).sort()).toEqual(['ETH', 'POL', 'USDC'])
  })

  it('mapNftCollection maps countable ERC-721/1155 collections and drops junk', () => {
    expect(mapNftCollection({ amount: '3', token: { symbol: 'PUNK', type: 'ERC-721' } }))
      .toEqual({ symbol: 'NFT:PUNK', units: 3, price: 0, usd: 0 })
    expect(mapNftCollection({ amount: '1', token: { name: 'Cool Cats', symbol: null, type: 'ERC-1155' } })?.symbol)
      .toBe('NFT:Cool Cats')
    expect(mapNftCollection({ amount: '1', token: { symbol: 'X', type: 'ERC-20' } })).toBeNull()
    expect(mapNftCollection({ amount: '0', token: { symbol: 'X', type: 'ERC-721' } })).toBeNull()
    expect(mapNftCollection({})).toBeNull()
  })

  it('ledger is a paste-only wallet venue: available, no pairWallet', () => {
    expect(PROVIDERS.ledger).toBe(ledger)
    expect(getVenue('ledger')?.available).toBe(true)
    expect(ledger.pairWallet).toBeUndefined()
    expect(typeof ledger.fetchAccount).toBe('function')
    expect(typeof ledger.fetchFeed).toBe('function')
  })
})

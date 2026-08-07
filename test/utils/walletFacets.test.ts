// The Wallets tab facets — chains + wallet type.
//
// Every wallet connector is identical on every pre-existing facet (kind=wallet,
// venue_type=wallet, region=global, connectivity=rest, one `wallet_tracking`
// capability), so the tab had nothing to filter on. These two carry the only real
// differences: which chains a wallet reaches, and how it is reached.

import { describe, it, expect } from 'vitest'
import {
  CHAINS,
  WALLET_TYPES,
  filterCatalog,
  getCatalog,
  tabWalletFacets,
  validChainsFor,
  validWalletTypesFor
} from '~/connections/connectionCatalog'

const wallets = () => getCatalog().filter((v) => v.kind === 'wallet')

describe('wallet facet vocabularies', () => {
  it('gives every chain and wallet type a label and description', () => {
    expect(CHAINS.length).toBeGreaterThan(1)
    expect(WALLET_TYPES.length).toBeGreaterThan(1)
    for (const e of [...CHAINS, ...WALLET_TYPES]) {
      expect(e.label).toBeTruthy()
      expect(e.description).toBeTruthy()
    }
    // Chain names are brands — prettyLabel would mangle these.
    expect(CHAINS.find((c) => c.id === 'zksync')?.label).toBe('zkSync Era')
    expect(CHAINS.find((c) => c.id === 'optimism')?.label).toBe('OP Mainnet')
  })

  it('covers every value the wallet venues actually declare', () => {
    const knownChain = new Set(CHAINS.map((c) => c.id))
    const knownType = new Set(WALLET_TYPES.map((w) => w.id))
    for (const v of wallets()) {
      expect(v.chains?.length, `${v.id} declares no chains`).toBeGreaterThan(0)
      expect(v.walletTypes?.length, `${v.id} declares no wallet types`).toBeGreaterThan(0)
      for (const c of v.chains ?? []) expect(knownChain).toContain(c)
      for (const w of v.walletTypes ?? []) expect(knownType).toContain(w)
    }
  })
})

describe('filtering wallets', () => {
  it('separates Solana from the EVM-only wallets by chain', () => {
    const solana = filterCatalog({ tab: 'wallets', chains: ['solana'] })
    expect(solana.some((v) => v.id === 'phantom')).toBe(true)
    expect(solana.some((v) => v.id === 'solflare')).toBe(true)
    // A Solana selection must not drag in the wallets that only reach EVM chains.
    expect(solana.some((v) => v.id === 'metamask')).toBe(false)
    expect(solana.some((v) => v.id === 'rabby')).toBe(false)

    const ethereum = filterCatalog({ tab: 'wallets', chains: ['ethereum'] })
    expect(ethereum.length).toBeGreaterThan(1)
    expect(ethereum.some((v) => v.id === 'phantom')).toBe(false)
    expect(ethereum.some((v) => v.id === 'solflare')).toBe(false)
  })

  it('separates the hardware wallets by type', () => {
    const hardware = filterCatalog({ tab: 'wallets', walletTypes: ['hardware'] })
    expect(hardware.map((v) => v.id).sort()).toEqual(['ledger', 'trezor'])

    const extension = filterCatalog({ tab: 'wallets', walletTypes: ['extension'] })
    expect(extension.length).toBeGreaterThan(1)
    expect(extension.some((v) => v.id === 'ledger')).toBe(false)
    expect(extension.some((v) => v.id === 'trezor')).toBe(false)
  })

  it('unions within a facet and intersects across facets', () => {
    // Every wallet we ship reaches Ethereum or Solana (or both), so the union of
    // the two covers the tab.
    const both = filterCatalog({ tab: 'wallets', chains: ['solana', 'ethereum'] })
    expect(both.length).toBe(wallets().length)

    // Solana AND hardware is Trezor alone — Ledger is watched on EVM chains only.
    expect(
      filterCatalog({ tab: 'wallets', chains: ['solana'], walletTypes: ['hardware'] }).map((v) => v.id)
    ).toEqual(['trezor'])
    expect(
      filterCatalog({ tab: 'wallets', chains: ['ethereum'], walletTypes: ['hardware'] }).map((v) => v.id).sort()
    ).toEqual(['ledger', 'trezor'])
    // Cosmos is Keplr's alone, and it is not a hardware wallet.
    expect(filterCatalog({ tab: 'wallets', chains: ['cosmos'] }).map((v) => v.id)).toEqual(['keplr'])
    expect(filterCatalog({ tab: 'wallets', chains: ['cosmos'], walletTypes: ['hardware'] })).toEqual([])
  })

  it('leaves non-wallet venues untouched by a chain filter', () => {
    // No market/db/social venue declares chains, so filtering by one must not
    // silently drop them from their own tabs — it only ever applies where asked.
    expect(filterCatalog({ tab: 'finance', chains: ['ethereum'] })).toEqual([])
    expect(filterCatalog({ tab: 'finance' }).length).toBeGreaterThan(0)
  })
})

describe('which facets the Wallets tab offers', () => {
  it('offers both wallet facets there', () => {
    const facets = tabWalletFacets('wallets')
    expect(facets.chains.length).toBeGreaterThan(1)
    expect(facets.walletTypes.length).toBeGreaterThan(1)
    for (const c of facets.chains) {
      expect(filterCatalog({ tab: 'wallets', chains: [c.id] }).length).toBeGreaterThan(0)
    }
  })

  it('offers them nowhere else, since no other venue declares them', () => {
    for (const tab of ['finance', 'data', 'socials', 'services', 'apis'] as const) {
      expect(tabWalletFacets(tab)).toEqual({ chains: [], walletTypes: [] })
    }
  })

  it('reports only options that still match under another selection', () => {
    // With hardware picked, only the chains Ledger/Trezor reach stay selectable —
    // Cosmos and Starknet drop out.
    const chains = validChainsFor({ tab: 'wallets', walletTypes: ['hardware'] })
    expect(chains.has('ethereum')).toBe(true)
    expect(chains.has('solana')).toBe(true)
    expect(chains.has('cosmos')).toBe(false)
    expect(chains.has('starknet')).toBe(false)

    // With Cosmos picked (Keplr alone), hardware is impossible.
    const types = validWalletTypesFor({ tab: 'wallets', chains: ['cosmos'] })
    expect(types.has('extension')).toBe(true)
    expect(types.has('hardware')).toBe(false)
  })
})

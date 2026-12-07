// Multi-chain watch-only wallets (Trezor, Exodus, Backpack, Bitget Wallet…):
// apps that hold EVM, Solana and Bitcoin accounts side by side. A connection is
// still ONE public address; its format says which chain it lives on, so the
// venue routes every read to the matching single-chain engine:
//   0x + 40 hex            → EVM     (./evmWallet, Blockscout; `chain` picks the network)
//   bc1… / 1… / 3… (≤34)   → Bitcoin (./btcWallet, mempool.space)
//   base58, 32–44 chars    → Solana  (../phantom, Jupiter)
// Bitcoin is tested before Solana on purpose: both alphabets overlap, but a
// legacy Bitcoin address is at most 34 characters while a real Solana key is
// 43–44 (only synthetic all-zero program ids are shorter). Each connection is
// watch-only and paste-only — these apps have no injected provider Nexow pairs
// with — and keyless end to end. The `chain` select only affects EVM addresses.

import { isBitcoinAddress, makeBitcoinWalletProvider } from './btcWallet'
import { makeEvmWalletProvider } from './evmWallet'
import { makeSolanaWalletProvider } from '../phantom'
import type { MarketProvider, ProviderConnection } from './types'

export type WalletChainFamily = 'evm' | 'bitcoin' | 'solana'

/** Which engine an address belongs to; null when it matches none. */
export function walletChainFamily(address: string): WalletChainFamily | null {
  const a = (address || '').trim()
  if (/^0x[0-9a-fA-F]{40}$/.test(a)) return 'evm'
  if (isBitcoinAddress(a)) return 'bitcoin'
  if (/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(a)) return 'solana'
  return null
}

export interface MultichainWalletAdapterOpts {
  id: string
  name: string
  description: string
  /** The families this wallet actually holds (an EVM+Solana app refuses bc1…). */
  families: WalletChainFamily[]
}

const FAMILY_LABEL: Record<WalletChainFamily, string> = {
  evm: 'EVM (0x…)',
  bitcoin: 'Bitcoin (bc1…, 1…, 3…)',
  solana: 'Solana (base58)'
}

export function makeMultichainWalletProvider(opts: MultichainWalletAdapterOpts): MarketProvider {
  const base = { id: opts.id, name: opts.name, description: opts.description }
  const engines: Partial<Record<WalletChainFamily, MarketProvider>> = {}
  if (opts.families.includes('evm')) engines.evm = makeEvmWalletProvider(base)
  if (opts.families.includes('bitcoin')) engines.bitcoin = makeBitcoinWalletProvider(base)
  if (opts.families.includes('solana')) engines.solana = makeSolanaWalletProvider(base)
  const accepted = opts.families.map((f) => FAMILY_LABEL[f]).join(', ')

  function engineFor(address: string | null | undefined): MarketProvider {
    const a = (address || '').trim()
    if (!a) {
      throw new Error(`Add a wallet address to this ${opts.name} connection to read its balances and holdings`)
    }
    const family = walletChainFamily(a)
    const engine = family ? engines[family] : undefined
    if (!engine) {
      throw new Error(`Enter a ${opts.name} public address — supported formats: ${accepted}`)
    }
    return engine
  }
  const connEngine = (conn: ProviderConnection | null) => engineFor(conn?.apiKey || conn?.meta?.accountId)
  // Any engine serves the non-wallet surfaces; they all just point the caller
  // at account()/positions().
  const anyEngine = Object.values(engines)[0]!

  // async so a bad address REJECTS like every other provider read (callers
  // await and catch), instead of throwing synchronously.
  return {
    ...base,
    requiresKey: true,
    fields: [],
    scopes: ['data'],
    multiAccount: false,
    validate: async (creds) => engineFor(creds.apiKey).validate!(creds),
    fetchHistory: (params) => anyEngine.fetchHistory(params, null),
    subscribe: (params, conn, cb, onError) => anyEngine.subscribe(params, conn, cb, onError),
    fetchAccount: async (conn) => connEngine(conn).fetchAccount!(conn),
    fetchPositions: async (conn) => connEngine(conn).fetchPositions!(conn),
    fetchFeed: async (params, conn) => connEngine(conn).fetchFeed!(params, conn)
  }
}

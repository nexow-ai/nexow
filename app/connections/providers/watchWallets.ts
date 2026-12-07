// Watch-only wallet venues that need nothing but a pasted PUBLIC address: no
// login, no key, no extension pairing, no signing. Each is the shared engine
// for its chain(s) under its own identity:
//   - Rainbow, Rabby, Safe → EVM (Blockscout), like Ledger.
//   - Solflare             → Solana (Jupiter), like Phantom.
//   - Trezor, Exodus, Backpack, Bitget Wallet → multi-chain: the address format
//     picks EVM, Solana or Bitcoin (mempool.space), see ./lib/multichainWallet.
// Pairing with the Rabby/Rainbow/Solflare extensions is left out on purpose:
// their injected-provider identities were not verified, and guessing one could
// pair the wrong wallet. Pasting the address gives the same read.

import { makeEvmWalletProvider } from './lib/evmWallet'
import { makeMultichainWalletProvider } from './lib/multichainWallet'
import { makeSolanaWalletProvider } from './phantom'
import type { MarketProvider } from './lib/types'

const EVM_READ =
  'native balance, ERC-20 holdings, USD value, and recent activity via Blockscout public APIs. Paste an address; no keys, no signing.'

export const rainbow: MarketProvider = makeEvmWalletProvider({
  id: 'rainbow',
  name: 'Rainbow',
  description: `Watch-only tracking of a Rainbow wallet’s EVM address — ${EVM_READ}`
})

export const rabby: MarketProvider = makeEvmWalletProvider({
  id: 'rabby',
  name: 'Rabby',
  description: `Watch-only tracking of a Rabby wallet’s EVM address — ${EVM_READ}`
})

export const safe: MarketProvider = makeEvmWalletProvider({
  id: 'safe',
  name: 'Safe',
  description: `Watch-only tracking of a Safe (multisig smart account) address — ${EVM_READ}`
})

export const solflare: MarketProvider = makeSolanaWalletProvider({
  id: 'solflare',
  name: 'Solflare',
  description:
    'Watch-only Solana wallet tracking by public address — SOL balance, SPL token holdings, and USD value via Jupiter public APIs. Paste an address; no keys, no signing.'
})

const MULTI_READ =
  'balances, holdings, USD value, and recent activity, keyless (Blockscout for EVM, Jupiter for Solana, mempool.space for Bitcoin). Paste one public address per connection; no keys, no signing.'

export const trezor: MarketProvider = makeMultichainWalletProvider({
  id: 'trezor',
  name: 'Trezor',
  description: `Watch-only tracking of a Trezor hardware wallet account by public address (Bitcoin, EVM or Solana) — ${MULTI_READ}`,
  families: ['bitcoin', 'evm', 'solana']
})

export const exodus: MarketProvider = makeMultichainWalletProvider({
  id: 'exodus',
  name: 'Exodus',
  description: `Watch-only tracking of an Exodus wallet account by public address (Bitcoin, EVM or Solana) — ${MULTI_READ}`,
  families: ['bitcoin', 'evm', 'solana']
})

export const backpack: MarketProvider = makeMultichainWalletProvider({
  id: 'backpack',
  name: 'Backpack',
  description: `Watch-only tracking of a Backpack wallet account by public address (Solana or EVM) — ${MULTI_READ}`,
  families: ['solana', 'evm']
})

export const bitgetWallet: MarketProvider = makeMultichainWalletProvider({
  id: 'bitget_wallet',
  name: 'Bitget Wallet',
  description: `Watch-only tracking of a Bitget Wallet account by public address (Bitcoin, EVM or Solana) — ${MULTI_READ}`,
  families: ['bitcoin', 'evm', 'solana']
})

/** Keyed by venue id, for the registry. */
export const WATCH_WALLET_PROVIDERS: Record<string, MarketProvider> = {
  rainbow,
  rabby,
  safe,
  solflare,
  trezor,
  exodus,
  backpack,
  bitget_wallet: bitgetWallet
}

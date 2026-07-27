// MetaMask — watch-only tracking of an EVM wallet by its PUBLIC address. All
// the EVM machinery (Blockscout reads, chains, holdings/feed mapping, the
// provider assembly) is shared with Coinbase Wallet / Trust Wallet and lives in
// ./lib/evmWallet; this file only supplies MetaMask's identity and pairing
// (EIP-6963 rdns io.metamask, with the legacy window.ethereum fallbacks —
// including accepting a LONE unflagged provider, since wallet in-app browsers
// present that shape and MetaMask is the default EVM wallet).
//
// Watch-only BY DESIGN: pairing asks for the address + current chain, never a
// signature — see ./lib/injectedWallets for the full reasoning.

import { makeEvmWalletProvider } from './lib/evmWallet'
import { EVM_WALLET_SPECS, requestEvmWalletAccount } from './lib/injectedWallets'
import type { MarketProvider } from './lib/types'

export const metamask: MarketProvider = makeEvmWalletProvider({
  id: 'metamask',
  name: 'MetaMask',
  description:
    'Watch-only EVM wallet tracking by public address — native balance, ERC-20 holdings, USD value, and recent activity via Blockscout public APIs (Ethereum, Base, Arbitrum, OP Mainnet, Polygon, Gnosis, zkSync Era). No keys, no signing, no transfers.',
  pair: () => requestEvmWalletAccount(EVM_WALLET_SPECS.metamask)
})

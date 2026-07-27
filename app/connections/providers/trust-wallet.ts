// Trust Wallet — watch-only tracking by public address, EVM chains only (Trust
// itself is multi-chain, but the shared reader speaks Blockscout — see
// ./lib/evmWallet; track Solana holdings with the Phantom connector instead).
// Detection: EIP-6963 rdns com.trustwallet.app, the isTrust/isTrustWallet
// flags, or its dedicated window.trustwallet global. Unlike MetaMask, a lone
// unflagged window.ethereum is NOT accepted — likely a different wallet.

import { makeEvmWalletProvider } from './lib/evmWallet'
import { EVM_WALLET_SPECS, requestEvmWalletAccount } from './lib/injectedWallets'
import type { MarketProvider } from './lib/types'

export const trustWallet: MarketProvider = makeEvmWalletProvider({
  id: 'trust_wallet',
  name: 'Trust Wallet',
  description:
    'Watch-only tracking of a Trust Wallet by public address (EVM chains) — native balance, ERC-20 holdings, USD value, and recent activity via Blockscout public APIs. No keys, no signing, no transfers.',
  pair: () => requestEvmWalletAccount(EVM_WALLET_SPECS.trust_wallet)
})

// Coinbase Wallet — the SELF-CUSTODY wallet, distinct from the Coinbase
// exchange connector (../coinbase). Watch-only tracking by public address; the
// shared EVM machinery lives in ./lib/evmWallet. Detection: EIP-6963 rdns
// com.coinbase.wallet, the isCoinbaseWallet flag, or its dedicated
// window.coinbaseWalletExtension global. Unlike MetaMask, a lone unflagged
// window.ethereum is NOT accepted — that is more likely a different wallet.

import { makeEvmWalletProvider } from './lib/evmWallet'
import { EVM_WALLET_SPECS, requestEvmWalletAccount } from './lib/injectedWallets'
import type { MarketProvider } from './lib/types'

export const coinbaseWallet: MarketProvider = makeEvmWalletProvider({
  id: 'coinbase_wallet',
  name: 'Coinbase Wallet',
  description:
    'Watch-only tracking of a self-custody Coinbase Wallet by public address (separate from the Coinbase exchange) — native balance, ERC-20 holdings, USD value, and recent activity via Blockscout public APIs. No keys, no signing, no transfers.',
  pair: () => requestEvmWalletAccount(EVM_WALLET_SPECS.coinbase_wallet)
})

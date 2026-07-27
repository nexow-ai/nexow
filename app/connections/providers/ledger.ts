// Ledger — watch-only tracking of a Ledger hardware wallet's EVM accounts by
// their PUBLIC addresses. Unlike the extension wallets there is NO injected
// provider to pair with (the keys live on the device; pairing would need
// WebHID + Ledger's transport libraries, or WalletConnect), so this venue has
// no `pair` — the connect form is paste-an-address only. Everything else is
// the shared EVM machinery in ./lib/evmWallet.

import { makeEvmWalletProvider } from './lib/evmWallet'
import type { MarketProvider } from './lib/types'

export const ledger: MarketProvider = makeEvmWalletProvider({
  id: 'ledger',
  name: 'Ledger',
  description:
    'Watch-only tracking of a Ledger hardware wallet’s EVM accounts by public address — native balance, ERC-20 holdings, USD value, and recent activity via Blockscout public APIs. Paste an address; no device pairing, no keys, no signing.',
})

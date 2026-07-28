// The connected Phantom wallet, as one app-wide piece of state.
//
// Two very different surfaces need it and must agree: the SHARE dialog (an author
// naming where their sales get paid) and the CHECKOUT dialog (a buyer paying). Both
// mean the same wallet, so connecting in one shows it connected in the other.
//
// Reconnection is silent on mount — `onlyIfTrusted` never opens a popup, so someone
// who has approved this site before just sees their address, and someone who hasn't
// is never nagged. The heavy Solana libraries are not loaded by any of this; only an
// actual payment pulls them in (app/marketplace/solana.ts).

import {
  PayError,
  connectPhantom,
  disconnectPhantom,
  hasPhantom,
  PHANTOM_INSTALL_URL
} from '~/marketplace/solana'

export interface ChainSettings {
  cluster: 'mainnet-beta' | 'devnet'
  usdcMint: string
  currency: 'USDC'
}

const DEFAULT_CHAIN: ChainSettings = {
  cluster: 'mainnet-beta',
  usdcMint: 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v',
  currency: 'USDC'
}

export function useSolanaWallet() {
  const address = useState<string | null>('nexow-wallet-address', () => null)
  const connecting = useState<boolean>('nexow-wallet-connecting', () => false)
  const error = useState<string | null>('nexow-wallet-error', () => null)
  // Which chain the deployment settles on. Fetched once; the checkout needs the
  // mint before it can build a transfer.
  const chain = useState<ChainSettings>('nexow-wallet-chain', () => ({ ...DEFAULT_CHAIN }))
  const chainLoaded = useState<boolean>('nexow-wallet-chain-loaded', () => false)

  const installed = computed(() => hasPhantom())
  const connected = computed(() => !!address.value)

  async function loadChain(): Promise<ChainSettings> {
    if (chainLoaded.value) return chain.value
    try {
      const data = await $fetch<ChainSettings>('/api/marketplace/config')
      if (data?.usdcMint) chain.value = data
    } catch {
      // Keep the mainnet defaults — a failed config read must not block a purchase
      // on the cluster the vast majority of deployments run.
    }
    chainLoaded.value = true
    return chain.value
  }

  /** Reconnect without a popup if this site is already trusted. Safe to call on
   *  every mount of every surface that shows a wallet. */
  async function restore(): Promise<void> {
    if (address.value || !import.meta.client) return
    address.value = await connectPhantom(true)
  }

  /** Explicit connect — this one may open Phantom's popup. */
  async function connect(): Promise<string | null> {
    if (connecting.value) return address.value
    connecting.value = true
    error.value = null
    try {
      address.value = await connectPhantom(false)
      return address.value
    } catch (err) {
      error.value = err instanceof PayError ? err.code : 'failed'
      return null
    } finally {
      connecting.value = false
    }
  }

  async function disconnect(): Promise<void> {
    await disconnectPhantom()
    address.value = null
    error.value = null
  }

  return {
    address,
    connected,
    connecting,
    error,
    installed,
    chain,
    installUrl: PHANTOM_INSTALL_URL,
    loadChain,
    restore,
    connect,
    disconnect
  }
}

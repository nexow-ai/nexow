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
//
// Three things this owns beyond the address:
//
//   * WHETHER A WALLET IS REACHABLE, as reactive state rather than a snapshot. It was
//     a computed with no reactive dependency, so it answered once, at the first
//     render of the first surface that asked, and never again — a wallet that
//     finished injecting a moment later stayed invisible for the rest of the session.
//
//   * WHAT THE WALLET DOES ON ITS OWN. Accounts get switched and sites get
//     disconnected from inside Phantom, and neither goes through connect(). Without
//     listening, this app would keep naming an address the wallet has already left —
//     as a payout address, which is money.
//
//   * THE MOBILE HAND-OFF. No phone browser can inject a provider, so `installed` is
//     false there for everyone forever, and an install link is the wrong answer. The
//     right one is `openInPhantom()`, which reopens the current URL inside Phantom's
//     in-app browser, where everything else here works unchanged.

import {
  PayError,
  connectPhantom,
  disconnectPhantom,
  hasPhantom,
  isMobileBrowser,
  phantomBrowseUrl,
  waitForPhantom,
  watchPhantomAccount,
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

  /** Is a provider reachable in THIS browser? Reactive, because the answer changes:
   *  injection can land after the first render, and Phantom's in-app browser is a
   *  different browser from the one that opened the link. */
  const installed = useState<boolean>('nexow-wallet-installed', () => false)
  /** A device where no extension can exist. Not a viewport question — see
   *  isMobileBrowser. */
  const mobile = useState<boolean>('nexow-wallet-mobile', () => false)
  /** Detection is per-app, not per-call: every surface calls this composable, and
   *  none of them should be able to wire it twice. */
  const wired = useState<boolean>('nexow-wallet-wired', () => false)
  /** …and the provider's listeners are attached exactly once, whenever it turns up —
   *  which may be at boot, three seconds later, or only when a dialog opens. */
  const bound = useState<boolean>('nexow-wallet-bound', () => false)

  /** Record that a provider exists and start following what it does. Idempotent, so
   *  every path that might be the one to find it can simply call this. */
  function bindProvider(): void {
    installed.value = true
    if (bound.value) return
    bound.value = true
    watchPhantomAccount((next) => { address.value = next })
  }

  if (import.meta.client && !wired.value) {
    wired.value = true
    mobile.value = isMobileBrowser()
    if (hasPhantom()) bindProvider()
    else void waitForPhantom().then((provider) => { if (provider) bindProvider() })
  }

  const connected = computed(() => !!address.value)
  /** Nothing is injected here, but the wallet is one tap away in the Phantom app.
   *  The difference between this and "go install something" is the difference
   *  between a mobile marketplace that works and one that doesn't. */
  const canHandOff = computed(() => !installed.value && mobile.value)
  /** The only honest thing left to offer: a desktop with no extension. */
  const needsInstall = computed(() => !installed.value && !mobile.value)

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
    // Wait for injection first: in Phantom's in-app browser the provider and the
    // page race, and a silent reconnect that loses that race looks to the user like
    // the wallet they are literally standing inside isn't there.
    const provider = await waitForPhantom(1500)
    if (!provider) return
    bindProvider()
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

  /**
   * The link that reopens this exact page inside Phantom's in-app browser.
   *
   * `route.fullPath` is read for its reactivity, not its value: the URL comes from
   * `window.location` (the truth, including anything the router doesn't own), but a
   * computed with no reactive dependency would cache the first address it ever saw.
   * Every marketplace surface is addressable and people move between them with this
   * dialog open, so a frozen link would hand someone off to whichever page they
   * happened to be on when the app booted.
   */
  const route = useRoute()
  const handOffUrl = computed(() => {
    void route.fullPath
    return import.meta.client ? phantomBrowseUrl() : ''
  })

  /**
   * Hand this session over to Phantom's browser. A plain assignment rather than
   * window.open: a universal link opened in a new tab is swallowed by the pop-up
   * blocker on both mobile platforms, and there is nothing to come back to in this
   * tab anyway — the whole point is that the page continues over there.
   */
  function openInPhantom(): void {
    if (!import.meta.client) return
    window.location.href = phantomBrowseUrl()
  }

  return {
    address,
    connected,
    connecting,
    error,
    installed,
    mobile,
    canHandOff,
    needsInstall,
    chain,
    installUrl: PHANTOM_INSTALL_URL,
    handOffUrl,
    openInPhantom,
    loadChain,
    restore,
    connect,
    disconnect
  }
}

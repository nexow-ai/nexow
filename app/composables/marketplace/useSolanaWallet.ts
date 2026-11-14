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
// There are TWO ways to reach a wallet and this composable is the thing that knows
// which one this browser has:
//
//   * an INJECTED PROVIDER — a desktop extension, or Phantom's own in-app browser.
//     Connecting and signing are function calls that resolve in place.
//   * the PHANTOM APP over a deep link — the only option on a phone, where no
//     browser will ever inject a provider. Requests leave through the address bar
//     and the answers arrive on a later page load (app/marketplace/phantomLink.ts).
//
// Everything above `connect()` is written so callers do not have to care which:
// `connect()` either resolves with an address or navigates to the wallet, and the
// address turns up in the same `address` ref either way.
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
//   * THE MOBILE HAND-OFF, still offered as the second answer on a phone:
//     `openInPhantom()` reopens the current URL inside Phantom's in-app browser,
//     where an injected provider exists. The deep link is the better default (the
//     session, the sign-in and the tabs all stay where they are), but the hand-off
//     is the one that works when someone would rather browse from inside the wallet.

import {
  PayError,
  buildTransferForLink,
  connectPhantom,
  disconnectPhantom,
  hasPhantom,
  isMobileBrowser,
  phantomBrowseUrl,
  waitForPhantom,
  watchPhantomAccount,
  PHANTOM_INSTALL_URL
} from '~/marketplace/solana'
import {
  clearPhantomLink,
  connectUrl,
  phantomLinkAddress,
  rememberIntent,
  returnUrl,
  signAndSendUrl,
  signMessageUrl,
  signTransactionUrl,
  type PhantomIntent,
  type PhantomReturn
} from '~/marketplace/phantomLink'
import { absoluteMarketLink } from '~/deeplink/params'
import { base58Encode } from '~/marketplace/base58'
import { activeWallet, onWalletsChanged, solanaWallets, startWalletDiscovery } from '~/wallet/standard'
import { useWalletPicker, walletPickerHosted } from '~/composables/wallet/useWalletPicker'
import type { PayoutLeg } from '~/marketplace/usdc'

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

/** What a payment needs to know to travel to the Phantom app and come back. */
export interface LinkPayInput {
  orderId: string
  assetId: string
  title: string
  sellerWallet: string
  amount: number
  mint: string
  /** The quoted split. The phone signs the SAME bytes an extension would, so the
   *  royalties travel on the deep-link path exactly as they do on the desktop one —
   *  a second assembly here would be a second place for a leg to go missing. */
  payouts?: PayoutLeg[]
}

/** One connect at a time, shared by every caller (a double-tap must not open two
 *  popups) — and bounded: a request Phantom never answers (a popup closed some way it
 *  doesn't report) must not leave every later Connect returning nothing until reload. */
let connectInFlight: Promise<string | null> | null = null
const CONNECT_TIMEOUT_MS = 120_000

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
  /** The wallet's answer to whatever we last asked it over a deep link, parked here
   *  by the return plugin for whichever surface is waiting on it. */
  const linkReturn = useState<PhantomReturn | null>('nexow-phantom-return', () => null)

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
    // Any Wallet Standard wallet (Solflare, MetaMask, Backpack… and Phantom itself)
    // counts as "a wallet is installed", not only Phantom's legacy injection.
    startWalletDiscovery()
    const anyStandard = () => { if (solanaWallets().length) installed.value = true }
    onWalletsChanged(anyStandard)
    anyStandard()
    if (hasPhantom()) bindProvider()
    else {
      // A deep link established before this page load is still live: the wallet is
      // in another app rather than in this browser, and it is still connected.
      if (!address.value) address.value = phantomLinkAddress()
      void waitForPhantom().then((provider) => { if (provider) bindProvider() })
    }
  }

  const connected = computed(() => !!address.value)
  /** No provider here, but the Phantom APP is reachable — so connecting, paying and
   *  signing all still work, by leaving and coming back. */
  const canLink = computed(() => !installed.value && mobile.value)
  /** Nothing is injected here, but the wallet is one tap away in the Phantom app.
   *  The difference between this and "go install something" is the difference
   *  between a mobile marketplace that works and one that doesn't. */
  const canHandOff = computed(() => !installed.value && mobile.value)
  /** The only honest thing left to offer: a desktop with no extension. */
  const needsInstall = computed(() => !installed.value && !mobile.value)
  /** Connected through the Phantom app rather than a provider in this browser. What
   *  makes a request a navigation instead of a function call. */
  const viaLink = computed(() => !installed.value && !!address.value)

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
    if (!provider) {
      address.value = phantomLinkAddress()
      return
    }
    bindProvider()
    address.value = await connectPhantom(true)
  }

  /**
   * Leave for the Phantom app to establish a link. Returns nothing and resolves
   * nothing — the page is on its way out, and the answer arrives on the next load.
   *
   * `resume` says what the connection was FOR. Phantom will not sign anything without
   * a session first, so paying or accepting the terms from a phone that has never
   * linked is two trips; carrying this across the first one is what lets the second
   * start by itself instead of dropping someone on a page that has forgotten why they
   * are there.
   */
  async function startLinkConnect(
    target?: string,
    resume?: PhantomIntent['resume'],
    assetId?: string
  ): Promise<void> {
    if (!import.meta.client) return
    const settings = await loadChain()
    rememberIntent({
      action: 'connect',
      at: Date.now(),
      ...(resume ? { resume } : {}),
      ...(assetId ? { assetId } : {})
    })
    window.location.href = connectUrl(
      settings.cluster,
      returnUrl('connect', target),
      window.location.origin
    )
  }

  /**
   * Explicit connect.
   *
   * With a provider this opens Phantom's popup and resolves with the address. With
   * no provider on a phone it NAVIGATES to the Phantom app and resolves with null —
   * the caller has nothing left to do, because the page is leaving.
   */
  async function connect(): Promise<string | null> {
    if (connectInFlight) return connectInFlight
    // With a picker on screen (the DAO), the person CHOOSES the wallet — Solflare,
    // Phantom, MetaMask… — instead of being sent to Phantom. The one picked earlier
    // is reused without asking again.
    if (!canLink.value && walletPickerHosted()) {
      const current = activeWallet()
      if (current) {
        address.value = current.account.address
        return address.value
      }
      error.value = null
      connecting.value = true
      try {
        const picked = await useWalletPicker().pick()
        if (!picked) error.value = 'rejected'
        return picked
      } finally {
        connecting.value = false
      }
    }
    // A trip to the Phantom app is already leaving (the flag is left set on the way
    // out): a second tap must not start a second one.
    if (canLink.value && connecting.value) return address.value
    error.value = null
    if (canLink.value) {
      // Left true on the way out: the button stays busy for the moment between the
      // tap and the app switch, and this page is about to stop existing anyway.
      connecting.value = true
      try {
        await startLinkConnect()
      } catch (err) {
        error.value = err instanceof PayError ? err.code : 'failed'
        connecting.value = false
      }
      return null
    }
    connecting.value = true
    connectInFlight = (async () => {
      let timer: ReturnType<typeof setTimeout> | null = null
      try {
        const timeout = new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new PayError('failed', 'Phantom did not answer the connect request')), CONNECT_TIMEOUT_MS)
        })
        address.value = await Promise.race([connectPhantom(false), timeout])
        return address.value
      } catch (err) {
        error.value = err instanceof PayError ? err.code : 'failed'
        return null
      } finally {
        if (timer) clearTimeout(timer)
        connecting.value = false
        connectInFlight = null
      }
    })()
    return connectInFlight
  }

  async function disconnect(): Promise<void> {
    if (activeWallet()) await useWalletPicker().disconnect()
    await disconnectPhantom()
    // A linked wallet has no provider to tell; forgetting the session IS the
    // disconnect, and it must happen or the next connect silently reuses it.
    clearPhantomLink()
    address.value = null
    error.value = null
  }

  /**
   * Pay through the Phantom app: build the transfer here, send it there, come back
   * to the listing with a signature.
   *
   * The return trip lands on `/?market=<asset>` rather than wherever the buyer
   * happened to be, because that page can always finish the purchase — it knows how
   * to reopen the checkout, and the checkout finds the stranded receipt and settles
   * it. Anywhere else, "you paid, now what?" would depend on which card was on
   * screen twenty seconds ago.
   */
  async function payViaLink(input: LinkPayInput): Promise<void> {
    if (!import.meta.client) return
    const payer = phantomLinkAddress()
    if (!payer) {
      await startLinkConnect(
        absoluteMarketLink(input.assetId, window.location.origin),
        'pay',
        input.assetId
      )
      return
    }
    const transaction = await buildTransferForLink(
      {
        sellerWallet: input.sellerWallet,
        amount: input.amount,
        orderId: input.orderId,
        mint: input.mint,
        payouts: input.payouts
      },
      payer
    )
    rememberIntent({
      action: 'pay',
      at: Date.now(),
      orderId: input.orderId,
      assetId: input.assetId,
      title: input.title
    })
    window.location.href = signAndSendUrl(
      transaction,
      returnUrl('pay', absoluteMarketLink(input.assetId, window.location.origin))
    )
  }

  /** Sign a message through the Phantom app — the seller terms, or the DAO's
   *  membership message. Returns to the page it left, marked with `action`. */
  async function signMessageViaLink(
    message: string,
    wallet: string,
    version: number,
    action: 'terms' | 'daoJoin' = 'terms'
  ): Promise<void> {
    if (!import.meta.client) return
    if (!phantomLinkAddress()) {
      await startLinkConnect(undefined, action)
      return
    }
    rememberIntent({ action, at: Date.now(), wallet, version })
    window.location.href = signMessageUrl(message, returnUrl(action))
  }

  /**
   * Have the Phantom app SIGN (not send) a transaction the server built — the DAO's
   * sponsored vote, which Nexow's fee payer co-signs and broadcasts. `transaction` is
   * base64 as the API hands it out; Phantom speaks base58. The signed transaction
   * comes back on the return load as `linkReturn.transaction`.
   */
  async function signTransactionViaLink(
    transaction: string,
    intent: { wallet: string; proposalId: string; voteId: string; choice: 'approve' | 'deny' | 'veto' }
  ): Promise<void> {
    if (!import.meta.client) return
    if (!phantomLinkAddress()) throw new PayError('noWallet', 'phantom link not established')
    const bytes = Uint8Array.from(atob(transaction), c => c.charCodeAt(0))
    rememberIntent({ action: 'daoVote', at: Date.now(), ...intent })
    window.location.href = signTransactionUrl(base58Encode(bytes), returnUrl('daoVote'))
  }

  /** Take the wallet's pending answer, if it was for `action`. Consuming it is the
   *  point: two surfaces must never both act on one reply. */
  function takeLinkReturn(action: PhantomReturn['action']): PhantomReturn | null {
    const pending = linkReturn.value
    if (!pending || pending.action !== action) return null
    linkReturn.value = null
    return pending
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
    canLink,
    canHandOff,
    needsInstall,
    viaLink,
    chain,
    installUrl: PHANTOM_INSTALL_URL,
    handOffUrl,
    linkReturn,
    openInPhantom,
    loadChain,
    restore,
    connect,
    linkConnect: startLinkConnect,
    disconnect,
    payViaLink,
    signMessageViaLink,
    signTransactionViaLink,
    takeLinkReturn
  }
}

// Injected browser-wallet detection + pairing for the WALLET connectors. A real
// wallet (MetaMask extension, Phantom extension, or a wallet app's in-app
// browser on mobile) injects a provider object into the page; pairing asks THAT
// provider for the user's address, so the wallet shows its own approval popup
// and the user never types anything. This runs in the main app (not the widget
// sandbox, whose iframe never sees window.ethereum).
//
// READ-ONLY BY DESIGN. The only requests ever made are eth_requestAccounts /
// eth_chainId (EVM) and connect() (Phantom) — address + chain. No signing, no
// transactions, no permissions beyond the address. The paired address is then
// stored like a pasted one, and data reads continue through the public indexer
// APIs (Blockscout / Jupiter) — an injected provider can't enumerate token
// holdings anyway.
//
// EVM discovery follows EIP-6963 (multi-wallet announce events) so MetaMask is
// found even when several extensions are installed, with a legacy
// window.ethereum fallback (including its non-standard `providers` array).
//
// The provider graph is ALSO typechecked under the server tsconfig (the Nitro
// proxies import provider modules), which has no DOM lib — so this file reaches
// the page through a locally-typed globalThis instead of `window`, and every
// entry point is guarded by import.meta.client.

/** The slice of an EIP-1193 provider we use. */
export interface Eip1193Provider {
  request: (args: { method: string; params?: unknown[] }) => Promise<unknown>
  isMetaMask?: boolean
  providers?: Eip1193Provider[]
}

/** One EIP-6963 announcement: wallet identity + its provider. */
interface Eip6963Detail {
  info?: { rdns?: string; name?: string }
  provider?: Eip1193Provider
}

/** The slice of Phantom's injected Solana provider we use. */
export interface PhantomProvider {
  isPhantom?: boolean
  connect: (opts?: { onlyIfTrusted?: boolean }) => Promise<{ publicKey: { toString(): string } }>
}

/** Chrome Web Store listings — Add to Chrome installs the extension in Chromium browsers. */
export const PHANTOM_INSTALL_URL =
  'https://chromewebstore.google.com/detail/phantom/bfnaelmomeimhlpmgjnjophhpkkoljpa'
export const METAMASK_INSTALL_URL =
  'https://chromewebstore.google.com/detail/metamask/nkbihfbeogaeaoehlefnkodbefgpgknn'

/**
 * sessionStorage stage machine for missing-wallet recovery, keyed per wallet
 * (`nexow-<wallet>-stage`) and shared by Phantom and MetaMask:
 *   (empty) → reload (stale tab after install) → 'reloaded'
 *   'reloaded' → open Chrome Web Store → 'store'
 *   'store' → reload again (fresh inject) → 'store-reloaded'
 *   'store-reloaded' → give up with a clear error
 */
const walletStageKey = (wallet: string) => `nexow-${wallet}-stage`
/** sessionStorage: after a recovery reload, auto-retry that venue's Connect. */
const walletRetryPairKey = (wallet: string) => `nexow-${wallet}-retry-pair`

type WalletRecoveryStage = 'reloaded' | 'store' | 'store-reloaded'

/** How long to poll for a late Phantom inject before giving up. */
const PHANTOM_DETECT_WAIT_MS = 1000
const PHANTOM_DETECT_POLL_MS = 50

/** Thrown when no wallet is injected. Pairing opens the install URL and callers
 *  should treat this as a redirect, not a hard failure banner. */
export class WalletNotDetectedError extends Error {
  readonly installUrl: string
  constructor(walletName: string, installUrl: string) {
    super(`${walletName} not detected`)
    this.name = 'WalletNotDetectedError'
    this.installUrl = installUrl
  }
}

/** Thrown when the page is about to reload so a just-installed extension can
 *  inject — callers should stay quiet (no error banner). */
export class WalletPageReloadError extends Error {
  constructor() {
    super('Reloading to pick up the wallet extension')
    this.name = 'WalletPageReloadError'
  }
}

/** The wallet-relevant slice of the page's global scope. */
interface WalletGlobals {
  ethereum?: Eip1193Provider
  phantom?: { solana?: PhantomProvider }
  solana?: PhantomProvider
  open: (url?: string, target?: string, features?: string) => Window | null
  sessionStorage?: {
    getItem: (key: string) => string | null
    setItem: (key: string, value: string) => void
    removeItem: (key: string) => void
  }
  location?: { reload: () => void; hostname: string; protocol: string }
  addEventListener: (type: string, cb: (e: unknown) => void) => void
  removeEventListener: (type: string, cb: (e: unknown) => void) => void
  dispatchEvent: (e: Event) => boolean
}

/** The page globals, or null outside the browser. */
function pageGlobals(): WalletGlobals | null {
  return import.meta.client ? (globalThis as unknown as WalletGlobals) : null
}

/** EIP-6963 wallets announce asynchronously after a request event; this is how
 *  long we wait for them before falling back to window.ethereum. */
const EIP6963_WAIT_MS = 250

/** Wallets reject a declined popup with EIP-1193 code 4001. */
export function isUserRejection(err: unknown): boolean {
  const code = (err as { code?: number })?.code
  return code === 4001
}

/** Discover the MetaMask provider: EIP-6963 announcements first (matching the
 *  io.metamask rdns / isMetaMask flag), then the legacy window.ethereum shapes.
 *  Null when nothing suitable is injected. */
export async function detectMetaMaskProvider(): Promise<Eip1193Provider | null> {
  const page = pageGlobals()
  if (!page) return null
  const announced: Eip6963Detail[] = []
  const onAnnounce = (e: unknown) => {
    const detail = (e as { detail?: Eip6963Detail }).detail
    if (detail?.provider) announced.push(detail)
  }
  page.addEventListener('eip6963:announceProvider', onAnnounce)
  page.dispatchEvent(new Event('eip6963:requestProvider'))
  await new Promise((r) => setTimeout(r, EIP6963_WAIT_MS))
  page.removeEventListener('eip6963:announceProvider', onAnnounce)

  const byRdns = announced.find((d) => d.info?.rdns?.startsWith('io.metamask'))?.provider
  if (byRdns) return byRdns
  const byFlag = announced.find((d) => d.provider?.isMetaMask)?.provider
  if (byFlag) return byFlag

  const eth = page.ethereum
  if (!eth) return null
  // Multiple extensions multiplex through a `providers` array on the shared slot.
  const multiplexed = eth.providers?.find((p) => p.isMetaMask)
  if (multiplexed) return multiplexed
  // A lone injected provider is acceptable even without the MetaMask flag (the
  // in-app browsers of several wallets present this shape).
  return eth
}

/** How long to keep re-running EIP-6963 discovery for a late MetaMask inject
 *  (each detect pass already waits EIP6963_WAIT_MS for announcements). */
const METAMASK_DETECT_WAIT_MS = 1000

/** detectMetaMaskProvider with a grace window for a just-injected extension
 *  (right after the post-install reload the announce can lag the first pass). */
async function detectMetaMaskWithGrace(): Promise<Eip1193Provider | null> {
  const deadline = Date.now() + METAMASK_DETECT_WAIT_MS
  for (;;) {
    const provider = await detectMetaMaskProvider()
    if (provider) return provider
    if (Date.now() >= deadline) return null
  }
}

/** Ask the detected EVM wallet for its accounts + current chain. A missing
 *  wallet runs the same staged recovery as Phantom: reload the stale tab, then
 *  open the Chrome Web Store, then reload once more before giving up. (No
 *  origin gate here — unlike Phantom, MetaMask's content script also injects on
 *  plain-http origins.) Throws with guidance when the user declines the popup. */
export async function requestEvmAccount(): Promise<{ address: string; chainId: string | null }> {
  const page = pageGlobals()
  const provider = await detectMetaMaskWithGrace()
  if (!provider) {
    if (!page) {
      throw new WalletNotDetectedError('MetaMask', METAMASK_INSTALL_URL)
    }

    const stage = walletStage(page, 'metamask')
    // Extension often already installed but this document is stale — reload first.
    if (stage === null) reloadForWalletInject(page, 'metamask', 'reloaded')
    // Still missing after reload → Chrome Web Store install.
    if (stage === 'reloaded') {
      setWalletStage(page, 'metamask', 'store')
      page.open(METAMASK_INSTALL_URL, '_blank', 'noopener,noreferrer')
      throw new WalletNotDetectedError('MetaMask', METAMASK_INSTALL_URL)
    }
    // User installed from the store; reload so the content script injects.
    if (stage === 'store') reloadForWalletInject(page, 'metamask', 'store-reloaded')

    clearWalletInstallFlags(page, 'metamask')
    throw new Error(
      'MetaMask still isn’t available on this page — unlock the extension, refresh, then try again (or open Nexow inside your wallet app’s browser)'
    )
  }
  if (page) clearWalletInstallFlags(page, 'metamask')
  let accounts: unknown
  try {
    accounts = await provider.request({ method: 'eth_requestAccounts' })
  } catch (err) {
    if (isUserRejection(err)) throw new Error('Connection request was declined in the wallet')
    throw err
  }
  const address = Array.isArray(accounts) ? String(accounts[0] ?? '') : ''
  if (!address) throw new Error('The wallet returned no account — unlock it and try again')
  const chainId = await provider
    .request({ method: 'eth_chainId' })
    .then((v) => (typeof v === 'string' ? v : null))
    .catch(() => null)
  return { address, chainId }
}

/** Snapshot read of Phantom's injected Solana provider (no wait). */
function readPhantomProvider(page: WalletGlobals): PhantomProvider | null {
  const ph = page.phantom?.solana
  // Prefer window.phantom.solana; accept a connect()-able provider even if the
  // isPhantom flag is briefly missing during inject.
  if (ph && typeof ph.connect === 'function' && (ph.isPhantom !== false)) {
    if (ph.isPhantom || page.phantom) return ph
  }
  const legacy = page.solana
  if (legacy?.isPhantom && typeof legacy.connect === 'function') return legacy
  return null
}

/** Phantom only injects on https / localhost / 127.0.0.1 — never plain http to a LAN host. */
function phantomCanInjectHere(page: WalletGlobals): boolean {
  const loc = page.location
  if (!loc) return true
  if (loc.protocol === 'https:') return true
  return loc.hostname === 'localhost' || loc.hostname === '127.0.0.1'
}

function clearWalletInstallFlags(page: WalletGlobals, wallet: string) {
  page.sessionStorage?.removeItem(walletStageKey(wallet))
  page.sessionStorage?.removeItem(walletRetryPairKey(wallet))
}

function walletStage(page: WalletGlobals, wallet: string): WalletRecoveryStage | null {
  const v = page.sessionStorage?.getItem(walletStageKey(wallet))
  if (v === 'reloaded' || v === 'store' || v === 'store-reloaded') return v
  return null
}

function setWalletStage(page: WalletGlobals, wallet: string, stage: WalletRecoveryStage) {
  page.sessionStorage?.setItem(walletStageKey(wallet), stage)
}

function reloadForWalletInject(page: WalletGlobals, wallet: string, nextStage: WalletRecoveryStage): never {
  setWalletStage(page, wallet, nextStage)
  page.sessionStorage?.setItem(walletRetryPairKey(wallet), '1')
  page.location?.reload()
  throw new WalletPageReloadError()
}

/**
 * True once after a post-install reload — VenueDetail should auto-click Connect
 * so the user doesn't have to click a third time. Keyed by the venue/wallet id.
 */
export function consumeWalletPairRetry(wallet: string): boolean {
  const page = pageGlobals()
  if (!page?.sessionStorage) return false
  if (page.sessionStorage.getItem(walletRetryPairKey(wallet)) !== '1') return false
  page.sessionStorage.removeItem(walletRetryPairKey(wallet))
  return true
}

/** Discover Phantom's injected Solana provider, polling briefly for a late inject. */
export async function detectPhantomProvider(): Promise<PhantomProvider | null> {
  const page = pageGlobals()
  if (!page) return null
  const deadline = Date.now() + PHANTOM_DETECT_WAIT_MS
  for (;;) {
    const found = readPhantomProvider(page)
    if (found) return found
    if (Date.now() >= deadline) return null
    await new Promise((r) => setTimeout(r, PHANTOM_DETECT_POLL_MS))
  }
}

/** Ask Phantom for the wallet's public key via its own approval popup. */
export async function requestPhantomAccount(): Promise<{ address: string }> {
  const page = pageGlobals()
  const provider = await detectPhantomProvider()
  if (!provider) {
    if (!page) {
      throw new WalletNotDetectedError('Phantom', PHANTOM_INSTALL_URL)
    }
    if (!phantomCanInjectHere(page)) {
      throw new Error(
        'Phantom can’t inject on this origin — open Nexow on https://, http://localhost, or http://127.0.0.1, then try again'
      )
    }

    const stage = walletStage(page, 'phantom')
    // Extension often already installed but this document is stale — reload first.
    if (stage === null) reloadForWalletInject(page, 'phantom', 'reloaded')
    // Still missing after reload → Chrome Web Store install.
    if (stage === 'reloaded') {
      setWalletStage(page, 'phantom', 'store')
      page.open(PHANTOM_INSTALL_URL, '_blank', 'noopener,noreferrer')
      throw new WalletNotDetectedError('Phantom', PHANTOM_INSTALL_URL)
    }
    // User installed from the store; reload so the content script injects.
    if (stage === 'store') reloadForWalletInject(page, 'phantom', 'store-reloaded')

    clearWalletInstallFlags(page, 'phantom')
    throw new Error(
      'Phantom still isn’t available on this page — unlock the extension, confirm you’re on https/localhost, refresh, then try again'
    )
  }
  if (page) clearWalletInstallFlags(page, 'phantom')
  try {
    const res = await provider.connect()
    const address = res?.publicKey?.toString() ?? ''
    if (!address) throw new Error('Phantom returned no account — unlock it and try again')
    return { address }
  } catch (err) {
    if (isUserRejection(err)) throw new Error('Connection request was declined in Phantom')
    throw err
  }
}

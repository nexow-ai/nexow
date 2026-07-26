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

/** The wallet-relevant slice of the page's global scope. */
interface WalletGlobals {
  ethereum?: Eip1193Provider
  phantom?: { solana?: PhantomProvider }
  solana?: PhantomProvider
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

/** Ask the detected EVM wallet for its accounts + current chain. Throws with
 *  guidance when no wallet is injected or the user declines the popup. */
export async function requestEvmAccount(): Promise<{ address: string; chainId: string | null }> {
  const provider = await detectMetaMaskProvider()
  if (!provider) {
    throw new Error(
      'No browser wallet detected — install the MetaMask extension (or open Nexow inside your wallet app’s browser), then try again'
    )
  }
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

/** Discover Phantom's injected Solana provider. */
export function detectPhantomProvider(): PhantomProvider | null {
  const page = pageGlobals()
  if (!page) return null
  const ph = page.phantom?.solana
  if (ph?.isPhantom) return ph
  return page.solana?.isPhantom ? page.solana : null
}

/** Ask Phantom for the wallet's public key via its own approval popup. */
export async function requestPhantomAccount(): Promise<{ address: string }> {
  const provider = detectPhantomProvider()
  if (!provider) {
    throw new Error(
      'Phantom not detected — install the Phantom extension (or open Nexow inside the Phantom app’s browser), then try again'
    )
  }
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

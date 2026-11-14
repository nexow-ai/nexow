// Solana wallets, through the Wallet Standard (https://github.com/wallet-standard).
//
// Every modern Solana wallet — Phantom, Solflare, Backpack, MetaMask's Solana wallet —
// announces itself to the page with a `wallet-standard:register-wallet` event, and the
// page answers late registrations by dispatching `wallet-standard:app-ready`. That is
// the whole discovery protocol, implemented here without a dependency: the picker lists
// what is actually installed, with each wallet's own name and icon.
//
// One wallet is ACTIVE at a time (the one the person picked); the DAO's signing helpers
// (marketplace/solana.ts *WithWallet) go through it. Phantom's legacy injected API stays
// the fallback for surfaces without the picker and for phones.

export interface StandardAccount {
  address: string
  publicKey: Uint8Array
  chains: readonly string[]
  features: readonly string[]
}

interface ConnectFeature { connect(input?: { silent?: boolean }): Promise<{ accounts: readonly StandardAccount[] }> }
interface DisconnectFeature { disconnect(): Promise<void> }
interface EventsFeature { on(event: 'change', listener: (props: { accounts?: readonly StandardAccount[] }) => void): () => void }
interface SignMessageFeature { signMessage(...inputs: { account: StandardAccount; message: Uint8Array }[]): Promise<readonly { signedMessage: Uint8Array; signature: Uint8Array }[]> }
interface SignTransactionFeature { signTransaction(...inputs: { account: StandardAccount; transaction: Uint8Array; chain?: string }[]): Promise<readonly { signedTransaction: Uint8Array }[]> }
interface SignAndSendFeature { signAndSendTransaction(...inputs: { account: StandardAccount; transaction: Uint8Array; chain: string }[]): Promise<readonly { signature: Uint8Array }[]> }

export interface StandardWallet {
  readonly name: string
  readonly icon: string
  readonly chains: readonly string[]
  readonly accounts: readonly StandardAccount[]
  readonly features: Readonly<Record<string, unknown>> & {
    'standard:connect'?: ConnectFeature
    'standard:disconnect'?: DisconnectFeature
    'standard:events'?: EventsFeature
    'solana:signMessage'?: SignMessageFeature
    'solana:signTransaction'?: SignTransactionFeature
    'solana:signAndSendTransaction'?: SignAndSendFeature
  }
}

/** The wallet the picker recommends and lists first. */
export const RECOMMENDED_WALLET = 'Solflare'

/** Where to get a wallet when none is installed (recommended first). */
export const WALLET_INSTALL_LINKS = [
  { name: 'Solflare', url: 'https://www.solflare.com/download/' },
  { name: 'Phantom', url: 'https://phantom.com/download' },
  { name: 'MetaMask', url: 'https://metamask.io/download/' }
] as const

/** Phone browsers have no extensions: these open the page inside the wallet's app. */
export function walletAppLinks(page: string, origin: string): { name: string; url: string }[] {
  const url = encodeURIComponent(page)
  const ref = encodeURIComponent(origin)
  return [
    { name: 'Solflare', url: `https://solflare.com/ul/v1/browse/${url}?ref=${ref}` },
    { name: 'Phantom', url: `https://phantom.com/ul/browse/${url}?ref=${ref}` }
  ]
}

/** A wallet the DAO can use: Solana chains, connect, and a way to sign. */
export function isSolanaWallet(w: StandardWallet): boolean {
  return w.chains.some(c => c.startsWith('solana:'))
    && !!w.features['standard:connect']
    && !!(w.features['solana:signTransaction'] || w.features['solana:signMessage'])
}

/** The recommended wallet first, the rest in the order they registered. */
export function recommendedFirst<T extends { name: string }>(wallets: readonly T[]): T[] {
  return [...wallets].sort((a, b) => (a.name === RECOMMENDED_WALLET ? 0 : 1) - (b.name === RECOMMENDED_WALLET ? 0 : 1))
}

// --- discovery ------------------------------------------------------------------

const registered = new Set<StandardWallet>()
const listeners = new Set<() => void>()
let started = false

function notify(): void {
  for (const l of listeners) l()
}

function register(...wallets: StandardWallet[]): () => void {
  for (const w of wallets) registered.add(w)
  notify()
  return () => {
    for (const w of wallets) registered.delete(w)
    notify()
  }
}

/** Start listening for wallets (idempotent) and ask the ones already loaded to register. */
export function startWalletDiscovery(): void {
  if (started || typeof window === 'undefined') return
  started = true
  window.addEventListener('wallet-standard:register-wallet', (event) => {
    const callback = (event as CustomEvent<(api: { register: typeof register }) => void>).detail
    try {
      callback?.({ register })
    } catch {
      // A wallet whose registration throws is simply not listed.
    }
  })
  try {
    window.dispatchEvent(new CustomEvent('wallet-standard:app-ready', { detail: { register } }))
  } catch {
    // Older browsers without CustomEvent detail support: nothing registers late.
  }
}

/** The Solana wallets installed in this browser, recommended first. */
export function solanaWallets(): StandardWallet[] {
  // MetaMask registers a Bitcoin wallet under the same name; only Solana ones count.
  return recommendedFirst([...registered].filter(isSolanaWallet))
}

export function onWalletsChanged(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

/** Test hook. */
export function __resetWalletDiscoveryForTests(): void {
  registered.clear()
  listeners.clear()
  started = false
  active = null
}

// --- the active wallet ----------------------------------------------------------

let active: { wallet: StandardWallet; account: StandardAccount } | null = null

export function activeWallet(): { wallet: StandardWallet; account: StandardAccount } | null {
  return active
}

export function setActiveWallet(next: { wallet: StandardWallet; account: StandardAccount } | null): void {
  active = next
}

/** Connect a wallet and return its first Solana account (null: it gave none). */
export async function connectStandardWallet(wallet: StandardWallet, silent = false): Promise<StandardAccount | null> {
  const feature = wallet.features['standard:connect']
  if (!feature) return null
  const { accounts } = await feature.connect(silent ? { silent: true } : undefined)
  const all = accounts?.length ? accounts : wallet.accounts
  return all.find(a => a.chains.some(c => c.startsWith('solana:'))) ?? all[0] ?? null
}

export async function disconnectStandardWallet(wallet: StandardWallet): Promise<void> {
  try {
    await wallet.features['standard:disconnect']?.disconnect()
  } catch {
    // Best effort: the page forgets the wallet either way.
  }
}

let cluster = 'mainnet-beta'
/** Which cluster wallets sign for — set from the deployment's config. */
export function setWalletCluster(next: string): void {
  if (next) cluster = next
}
export function walletCluster(): string {
  return cluster
}

/** The CAIP-2-style chain id the Wallet Standard uses for a cluster. */
export function chainId(cluster: string): string {
  return cluster === 'devnet' ? 'solana:devnet' : 'solana:mainnet'
}

export async function standardSignMessage(wallet: StandardWallet, account: StandardAccount, message: Uint8Array): Promise<Uint8Array> {
  const feature = wallet.features['solana:signMessage']
  if (!feature) throw new Error(`${wallet.name} can't sign messages`)
  const [out] = await feature.signMessage({ account, message })
  if (!out?.signature) throw new Error(`${wallet.name} returned no signature`)
  return out.signature
}

/** Does this wallet declare the chain? Trust, Crypto.com and Enkrypt declare mainnet
 *  only — they can't be told "devnet", so they're asked without a chain instead. */
export function walletSupports(wallet: StandardWallet, chain: string): boolean {
  return wallet.chains.includes(chain)
}

/** Sign (not send). `chain` is passed only when the wallet declares it: signing is the
 *  same bytes on any cluster, and a mainnet-only wallet rejects a chain it doesn't know. */
export async function standardSignTransaction(wallet: StandardWallet, account: StandardAccount, transaction: Uint8Array, chain: string): Promise<Uint8Array> {
  const feature = wallet.features['solana:signTransaction']
  if (!feature) throw new Error(`${wallet.name} can't sign transactions`)
  const [out] = await feature.signTransaction(walletSupports(wallet, chain) ? { account, transaction, chain } : { account, transaction })
  if (!out?.signedTransaction) throw new Error(`${wallet.name} returned no transaction`)
  return out.signedTransaction
}

export async function standardSignAndSend(wallet: StandardWallet, account: StandardAccount, transaction: Uint8Array, chain: string): Promise<Uint8Array> {
  const feature = wallet.features['solana:signAndSendTransaction']
  if (!feature) throw new Error(`${wallet.name} can't send transactions`)
  const [out] = await feature.signAndSendTransaction({ account, transaction, chain })
  if (!out?.signature) throw new Error(`${wallet.name} returned no signature`)
  return out.signature
}

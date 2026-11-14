// Picking a wallet: the installed Solana wallets (Wallet Standard discovery), the
// picker modal's state, connecting the one chosen, remembering it, and reconnecting it
// quietly next visit. Module-level state (plain refs, not useState): connect() reaches
// this from click handlers, outside any component setup.
//
// A wallet may never answer a connect request (its window fails to open, it is stuck):
// every choice stays clickable, and picking again — or another wallet — supersedes the
// request that hangs; only the latest attempt reports.

import {
  activeWallet,
  connectStandardWallet,
  disconnectStandardWallet,
  onWalletsChanged,
  setActiveWallet,
  solanaWallets,
  startWalletDiscovery,
  walletCluster,
  walletSupports,
  chainId,
  type StandardWallet
} from '~/wallet/standard'

const SAVED_KEY = 'nexow:wallet'

const wallets = shallowRef<StandardWallet[]>([])
const open = ref(false)
const connecting = ref<string | null>(null)
const error = ref<{ wallet: string; code: 'no_account' | 'failed'; detail?: string } | null>(null)
const active = shallowRef<{ name: string; icon: string; address: string } | null>(null)
let hosts = 0
let wired = false
let pending: ((address: string | null) => void) | null = null
let attempts = 0

/** The wallets that declare the DAO's cluster first (on devnet, mainnet-only wallets
 *  can join but can't send there), each group keeping its recommended-first order. */
function byCluster(list: StandardWallet[]): StandardWallet[] {
  const chain = chainId(walletCluster())
  return [...list.filter(w => walletSupports(w, chain)), ...list.filter(w => !walletSupports(w, chain))]
}

function refresh(): void {
  wallets.value = byCluster(solanaWallets())
  void restore()
}

function wire(): void {
  if (wired || !import.meta.client) return
  wired = true
  onWalletsChanged(refresh)
  startWalletDiscovery()
  refresh()
}

function settle(address: string | null): void {
  const resolve = pending
  pending = null
  resolve?.(address)
}

function remember(name: string, address: string): void {
  try {
    localStorage.setItem(SAVED_KEY, `${name}:${address}`)
  } catch {
    // Nothing to remember it in; the picker just asks next time.
  }
}

function activate(wallet: StandardWallet, account: NonNullable<ReturnType<typeof activeWallet>>['account']): string {
  setActiveWallet({ wallet, account })
  active.value = { name: wallet.name, icon: wallet.icon, address: account.address }
  remember(wallet.name, account.address)
  // Everything that shows "the connected wallet" reads this one address.
  useSolanaWallet().address.value = account.address
  return account.address
}

/** Reconnect the wallet picked last time, only if it already exposes that account
 *  (so it can't open a prompt the person didn't ask for). */
let restoring = false
async function restore(): Promise<void> {
  if (restoring || activeWallet()) return
  let saved: string | null = null
  try {
    saved = localStorage.getItem(SAVED_KEY)
  } catch {
    return
  }
  if (!saved) return
  const cut = saved.lastIndexOf(':')
  const name = saved.slice(0, cut)
  const address = saved.slice(cut + 1)
  const wallet = wallets.value.find(w => w.name === name)
  if (!wallet) return
  restoring = true
  try {
    const known = wallet.accounts.find(a => a.address === address)
    const account = known ?? (await connectStandardWallet(wallet, true).catch(() => null))
    if (account?.address === address) activate(wallet, account)
  } finally {
    restoring = false
  }
}

export function useWalletPicker() {
  wire()

  /** Pick a wallet and connect it. */
  async function choose(wallet: StandardWallet): Promise<void> {
    const attempt = ++attempts
    connecting.value = wallet.name
    error.value = null
    try {
      const account = await connectStandardWallet(wallet)
      if (attempt !== attempts) return
      if (!account) {
        // MetaMask without a Solana account answers with none.
        error.value = { wallet: wallet.name, code: 'no_account' }
        return
      }
      const address = activate(wallet, account)
      open.value = false
      settle(address)
    } catch (err) {
      if (attempt !== attempts) return
      const text = err instanceof Error ? err.message : String(err)
      // Closing the wallet's window is a choice, not an error.
      if (!/reject|denied|cancel|closed/i.test(text)) error.value = { wallet: wallet.name, code: 'failed', detail: text.slice(0, 160) }
    } finally {
      if (attempt === attempts) connecting.value = null
    }
  }

  /** Open the picker; resolves with the connected address, or null if it was closed. */
  function pick(): Promise<string | null> {
    settle(null)
    error.value = null
    open.value = true
    return new Promise((resolve) => { pending = resolve })
  }

  function close(): void {
    open.value = false
    settle(null)
  }

  async function disconnect(): Promise<void> {
    const current = activeWallet()
    setActiveWallet(null)
    active.value = null
    try {
      localStorage.removeItem(SAVED_KEY)
    } catch {
      // Nothing saved.
    }
    useSolanaWallet().address.value = null
    if (current) await disconnectStandardWallet(current.wallet)
  }

  return {
    wallets: computed(() => wallets.value),
    /** On devnet, the wallets that declare mainnet only (shown with a badge). */
    mainnetOnly: (w: StandardWallet) => walletCluster() === 'devnet' && !walletSupports(w, chainId('devnet')),
    open,
    connecting: readonly(connecting),
    error: readonly(error),
    active: computed(() => active.value),
    choose,
    pick,
    close,
    disconnect
  }
}

/** A picker is on screen to answer connect() (the DAO tab mounts one). */
export function walletPickerHosted(): boolean {
  return hosts > 0
}

/** Mounted pickers register themselves, so connect() knows it can ask. */
export function registerWalletPickerHost(): () => void {
  hosts++
  return () => { hosts = Math.max(0, hosts - 1) }
}

/** Test hook. */
export function __resetWalletPickerForTests(): void {
  wallets.value = []
  open.value = false
  connecting.value = null
  error.value = null
  active.value = null
  hosts = 0
  wired = false
  pending = null
  attempts = 0
}

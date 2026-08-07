// Setting yourself up to SELL — connect a wallet, sign the terms, done.
//
// Sharing something and selling something have been the same act in this app: a
// price field in the share dialog, and no moment where anyone says what selling
// here actually means. It means something specific and unusual, and it is worth
// saying out loud exactly once:
//
//   * the buyer's wallet pays YOUR wallet, directly, on chain
//   * there is no escrow, no platform cut, and nothing in between
//   * there is therefore no chargeback and no refund button — a settled transfer
//     is settled, and support cannot undo it
//   * what you list is public and permanent (the lineage is append-only)
//
// The acceptance is a WALLET SIGNATURE rather than a checkbox. Same reason a
// signature is used anywhere: a checkbox proves a click happened in a browser, and
// a signature proves the holder of the payout key agreed to be paid at that key —
// which is the claim actually being made. It costs nothing, touches no chain and
// moves no money.
//
// One version number governs it. Bumping TERMS_VERSION means everyone signs again,
// which is the whole point of storing which version they signed.

import type { Database } from '~/types/database.types'
import { PayError, signMessageWithPhantom } from '~/marketplace/solana'

/** Bump to require a fresh acceptance from everyone. */
export const TERMS_VERSION = 1

/**
 * The exact text the wallet signs. Deterministic and human-readable: whoever
 * inspects the stored signature later must be able to reconstruct precisely what
 * was agreed, so nothing variable (a timestamp, a nonce) goes in it.
 */
export function termsMessage(wallet: string, version = TERMS_VERSION): string {
  return [
    `Nexow Marketplace — seller terms v${version}`,
    '',
    'I am listing my work for sale on the Nexow marketplace.',
    'Buyers pay me directly in USDC on Solana.',
    'Nexow holds no funds, takes no cut, and cannot reverse a settled payment.',
    'Published listings are public and permanent.',
    '',
    `Payout wallet: ${wallet}`
  ].join('\n')
}

export type SellerSetupError = 'noWallet' | 'rejected' | 'failed' | 'notSignedIn'

export function useSellerSetup() {
  const supabase = useSupabaseClient<Database>()
  const auth = useAuth()
  const wallet = useSolanaWallet()

  const open = useState<boolean>('nexow-seller-setup-open', () => false)
  // Shared, not local: the modal is mounted ONCE at the app root, so the surface
  // that sent someone here (the share dialog, say) is a different component and
  // needs to see the same working/error state and the same outcome.
  const working = useState<boolean>('nexow-seller-setup-working', () => false)
  const error = useState<SellerSetupError | null>('nexow-seller-setup-error', () => null)
  /** The wallet the terms were last signed with, so whoever asked for the setup can
   *  adopt it without an event travelling between unrelated components. */
  const lastAccepted = useState<string | null>('nexow-seller-setup-accepted', () => null)

  /** Whether this account has accepted the CURRENT terms. A stale acceptance
   *  (older version) counts as not accepted — that is what versioning is for. */
  const accepted = computed(() => {
    const profile = auth.profile.value as { marketplace_terms_version?: number | null } | null
    return (profile?.marketplace_terms_version ?? 0) >= TERMS_VERSION
  })

  /** The address a sale would be paid to: whatever is connected now, else the one
   *  a previous listing (or acceptance) recorded. */
  const payoutWallet = computed(() => {
    const profile = auth.profile.value as { payout_wallet?: string | null } | null
    return wallet.address.value || profile?.payout_wallet || ''
  })

  function openSetup() {
    error.value = null
    open.value = true
    // Silent — never opens Phantom's popup for someone who only came to read.
    void wallet.restore()
  }

  function close() {
    open.value = false
  }

  /** File a signature against this account. The one step both paths end in. */
  async function record(address: string, signature: string): Promise<boolean> {
    const { error: rpcError } = await supabase.rpc('accept_marketplace_terms', {
      p_version: TERMS_VERSION,
      p_wallet: address,
      p_signature: signature
    })
    if (rpcError) {
      error.value = 'failed'
      return false
    }
    // Reload the profile so `accepted` and the prefilled payout address are true
    // immediately, rather than after the next reload of the app.
    await auth.loadProfile()
    lastAccepted.value = address
    open.value = false
    return true
  }

  /**
   * Connect (if needed), sign, record. Returns the accepted wallet, or null with
   * `error` set — a rejected popup is a normal outcome, not a failure to report
   * loudly.
   *
   * On a phone the middle step is not a call but a journey: the message goes to the
   * Phantom app and this page stops existing, so `accept()` returns null having done
   * its job, and `resumeFromLink()` finishes on the load that comes back.
   */
  async function accept(): Promise<string | null> {
    if (working.value) return null
    if (!auth.userId.value) {
      error.value = 'notSignedIn'
      return null
    }
    working.value = true
    error.value = null
    try {
      // On a phone with no link yet this is trip one of two — the wallet will not sign
      // anything without a session first. `resume: 'terms'` is what brings someone
      // back to this dialog rather than to a page that has forgotten them.
      if (!wallet.address.value && wallet.canLink.value) {
        await wallet.linkConnect(undefined, 'terms')
        return null
      }
      const address = wallet.address.value ?? (await wallet.connect())
      if (!address) {
        error.value = wallet.installed.value ? 'rejected' : 'noWallet'
        return null
      }
      if (wallet.canLink.value) {
        await wallet.signMessageViaLink(termsMessage(address), address, TERMS_VERSION)
        return null
      }
      const signature = await signMessageWithPhantom(termsMessage(address))
      return (await record(address, signature)) ? address : null
    } catch (err) {
      error.value = err instanceof PayError
        ? (err.code === 'noWallet' || err.code === 'rejected' ? err.code : 'failed')
        : 'failed'
      return null
    } finally {
      working.value = false
    }
  }

  /**
   * Finish an acceptance that was signed in the Phantom app.
   *
   * The signature is over a message this app can reconstruct exactly (that is the
   * whole point of `termsMessage` carrying no timestamp), and the intent remembers
   * which address signed — so a cold page load has everything it needs to file it.
   * The dialog reopens either way: someone who has just approved a signature is owed
   * the outcome, whether it was recorded or refused.
   */
  async function resumeFromLink(): Promise<'none' | 'accepted' | 'failed' | 'connected'> {
    // Trip one of two coming back: the wallet linked so that the terms COULD be
    // signed. Reopen the dialog on the step that is now possible, rather than making
    // someone find their way back to a price field they already filled in.
    const linked = wallet.linkReturn.value
    if (linked?.action === 'connect' && linked.intent?.resume === 'terms') {
      wallet.linkReturn.value = null
      error.value = linked.error === 'rejected' ? 'rejected' : linked.error ? 'failed' : null
      open.value = true
      return 'connected'
    }

    const returned = wallet.takeLinkReturn('terms')
    if (!returned) return 'none'
    const address = returned.intent?.wallet
    if (returned.error || !returned.signature || !address) {
      error.value = returned.error === 'rejected' ? 'rejected' : 'failed'
      open.value = true
      return 'failed'
    }
    working.value = true
    try {
      if (await record(address, returned.signature)) return 'accepted'
      open.value = true
      return 'failed'
    } finally {
      working.value = false
    }
  }

  return {
    open,
    openSetup,
    close,
    accept,
    resumeFromLink,
    accepted,
    lastAccepted,
    payoutWallet,
    working,
    error
  }
}

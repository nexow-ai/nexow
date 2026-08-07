// Buying a listing: quote → pay → verify → install, as one small state machine the
// checkout dialog renders directly.
//
// The ordering is the safety property. An order is opened SERVER-side first (the
// price and the payee come from the asset row, never from the client), the wallet
// pays against that quote, and only a server that has read the transaction back off
// the chain marks it settled. The install then goes through the ordinary install
// path — by that point the asset is simply one the buyer is entitled to.
//
// The one thing that must never happen is a buyer paying and getting nothing. So the
// signature is written to localStorage the instant the wallet returns it, BEFORE the
// first verification attempt: if the tab closes, the network drops, or verification
// needs retrying tomorrow, `resumable()` finds the receipt and the dialog offers to
// finish the purchase instead of asking for money again.
//
// That property is also what makes the PHONE path work. With no provider to call, the
// payment leaves for the Phantom app and this page stops existing; what comes back is
// a cold load carrying a signature, which the return plugin writes straight into the
// same receipt store. From here on the two paths are identical — `start()` reopens the
// order, finds the receipt, and settles it. There is no separate mobile state machine,
// because "the wallet signed and we haven't settled yet" was already a state this had
// to survive.

import type { Database } from '~/types/database.types'
import { PayError, payWithPhantom } from '~/marketplace/solana'
import {
  forgetReceipt,
  readReceipts,
  receiptFor,
  rememberReceipt,
  type PendingReceipt
} from '~/marketplace/receipts'
import type { AssetKind } from '~/marketplace/assetTypes'
import { parsePayouts, type PayoutLeg } from '~/marketplace/usdc'

export type CheckoutStep = 'idle' | 'quote' | 'paying' | 'verifying' | 'installing' | 'done' | 'error'

export interface CheckoutQuote {
  orderId: string
  assetId: string
  title: string
  kind: AssetKind
  amountUsdc: number
  currency: string
  sellerWallet: string
  sellerName: string
  expiresAt: string
  /** The lineage the purchase entitles you to — buying any version of it includes
   *  that author's later ones. What the live-entitlement stream keys on. */
  rootId: string
  /**
   * WHO GETS PAID, and how much each — the seller's remainder plus one leg per
   * upstream author owed a royalty (see PayoutLeg).
   *
   * Quoted by the server and never recomputed here. The dialog renders it so a buyer
   * can see the split before signing, and the wallet pays every leg in ONE transaction.
   */
  payouts: PayoutLeg[]
}

/** Re-exported so the surfaces that show stranded payments keep one import. The store
 *  itself lives in `app/marketplace/receipts.ts`, because the mobile return plugin
 *  writes to it from a cold page load with no composable in sight. */
export type { PendingReceipt }

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

interface ConfirmResponse {
  status: 'paid' | 'pending' | 'rejected'
  reason?: string
  assetId?: string
  signature?: string | null
}

export function useMarketplaceCheckout() {
  const supabase = useSupabaseClient<Database>()
  const wallet = useSolanaWallet()
  const entitlements = useEntitlements()

  const step = ref<CheckoutStep>('idle')
  const quote = ref<CheckoutQuote | null>(null)
  /** An i18n key suffix under `marketplace.buy.errors`. */
  const error = ref<string | null>(null)
  /** Set once the wallet has signed — the proof a retry can lean on. */
  const signature = ref<string | null>(null)

  const busy = computed(() => ['quote', 'paying', 'verifying', 'installing'].includes(step.value))
  /** True when money has moved but the purchase hasn't completed: never ask for a
   *  second payment in this state. */
  const paidButUnverified = computed(() => !!signature.value && step.value !== 'done')

  function reset() {
    step.value = 'idle'
    quote.value = null
    error.value = null
    signature.value = null
  }

  function fail(code: string) {
    error.value = code
    step.value = 'error'
  }

  /** Open (or reuse) an order for this asset and quote the buyer. */
  async function start(assetId: string): Promise<boolean> {
    reset()
    step.value = 'quote'
    await wallet.loadChain()
    const { data, error: rpcError } = await supabase.rpc('create_marketplace_order', {
      p_asset_id: assetId
    })
    if (rpcError || !data || typeof data !== 'object') {
      fail(/sign in/i.test(rpcError?.message ?? '') ? 'notSignedIn' : 'orderFailed')
      return false
    }
    const row = data as Record<string, unknown>
    quote.value = {
      orderId: String(row.orderId ?? ''),
      assetId: String(row.assetId ?? assetId),
      title: String(row.title ?? ''),
      kind: (row.kind as AssetKind) ?? 'widget',
      amountUsdc: Number(row.amountUsdc ?? 0),
      currency: String(row.currency ?? 'USDC'),
      sellerWallet: String(row.sellerWallet ?? ''),
      sellerName: String(row.sellerName ?? ''),
      expiresAt: String(row.expiresAt ?? ''),
      rootId: String(row.rootId ?? ''),
      payouts: parsePayouts(row.payouts)
    }
    if (!quote.value.orderId || !quote.value.sellerWallet) {
      fail('orderFailed')
      return false
    }
    // A quote that carries legs must carry a SELLER leg: the split is seller-remainder
    // plus royalties, so one without it is a truncated or malformed quote, and paying
    // it would send the buyer's money to the ancestors and nothing to the person
    // selling. Refuse rather than pay a split we cannot explain.
    if (quote.value.payouts.length && !quote.value.payouts.some((leg) => leg.kind === 'seller')) {
      fail('orderFailed')
      return false
    }
    // A payment for this exact order may already be out there (closed tab, failed
    // verification, or a phone that has just come back from the Phantom app). Pick it
    // up rather than quoting a second one.
    const receipt = receiptFor(quote.value.orderId)
    if (receipt) {
      signature.value = receipt.signature
      return await settle()
    }
    return true
  }

  /**
   * Ask the wallet to pay the open quote, then settle it. The signature is
   * persisted the moment it exists — everything after that point is retryable
   * without spending anything again.
   *
   * On a phone there is no wallet in this browser to ask, so the request leaves for
   * the Phantom app instead and this function does not return in any meaningful
   * sense: the page is on its way out, and the signature arrives on the load that
   * comes back (which the return plugin has already banked as a receipt). The dialog
   * stays in `paying` for the moment before the app switch.
   */
  async function pay(): Promise<boolean> {
    const current = quote.value
    if (!current || busy.value) return false
    error.value = null
    step.value = 'paying'
    const chain = await wallet.loadChain()

    // `canLink` already means "no provider here, but the app is reachable".
    if (wallet.canLink.value) {
      try {
        await wallet.payViaLink({
          orderId: current.orderId,
          assetId: current.assetId,
          title: current.title,
          sellerWallet: current.sellerWallet,
          amount: current.amountUsdc,
          mint: chain.usdcMint,
          payouts: current.payouts
        })
      } catch (err) {
        fail(err instanceof PayError ? err.code : 'failed')
      }
      return false
    }

    try {
      const sig = await payWithPhantom({
        sellerWallet: current.sellerWallet,
        amount: current.amountUsdc,
        orderId: current.orderId,
        mint: chain.usdcMint,
        // The royalties ride the same transaction the seller is paid by — see PayInput.
        payouts: current.payouts
      })
      signature.value = sig
      rememberReceipt({
        orderId: current.orderId,
        assetId: current.assetId,
        signature: sig,
        title: current.title,
        at: Date.now()
      })
    } catch (err) {
      fail(err instanceof PayError ? err.code : 'failed')
      return false
    }
    return await settle()
  }

  /**
   * Verify the signed payment with the server, polling while the transaction
   * confirms. Called straight after paying, and again by the "finish purchase"
   * path when an earlier attempt was interrupted.
   */
  async function settle(): Promise<boolean> {
    const current = quote.value
    const sig = signature.value
    if (!current || !sig) return false
    step.value = 'verifying'
    error.value = null

    // ~30s of patience: a Solana confirmation is normally 1-2s, but an RPC's view
    // of it can lag. Back off gently rather than hammering.
    const delays = [1200, 1500, 2000, 2500, 3000, 4000, 5000, 5000, 5000]
    for (let attempt = 0; attempt <= delays.length; attempt++) {
      let response: ConfirmResponse
      try {
        response = await $fetch<ConfirmResponse>('/api/marketplace/confirm', {
          method: 'POST',
          body: { orderId: current.orderId, signature: sig }
        })
      } catch {
        fail('verifyFailed')
        return false
      }
      if (response.status === 'paid') {
        forgetReceipt(current.orderId)
        // Tell the surfaces around this dialog immediately rather than waiting for
        // the settlement to travel back through realtime — the catalogue behind it
        // is often the very next thing the buyer looks at.
        if (current.rootId) entitlements.markPaid(current.rootId)
        step.value = 'done'
        return true
      }
      if (response.status === 'rejected') {
        fail(response.reason ?? 'verifyFailed')
        return false
      }
      const wait = delays[attempt]
      if (wait === undefined) break
      await sleep(wait)
    }
    // Still unconfirmed. The receipt stays on disk, so this is "come back and
    // finish", not "your money is gone".
    fail('stillPending')
    return false
  }

  /** Payments signed but never settled — surfaced so a buyer can finish them. */
  function resumable(): PendingReceipt[] {
    return readReceipts()
  }

  return {
    step,
    quote,
    error,
    signature,
    busy,
    paidButUnverified,
    start,
    pay,
    settle,
    reset,
    resumable
  }
}

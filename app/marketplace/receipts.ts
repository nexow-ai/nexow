// Proof that money left a wallet, kept where a reload can find it.
//
// The one thing a marketplace may never do is take a payment and hand back
// nothing. Everything after the wallet signs — confirming on chain, unlocking the
// asset, installing it — can fail, be closed, or need retrying tomorrow, so the
// signature is written HERE the instant it exists and only removed once the server
// has settled the order.
//
// It is a plain module rather than part of the checkout composable because two very
// different callers need it. The checkout writes and clears receipts in the ordinary
// flow; the Phantom mobile hand-off writes one from a cold page load, having just
// come back from another app with nothing but a query string — no dialog, no
// Supabase client, no component.

/** A payment that was signed but whose settlement never completed. */
export interface PendingReceipt {
  orderId: string
  assetId: string
  signature: string
  title: string
  at: number
}

const RECEIPTS_KEY = 'nexow-marketplace-receipts'

/** How long a stranded receipt stays worth resuming (a signature stays valid on
 *  chain forever — this only bounds how long the UI keeps offering it). */
const RECEIPT_TTL_MS = 30 * 24 * 60 * 60 * 1000

export function readReceipts(): PendingReceipt[] {
  if (!import.meta.client) return []
  try {
    const raw = JSON.parse(localStorage.getItem(RECEIPTS_KEY) ?? '[]') as unknown
    if (!Array.isArray(raw)) return []
    const now = Date.now()
    return raw.filter(
      (r): r is PendingReceipt =>
        !!r
        && typeof r === 'object'
        && typeof (r as PendingReceipt).orderId === 'string'
        && typeof (r as PendingReceipt).signature === 'string'
        && now - ((r as PendingReceipt).at ?? 0) < RECEIPT_TTL_MS
    )
  } catch {
    return []
  }
}

function writeReceipts(list: PendingReceipt[]) {
  if (!import.meta.client) return
  try {
    localStorage.setItem(RECEIPTS_KEY, JSON.stringify(list.slice(-20)))
  } catch {
    // A full or blocked storage must not abort a payment in flight.
  }
}

export function rememberReceipt(receipt: PendingReceipt) {
  writeReceipts([...readReceipts().filter((r) => r.orderId !== receipt.orderId), receipt])
}

export function forgetReceipt(orderId: string) {
  writeReceipts(readReceipts().filter((r) => r.orderId !== orderId))
}

/** The stranded payment for one order, if there is one. */
export function receiptFor(orderId: string): PendingReceipt | null {
  return readReceipts().find((r) => r.orderId === orderId) ?? null
}

// Host-side consent gate for real broker actions (#6) — and, since Public
// widgets, for every other consequential thing untrusted (LLM-authored) widget
// code can ask of the host: joining a live shared room, revealing the viewer's
// wallet address, and proposing an on-chain transfer. The bridge interposes an
// explicit user confirmation that renders in the HOST (not the widget iframe),
// so untrusted code can neither fake it nor bypass it.
//
// The pending requests are a module-level singleton queue, each carrying its own
// resolve() promise, so a single host modal (OrderConfirmHost, mounted once at the
// app root) drives every widget's confirmations. requestOrderConfirm() returns a
// promise that resolves true (proceed) or false (declined/cancelled).

import { computed, ref } from 'vue'

/** A broker action (the original gate). */
export interface BrokerConfirmRequest {
  /** Which action is being confirmed. */
  kind: 'order' | 'closePosition'
  /** Venue id/label for display (e.g. 'oanda'). */
  venue: string
  /** Optional account label the action targets. */
  account?: string
  symbol: string
  /** 'buy' | 'sell' for an order; 'long' | 'short' side being closed, if known. */
  side?: string
  /** Order size (absolute units). */
  units?: number
  /** 'market' | 'limit' for an order. */
  type?: string
  /** Limit price, when applicable. */
  price?: number
}

/** One-time consent: a public widget wants to join its live shared room
 *  (write to the shared board, appear in the presence roster). */
export interface RoomJoinConfirmRequest {
  kind: 'roomJoin'
  widgetTitle: string
  /** 'everyone' | 'followers' | 'friends' | 'friend_tag' when known. */
  audience: string | null
  ownerName: string | null
}

/** One-time consent: a widget wants to read the viewer's wallet address. */
export interface WalletAddressConfirmRequest {
  kind: 'walletAddress'
  widgetTitle: string
}

/** Per-call approval: a widget proposed a REAL on-chain USDC transfer. */
export interface WalletTransferConfirmRequest {
  kind: 'walletTransfer'
  widgetTitle: string
  /** Recipient Solana address (base58). */
  to: string
  amountUsdc: number
  /** The widget's stated reason, shown verbatim as an untrusted claim. */
  reason?: string
}

export type OrderConfirmRequest =
  | BrokerConfirmRequest
  | RoomJoinConfirmRequest
  | WalletAddressConfirmRequest
  | WalletTransferConfirmRequest

type Pending = OrderConfirmRequest & {
  id: number
  resolve: (proceed: boolean) => void
}

// Module-level singleton so every widget bridge shares the one host modal.
const _queue = ref<Pending[]>([])
let _seq = 0
// How many OrderConfirmHost instances are mounted. Sandboxed widget runtimes
// also render on routes the workspace never mounts (a public post page, a
// profile), and a request queued with nothing to render it would leave the
// widget awaiting an answer forever — and then surface as an out-of-context
// modal the next time the workspace mounted. Without a host, a request is
// declined immediately: the safe answer, and one the widget already handles.
let _hosts = 0

export function useOrderConfirm() {
  /** The request the host modal should currently show (queue head), or null. */
  const current = computed<Pending | null>(() => _queue.value[0] ?? null)
  const hasPending = computed(() => _queue.value.length > 0)

  /** Ask the user to confirm a consequential action. Resolves true to proceed. */
  function requestOrderConfirm(req: OrderConfirmRequest): Promise<boolean> {
    // Nothing mounted to ask with: decline rather than queue a request no one
    // can answer (see _hosts above).
    if (import.meta.client && _hosts === 0) return Promise.resolve(false)
    return new Promise<boolean>((resolve) => {
      _queue.value = [..._queue.value, { ...req, id: ++_seq, resolve }]
    })
  }

  /** Resolve the current request (called by the host modal). */
  function resolveCurrent(proceed: boolean) {
    const head = _queue.value[0]
    if (!head) return
    head.resolve(proceed)
    _queue.value = _queue.value.slice(1)
  }

  /** Called by OrderConfirmHost on mount; the returned fn unregisters it and
   *  declines anything still queued, so a host disappearing mid-request (a
   *  route change) never strands a widget's promise. */
  function registerConfirmHost(): () => void {
    _hosts += 1
    let released = false
    return () => {
      if (released) return
      released = true
      _hosts = Math.max(0, _hosts - 1)
      if (_hosts > 0) return
      const stranded = _queue.value
      _queue.value = []
      for (const p of stranded) p.resolve(false)
    }
  }

  return { current, hasPending, requestOrderConfirm, resolveCurrent, registerConfirmHost }
}

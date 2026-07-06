// Host-side consent gate for real broker actions (#6). Widget code is LLM-authored
// and untrusted; it can call ctx.data.order()/closePosition() which the bridge would
// otherwise execute straight through to the venue (real money). This composable
// interposes an explicit user confirmation that renders in the HOST (not the widget
// iframe), so untrusted code can neither fake it nor bypass it.
//
// The pending requests are a module-level singleton queue, each carrying its own
// resolve() promise, so a single host modal (OrderConfirmHost, mounted once at the
// app root) drives every widget's confirmations. requestOrderConfirm() returns a
// promise that resolves true (proceed) or false (declined/cancelled).

import { computed, ref } from 'vue'

export interface OrderConfirmRequest {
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

interface Pending extends OrderConfirmRequest {
  id: number
  resolve: (proceed: boolean) => void
}

// Module-level singleton so every widget bridge shares the one host modal.
const _queue = ref<Pending[]>([])
let _seq = 0

export function useOrderConfirm() {
  /** The request the host modal should currently show (queue head), or null. */
  const current = computed<Pending | null>(() => _queue.value[0] ?? null)
  const hasPending = computed(() => _queue.value.length > 0)

  /** Ask the user to confirm a broker action. Resolves true to proceed. */
  function requestOrderConfirm(req: OrderConfirmRequest): Promise<boolean> {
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

  return { current, hasPending, requestOrderConfirm, resolveCurrent }
}

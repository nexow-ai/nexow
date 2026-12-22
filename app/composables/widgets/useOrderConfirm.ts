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
  /** The widget asking. Set for widget-raised orders (never by the Copilot): it names the
   *  widget in the dialog and is what "don't ask again" grants auto-trading to. */
  widgetId?: string
  widgetTitle?: string
}

/** One-time consent: let a widget trade without asking — its orders here, and its cloud
 *  agents while the app is closed (see ~/widgets/autoTrade). The trade & risk warning. */
export interface AutoTradeConfirmRequest {
  kind: 'autoTrade'
  widgetId: string
  widgetTitle: string
  /** The most orders one of its agent runs may place, when it has cloud agents. */
  maxOrdersPerRun?: number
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

/** One-time consent: an APP widget (one with a deployed backend) wants to
 *  register the viewer as a member — ctx.app.join(). */
export interface AppJoinConfirmRequest {
  kind: 'appJoin'
  widgetTitle: string
  /** The app's own name from app.json, when it differs from the widget title. */
  appName: string | null
  /** Who runs the backend this copy targets (the author for a canonical
   *  deployment; null when unknown or when it is the viewer's own). */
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

/** Per-call approval: a widget wants to change something on the user's account at a
 *  connected venue (open an issue, merge a pull request). Shown exactly as it is sent. */
export interface ConnectorWriteConfirmRequest {
  kind: 'connectorWrite'
  widgetTitle: string
  venue: string
  /** The request line ('POST /repos/o/r/issues') or the MCP tool's name. */
  action: string
  /** The body or arguments, as formatted JSON. */
  content?: string
  danger?: boolean
}

/** A consequential app action the Copilot (or Kwami, by voice) was asked to take
 *  — sending a message, posting, closing a screen. The title says what will
 *  happen; the detail carries the exact content (recipient + full text). */
export interface CopilotActionConfirmRequest {
  kind: 'copilotAction'
  title: string
  detail?: string
  /** Destructive or hard to undo: the confirm button turns red. */
  danger?: boolean
  /** A draft revision never approves the old content; the caller asks again. */
  editable?: { text: string; recipient: string }
}

/** Where a request came from, carried by every kind. Only requests the Copilot
 *  raised for something the user ASKED for are stamped `origin: 'copilot'`; only
 *  those may be marked `voiceConfirmable`, so a spoken "yes" can answer them.
 *  Widget-raised requests (untrusted code) never carry either flag. */
export interface ConfirmRequestOrigin {
  origin?: 'copilot'
  voiceConfirmable?: boolean
}

export type OrderConfirmRequest = (
  | BrokerConfirmRequest
  | AutoTradeConfirmRequest
  | RoomJoinConfirmRequest
  | AppJoinConfirmRequest
  | WalletAddressConfirmRequest
  | WalletTransferConfirmRequest
  | ConnectorWriteConfirmRequest
  | CopilotActionConfirmRequest
) & ConfirmRequestOrigin

/** Options for one request. Aborting `signal` WITHDRAWS it: the dialog closes
 *  and the promise resolves false — a Stop (or a run that ended) must never leave
 *  a dialog up that a later click or "yes" could still approve. */
export interface OrderConfirmOptions {
  signal?: AbortSignal
}

/** A queued request as the host and the voice layer see it. */
export type PendingConfirm = OrderConfirmRequest & { id: number }

export type ConfirmRevision = { text: string; recipient: string }
export type ConfirmDecision = boolean | ConfirmRevision

type Pending = OrderConfirmRequest & {
  id: number
  resolve: (proceed: ConfirmDecision) => void
  /** Armed only while no host is mounted — see _hosts below. */
  timer: ReturnType<typeof setTimeout> | null
  /** Detaches the abort listener, if the request was raised with a signal. */
  detach: (() => void) | null
}

// Module-level singleton so every widget bridge shares the one host modal.
const _queue = ref<Pending[]>([])
let _seq = 0
// How many OrderConfirmHost instances are mounted. A request queued with
// nothing to render it would leave the widget awaiting an answer forever — and
// then surface as an out-of-context modal whenever a host did appear. So a
// request raised while no host is mounted is given a short grace period (a
// runtime can beat the host to first paint) and then declined, which is the
// safe answer and one every caller already handles.
let _hosts = 0
const HOSTLESS_GRACE_MS = 3000
// Set by the voice layer while a live Kwami session can answer the head request
// out loud; the host shows a "listening for yes / no" chip.
const _voiceListening = ref(false)

export function useOrderConfirm() {
  /** The request the host modal should currently show (queue head), or null. */
  const current = computed<Pending | null>(() => _queue.value[0] ?? null)
  const hasPending = computed(() => _queue.value.length > 0)
  /** The first queued request a spoken yes/no may answer, or null. Not
   *  necessarily the head: a widget's request in front of it stays click-only. */
  const voicePending = computed<PendingConfirm | null>(() => _queue.value.find((p) => p.voiceConfirmable === true) ?? null)

  /** Settle one queued request by id, cancelling its hostless timer. Answering a
   *  request that is no longer queued (already settled, withdrawn) is a no-op —
   *  which is what lets the voice layer answer by id without racing a click. */
  function settle(id: number, proceed: ConfirmDecision) {
    const entry = _queue.value.find((p) => p.id === id)
    if (!entry) return
    if (entry.timer) clearTimeout(entry.timer)
    entry.detach?.()
    entry.resolve(proceed)
    _queue.value = _queue.value.filter((p) => p.id !== id)
  }

  /** Ask the user to confirm a consequential action. Resolves true to proceed.
   *  An aborted `opts.signal` withdraws the request (resolves false). */
  function requestOrderDecision(req: OrderConfirmRequest, opts: OrderConfirmOptions = {}): Promise<ConfirmDecision> {
    const { signal } = opts
    if (signal?.aborted) return Promise.resolve(false)
    return new Promise<ConfirmDecision>((resolve) => {
      const entry: Pending = { ...req, id: ++_seq, resolve, timer: null, detach: null }
      if (import.meta.client && _hosts === 0) {
        entry.timer = setTimeout(() => settle(entry.id, false), HOSTLESS_GRACE_MS)
      }
      if (signal) {
        const onAbort = () => settle(entry.id, false)
        signal.addEventListener('abort', onAbort, { once: true })
        entry.detach = () => signal.removeEventListener('abort', onAbort)
      }
      _queue.value = [..._queue.value, entry]
    })
  }

  function requestOrderConfirm(req: OrderConfirmRequest, opts: OrderConfirmOptions = {}): Promise<boolean> {
    return requestOrderDecision(req, opts).then(answer => answer === true)
  }

  function editCurrent() {
    const head = _queue.value[0]
    if (head?.kind === 'copilotAction' && head.editable) head.voiceConfirmable = false
  }

  function reviseCurrent(revision: ConfirmRevision) {
    const head = _queue.value[0]
    if (head?.kind !== 'copilotAction' || !head.editable) return
    const text = revision.text.trim().slice(0, 4000)
    const recipient = revision.recipient.trim().slice(0, 80)
    if (text && recipient) settle(head.id, { text, recipient })
  }

  /** Resolve the current request (called by the host modal). */
  function resolveCurrent(proceed: boolean) {
    const head = _queue.value[0]
    if (!head) return
    settle(head.id, proceed)
  }

  /** Called by OrderConfirmHost on mount; the returned fn unregisters it and
   *  declines anything still queued, so a host disappearing mid-request (a
   *  route change) never strands a widget's promise. */
  function registerConfirmHost(): () => void {
    _hosts += 1
    // Somewhere to render them after all — disarm the decline timers of
    // anything queued during the gap.
    for (const p of _queue.value) {
      if (p.timer) {
        clearTimeout(p.timer)
        p.timer = null
      }
    }
    let released = false
    return () => {
      if (released) return
      released = true
      _hosts = Math.max(0, _hosts - 1)
      if (_hosts > 0) return
      const stranded = _queue.value
      _queue.value = []
      for (const p of stranded) {
        if (p.timer) clearTimeout(p.timer)
        p.detach?.()
        p.resolve(false)
      }
    }
  }

  return {
    current,
    hasPending,
    voicePending,
    voiceListening: _voiceListening,
    requestOrderConfirm,
    requestOrderDecision,
    reviseCurrent,
    editCurrent,
    resolveCurrent,
    settle,
    registerConfirmHost
  }
}

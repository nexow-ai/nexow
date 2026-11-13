// ctx.room / ctx.wallet — the host half of a public widget's shared live board and
// of the viewer's wallet. One per bridge (per running iframe); useWidgetBridge
// merges `handlers` into its dispatch map and drives the room through pause,
// resume, a fresh document and dispose.
import type { SupabaseClient } from '@supabase/supabase-js'
import { getWidgetRecord } from '~/widgets/db'
import type { Database, Json } from '~/types/database.types'
import { useWidgetRooms, type WidgetRoomConsumer, type WidgetRoomHandle } from '~/composables/widgets/useWidgetRooms'
import { useWidgetRoomGrants } from '~/composables/widgets/useWidgetRoomGrants'
import { useSolanaWallet } from '~/composables/marketplace/useSolanaWallet'
import type { useOrderConfirm } from '~/composables/widgets/useOrderConfirm'
import type { WidgetRoomInfo, WidgetUser, WalletTransferResult } from '~/widgets/sandbox'
import { roomItemOf, type BridgeContext, type BridgeHandlers } from '~/widgets/bridge/helpers'

export function createBridgeRoomWallet(ctx: BridgeContext, deps: {
  supabase: SupabaseClient<Database>
  orderConfirm: ReturnType<typeof useOrderConfirm>
  currentWidgetUser: () => WidgetUser | null
}) {
  const { opts, post, shared } = ctx
  const { supabase, orderConfirm, currentWidgetUser } = deps

  // ── ctx.room / ctx.wallet ──────────────────────────────────────────────────
  // The live-room registry, the viewer's one-time consents, and the wallet
  // state are all captured HERE (setup context); the handlers below run from
  // postMessage events where composables can no longer be called.
  const rooms = useWidgetRooms()
  const roomGrants = useWidgetRoomGrants()
  const solWallet = useSolanaWallet()

  function widgetTitle(): string {
    const t = opts.title?.()
    return t && t.trim() ? t.trim() : 'This widget'
  }

  // One realtime handle per bridge (per running iframe); the registry dedupes
  // to one channel per lineage underneath. `roomWanted` remembers that the
  // CURRENT document asked for deliveries, so pause/resume can drop and
  // re-acquire the channel without the widget noticing.
  let roomHandle: WidgetRoomHandle | null = null
  let roomWanted = false
  let roomConsentInflight: Promise<boolean> | null = null
  let walletAddressConsentInflight: Promise<boolean> | null = null
  // One approval at a time per widget. Untrusted code can call proposeTransfer
  // in a loop; each call would otherwise append another non-dismissible modal
  // to the shared queue and wall off the host UI faster than it can be cleared.
  let walletTransferInflight = false

  /** The published identity ctx.room is keyed on. Preview hosts inject it via
   *  opts.lineageId; canvas widgets resolve it from their record — the sandbox
   *  itself never sees it (widget_usage precedent). */
  async function resolveRoomLineage(): Promise<string | null> {
    const injected = opts.lineageId?.()
    if (injected) return injected
    try {
      const record = await getWidgetRecord(opts.widgetId())
      return record?.lineage?.id ?? null
    } catch {
      return null
    }
  }

  type RoomInfoFull = WidgetRoomInfo & { ownerName: string | null }

  async function fetchRoomInfo(lineageId: string): Promise<RoomInfoFull> {
    const none: RoomInfoFull = { enabled: false, audience: null, canJoin: false, ownerName: null }
    const { data, error } = await supabase.rpc('widget_room_info', { p_lineage: lineageId })
    if (error || !data || typeof data !== 'object') return none
    const info = data as Record<string, unknown>
    const audience = info.audience
    return {
      enabled: info.enabled === true,
      audience: audience === 'everyone' || audience === 'followers' || audience === 'friends' || audience === 'friend_tag'
        ? audience
        : null,
      canJoin: info.canJoin === true,
      ownerName: typeof info.ownerName === 'string' ? info.ownerName : null
    }
  }

  const roomConsumer: WidgetRoomConsumer = {
    onChange: (item) => post({ type: 'room:deliver', kind: 'change', item }),
    onEvent: (event, payload, from) => post({ type: 'room:deliver', kind: 'event', event, payload, from }),
    onMembers: (members) => post({ type: 'room:deliver', kind: 'members', members })
  }

  /** Acquire (or reuse) this widget's room channel. Returns null once the
   *  widget is disposed or its screen is paused — an off-screen participant
   *  must not sit in the roster, and a disposed one has nobody left to release
   *  the handle. Callers treat null as the ctx.room no-op result. */
  function joinRoomChannel(lineageId: string): WidgetRoomHandle | null {
    if (shared.roomDisposed || shared.roomPaused) return null
    if (roomHandle) return roomHandle
    roomHandle = rooms.acquire(lineageId, roomConsumer)
    // Present the viewer in the roster only after they consented to the live
    // session (and only when signed in — anonymous presence is theatre).
    const user = currentWidgetUser()
    if (user && roomGrants.has(opts.widgetId(), 'room')) roomHandle.track(user)
    return roomHandle
  }

  function leaveRoomChannel(): void {
    roomHandle?.release()
    roomHandle = null
  }

  /** Forget the current document's room subscription and leave the channel (a fresh
   *  document, or the widget is gone). */
  function leaveRoom(): void {
    roomWanted = false
    leaveRoomChannel()
  }

  /** resumeData's half for the room: rejoin the channel the document had subscribed to. */
  function resumeRoom(): void {
    if (roomWanted && !shared.roomDisposed) {
      void resolveRoomLineage().then(async (lineageId) => {
        if (!lineageId || !roomWanted || shared.roomPaused || shared.roomDisposed || roomHandle) return
        const info = await fetchRoomInfo(lineageId)
        if (!info.enabled || !info.canJoin) return
        if (!roomWanted || shared.roomPaused || shared.roomDisposed) return
        joinRoomChannel(lineageId)
      })
    }
  }

  /**
   * The one-time "join live session" consent gating every ACTIVE room op
   * (put/delete/send + presence). Passive reads never come through here — RLS
   * already scopes them server-side. Single-flight so a burst of first writes
   * raises one modal, not a queue of identical ones.
   */
  function ensureRoomConsent(lineageId: string): Promise<boolean> {
    const widgetId = opts.widgetId()
    if (roomGrants.has(widgetId, 'room')) return Promise.resolve(true)
    if (roomConsentInflight) return roomConsentInflight
    roomConsentInflight = (async () => {
      try {
        const info = await fetchRoomInfo(lineageId)
        if (shared.roomDisposed) return false
        if (!info.enabled || !info.canJoin) return false
        const proceed = await orderConfirm.requestOrderConfirm({
          kind: 'roomJoin',
          widgetTitle: widgetTitle(),
          audience: info.audience,
          ownerName: info.ownerName
        })
        if (!proceed) return false
        // Record the consent even if the widget is gone by now — the person
        // said yes to THIS widget, and re-asking on the next mount would be
        // the annoying kind of safe. Joining, however, is skipped: a channel
        // acquired here would have no owner left to release it.
        roomGrants.grant(widgetId, 'room')
        if (shared.roomDisposed) return false
        // Join now so presence appears and the first send() has a channel; the
        // widget's own room:subscribe may not have fired yet.
        const handle = joinRoomChannel(lineageId)
        const user = currentWidgetUser()
        if (handle && user) handle.track(user)
        return true
      } finally {
        roomConsentInflight = null
      }
    })()
    return roomConsentInflight
  }

  /** The one-time "share my wallet address" consent, single-flighted for the
   *  same reason as the room join: a widget can fire address() in a loop, and
   *  each ungated call would stack another identical modal. */
  function ensureWalletAddressConsent(widgetId: string): Promise<boolean> {
    if (roomGrants.has(widgetId, 'walletAddress')) return Promise.resolve(true)
    if (walletAddressConsentInflight) return walletAddressConsentInflight
    walletAddressConsentInflight = (async () => {
      try {
        const proceed = await orderConfirm.requestOrderConfirm({
          kind: 'walletAddress',
          widgetTitle: widgetTitle()
        })
        if (!proceed) return false
        roomGrants.grant(widgetId, 'walletAddress')
        return true
      } finally {
        walletAddressConsentInflight = null
      }
    })()
    return walletAddressConsentInflight
  }

  /** Execute one ctx.wallet.proposeTransfer — approval modal on EVERY call, no
   *  remembered choice, decline is an expected outcome (never a rejection). */
  async function proposeWalletTransfer(params: Record<string, unknown>): Promise<WalletTransferResult> {
    if (!import.meta.client) return { status: 'unavailable', error: 'No wallet in this context' }
    const [{ isSolanaAddress }, solana] = await Promise.all([
      import('~/marketplace/usdc'),
      import('~/marketplace/solana')
    ])
    const to = typeof params.to === 'string' ? params.to.trim() : ''
    if (!isSolanaAddress(to)) return { status: 'failed', error: 'Invalid recipient address' }
    const amountUsdc = Math.round(Number(params.amountUsdc) * 1e6) / 1e6
    if (!Number.isFinite(amountUsdc) || amountUsdc <= 0) return { status: 'failed', error: 'Invalid amount' }
    // A backend-minted payment intent (ctx.wallet.createIntent on the server) rides along
    // as the memo, so `ctx.wallet.verify` can match the transfer on chain: the verifier
    // requires the memo to carry `nexow:<orderId>` and the intent id IS that order id.
    // Anything that is not a uuid is ignored — the widget cannot aim the memo at a
    // marketplace order, which is the one namespace collision that would matter.
    const paymentId = typeof params.paymentId === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(params.paymentId)
      ? params.paymentId.toLowerCase()
      : null
    const reason = typeof params.reason === 'string' && params.reason.trim()
      ? params.reason.trim().slice(0, 200)
      : undefined
    // v1 signs through an injected provider only: the mobile deep-link trip
    // destroys this page (and with it the widget awaiting the answer), so a
    // browser without one gets an honest 'unavailable' instead of a dead end.
    if (!solana.hasPhantom()) {
      return { status: 'unavailable', error: 'No signing wallet in this browser. Use a browser with the Phantom extension, or open this page in Phantom.' }
    }
    // One pending approval per widget: a loop of proposeTransfer calls must not
    // be able to stack non-dismissible modals over the whole app.
    if (walletTransferInflight) {
      return { status: 'failed', error: 'A transfer approval is already pending' }
    }
    let proceed = false
    walletTransferInflight = true
    try {
      proceed = await orderConfirm.requestOrderConfirm({
        kind: 'walletTransfer',
        widgetTitle: widgetTitle(),
        to,
        amountUsdc,
        reason
      })
    } finally {
      walletTransferInflight = false
    }
    if (!proceed) return { status: 'declined' }
    try {
      const chain = await solWallet.loadChain()
      // The memo stamps this transfer as widget-proposed ("nexow:widget:<id>")
      // — never the marketplace's order namespace, so it can't collide with a
      // purchase settlement — unless the widget passed a backend payment intent,
      // whose uuid becomes the memo the server-side verifier matches.
      const signature = await solana.payWithPhantom({
        sellerWallet: to,
        amount: amountUsdc,
        orderId: paymentId ?? `widget:${opts.widgetId()}`,
        mint: chain.usdcMint
      })
      return { status: 'approved', signature }
    } catch (err) {
      if (err instanceof solana.PayError) {
        if (err.code === 'rejected') return { status: 'declined' }
        if (err.code === 'noWallet') return { status: 'unavailable', error: 'No signing wallet in this browser' }
        return { status: 'failed', error: err.code }
      }
      return { status: 'failed', error: String((err as Error)?.message ?? err) }
    }
  }

  const handlers: Pick<BridgeHandlers, 'room:request' | 'room:subscribe' | 'room:unsubscribe' | 'wallet:request'> = {
    'room:request'(m) {
      // ctx.room — the shared live board of a PUBLIC widget, keyed to its
      // LINEAGE (like ctx.usage). Contract: every expected no-op (no lineage,
      // room off, outside the audience, consent declined) resolves
      // false/[]/null rather than rejecting. The server RPCs and RLS re-verify
      // everything; the checks here only short-circuit round trips.
      const reqId = m.reqId
      const method = typeof m.method === 'string' ? m.method : ''
      const params = (m.params && typeof m.params === 'object' ? m.params : {}) as Record<string, unknown>
      Promise.resolve()
        .then(async (): Promise<unknown> => {
          const lineageId = await resolveRoomLineage()
          if (!lineageId) {
            if (method === 'list' || method === 'members') return []
            if (method === 'get') return null
            if (method === 'info') return { enabled: false, audience: null, canJoin: false } satisfies WidgetRoomInfo
            if (method === 'put' || method === 'delete' || method === 'send') return false
            throw new Error(`ctx.room: unknown method '${method}'`)
          }
          if (method === 'info') {
            const info = await fetchRoomInfo(lineageId)
            return { enabled: info.enabled, audience: info.audience, canJoin: info.canJoin } satisfies WidgetRoomInfo
          }
          if (method === 'get') {
            const key = typeof params.key === 'string' ? params.key : ''
            if (!key || key.length > 200) return null
            const { data } = await supabase
              .from('widget_room_items')
              .select('key, value, author_id, updated_at')
              .eq('lineage_id', lineageId)
              .eq('key', key)
              // Tombstones are removals awaiting purge — a deleted key reads
              // as absent, exactly as a hard delete would have.
              .eq('deleted', false)
              .maybeSingle()
            return data ? roomItemOf(data) : null
          }
          if (method === 'list') {
            const prefix = typeof params.prefix === 'string' ? params.prefix : ''
            const limitRaw = typeof params.limit === 'number' ? Math.floor(params.limit) : 100
            const limit = Math.max(1, Math.min(200, limitRaw || 100))
            let q = supabase
              .from('widget_room_items')
              .select('key, value, author_id, updated_at')
              .eq('lineage_id', lineageId)
              .eq('deleted', false)
            // Prefix as a key-range scan — served by the primary key index.
            if (prefix) q = q.gte('key', prefix).lt('key', prefix + '\uffff')
            const { data } = await q.order('key', { ascending: true }).limit(limit)
            return (data ?? []).map(roomItemOf)
          }
          if (method === 'put') {
            const key = typeof params.key === 'string' ? params.key : ''
            if (!key || key.length > 200) return false
            let value: unknown
            try {
              value = JSON.parse(JSON.stringify(params.value ?? null))
            } catch {
              return false
            }
            if (!(await ensureRoomConsent(lineageId))) return false
            const { data: ok, error } = await supabase.rpc('widget_room_put', {
              p_lineage: lineageId,
              p_key: key,
              p_value: value as Json
            })
            // A rate-limited or refused write is an expected false, not a throw.
            return !error && !!ok
          }
          if (method === 'delete') {
            const key = typeof params.key === 'string' ? params.key : ''
            if (!key) return false
            if (!(await ensureRoomConsent(lineageId))) return false
            const { data: ok, error } = await supabase.rpc('widget_room_delete', {
              p_lineage: lineageId,
              p_key: key
            })
            return !error && !!ok
          }
          if (method === 'send') {
            const event = typeof params.event === 'string' ? params.event : ''
            if (!event) return false
            let payload: unknown
            try {
              payload = params.payload === undefined ? undefined : JSON.parse(JSON.stringify(params.payload))
            } catch {
              return false
            }
            // Ephemeral events need a live channel. While the widget's screen
            // is off (or after it closed) there is deliberately none — a timer
            // that keeps sending must not drag the viewer back into the roster.
            if (shared.roomPaused || shared.roomDisposed) return false
            if (!(await ensureRoomConsent(lineageId))) return false
            const handle = joinRoomChannel(lineageId)
            return handle ? handle.send(event, payload, currentWidgetUser()) : false
          }
          if (method === 'members') {
            if (shared.roomPaused || shared.roomDisposed) return []
            const info = await fetchRoomInfo(lineageId)
            if (!info.enabled || !info.canJoin) return []
            const handle = joinRoomChannel(lineageId)
            // Wait briefly for the first presence sync: reading the roster
            // synchronously right after joining would always answer [].
            return handle ? await handle.roster() : []
          }
          throw new Error(`ctx.room: unknown method '${method}'`)
        })
        .then((result) => post({ type: 'room:response', reqId, result }))
        .catch((err) => post({ type: 'room:response', reqId, error: String((err as Error)?.message ?? err) }))
    },
    'room:subscribe'() {
      // The widget registered its first room handler — start realtime
      // deliveries. Passive (no consent needed to LISTEN: RLS decides what the
      // subscriber may receive); presence-tracking still waits for the grant.
      roomWanted = true
      if (shared.roomPaused || shared.roomDisposed) return
      void resolveRoomLineage().then(async (lineageId) => {
        if (!lineageId || !roomWanted || shared.roomPaused || shared.roomDisposed || roomHandle) return
        const info = await fetchRoomInfo(lineageId)
        if (!info.enabled || !info.canJoin) return
        if (!roomWanted || shared.roomPaused || shared.roomDisposed) return
        joinRoomChannel(lineageId)
      })
    },
    'room:unsubscribe'() {
      roomWanted = false
      leaveRoomChannel()
    },
    'wallet:request'(m) {
      // ctx.wallet — every path is consent-gated in HOST chrome: a one-time
      // per-widget grant for the address, an approval modal for every transfer.
      const reqId = m.reqId
      const method = typeof m.method === 'string' ? m.method : ''
      const params = (m.params && typeof m.params === 'object' ? m.params : {}) as Record<string, unknown>
      Promise.resolve()
        .then(async (): Promise<unknown> => {
          if (method === 'address') {
            if (!import.meta.client) return null
            const widgetId = opts.widgetId()
            if (!(await ensureWalletAddressConsent(widgetId))) return null
            if (solWallet.address.value) return solWallet.address.value
            // Consent given but no wallet connected yet: a silent restore is
            // free; an explicit connect popup is coherent right after consent.
            const solana = await import('~/marketplace/solana')
            if (!solana.hasPhantom()) return null
            try {
              await solWallet.restore()
              if (solWallet.address.value) return solWallet.address.value
              return await solana.connectPhantom()
            } catch {
              return null
            }
          }
          if (method === 'proposeTransfer') {
            return await proposeWalletTransfer(params)
          }
          throw new Error(`ctx.wallet: unknown method '${method}'`)
        })
        .then((result) => post({ type: 'wallet:response', reqId, result }))
        .catch((err) => post({ type: 'wallet:response', reqId, error: String((err as Error)?.message ?? err) }))
    }
  }

  return { handlers, widgetTitle, leaveRoomChannel, leaveRoom, resumeRoom }
}

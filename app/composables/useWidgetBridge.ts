// Bridges postMessage between the host and a sandboxed widget iframe. Keeps
// WidgetRuntime thin: it owns the iframe element, theme, and code, and hands us
// accessor callbacks. We resolve data/trading requests to the right provider +
// the user's connection (the host holds the keys; the iframe only sees results)
// and stream subscriptions back in. Behaviour is identical to the old inline
// implementation in WidgetRuntime.vue — only the dispatch was tidied into a map.
import type { ClosePositionParams, DataParams, OrderParams, WidgetTheme } from '~/utils/widgetContract'
import type { WidgetLogEntry } from '~/utils/widgetDb'
import { PROVIDERS, defaultProviderFor, type ProviderConnection } from '~/utils/providers'
import { useConnectors } from '~/composables/useConnectors'
import { useWidgetBus } from '~/composables/useWidgetBus'

// Account / trading: when no provider is named, pick the first connected broker
// that exposes the requested capability (currently OANDA).
type BrokerCapability = 'fetchAccount' | 'fetchPositions' | 'placeOrder' | 'closePosition'

export function useWidgetBridge(opts: {
  iframe: () => HTMLIFrameElement | null
  widgetId: () => string
  code: () => string
  theme: () => WidgetTheme
  onContextMenu: (p: { x: number; y: number }) => void
  onDblClick: () => void
  onLog: (e: WidgetLogEntry) => void
}): { onMessage(e: MessageEvent): void; clearSubs(): void; dispose(): void } {
  const { connections } = useConnectors()
  const bus = useWidgetBus()

  // Resolve a data request to its provider + the user's connection (if any). The
  // host holds the keys; the iframe only ever sees the resulting candles.
  function resolve(params: DataParams): { provider: (typeof PROVIDERS)[string]; conn: ProviderConnection | null } {
    const id = params.provider || defaultProviderFor(params.symbol)
    const provider = PROVIDERS[id]
    if (!provider) throw new Error(`Unknown data provider: ${id}`)
    const conn = connections.value[id] ?? null
    if (provider.requiresKey && !conn) throw new Error(`Connect ${provider.name} to use this data`)
    return { provider, conn }
  }

  function resolveCapable(
    params: { provider?: string } | undefined,
    capability: BrokerCapability
  ): { provider: (typeof PROVIDERS)[string]; conn: ProviderConnection | null } {
    if (params?.provider) {
      const { provider, conn } = resolve({ symbol: '', provider: params.provider })
      if (!provider[capability]) throw new Error(`${provider.name} does not support this operation`)
      return { provider, conn }
    }
    for (const id of Object.keys(connections.value)) {
      const provider = PROVIDERS[id]
      if (provider?.[capability]) return { provider, conn: connections.value[id] ?? null }
    }
    throw new Error('Connect a broker (e.g. OANDA) for this operation')
  }

  // Host-side subscriptions for the live iframe, keyed by the iframe's subId.
  const hostSubs = new Map<number, () => void>()

  function clearSubs() {
    for (const unsub of hostSubs.values()) {
      try {
        unsub()
      } catch {
        // ignore
      }
    }
    hostSubs.clear()
  }

  function post(msg: Record<string, unknown>) {
    opts.iframe()?.contentWindow?.postMessage({ __nexow: true, ...msg }, '*')
  }

  // Each handler receives the validated message; the dispatch below picks one by
  // m.type. This replaces the old if/else ladder while preserving exact behavior
  // for every message type, including the data:request method branches.
  const handlers: Record<string, (m: any) => void> = {
    contextmenu(m) {
      const rect = opts.iframe()?.getBoundingClientRect()
      opts.onContextMenu({ x: (rect?.left ?? 0) + Number(m.x), y: (rect?.top ?? 0) + Number(m.y) })
    },
    dblclick() {
      opts.onDblClick()
    },
    log(m) {
      const level = m.level === 'warn' || m.level === 'error' ? m.level : 'log'
      opts.onLog({ level, message: String(m.message ?? ''), time: Date.now() })
    },
    error(m) {
      // Boot/uncaught failure surfaced by the iframe's showError().
      opts.onLog({ level: 'error', message: String(m.message ?? ''), time: Date.now() })
    },
    ready() {
      // Fresh document — drop any stale subscriptions and boot the widget.
      clearSubs()
      // (Re)register this widget with the routing hub so Links can deliver into
      // it. Idempotent: a frame swap re-handshakes and overwrites the entry.
      bus.registerBridge(opts.widgetId(), (topic, payload) =>
        post({ type: 'bus:deliver', topic, payload })
      )
      post({ type: 'init', code: opts.code(), theme: opts.theme() })
    },
    'bus:emit'(m) {
      // The widget broadcast a semantic event — route it through any Links.
      bus.publish(opts.widgetId(), String(m.topic), m.payload)
    },
    'data:request'(m) {
      if (m.method === 'history') {
        const params = m.params as DataParams
        Promise.resolve()
          .then(() => {
            const { provider, conn } = resolve(params)
            return provider.fetchHistory(params, conn)
          })
          .then((result) => post({ type: 'data:response', reqId: m.reqId, result }))
          .catch((err) => post({ type: 'data:response', reqId: m.reqId, error: String(err?.message ?? err) }))
      } else if (m.method === 'account' || m.method === 'positions') {
        const params = m.params as { provider?: string } | undefined
        Promise.resolve()
          .then((): Promise<unknown> => {
            if (m.method === 'account') {
              const { provider, conn } = resolveCapable(params, 'fetchAccount')
              return provider.fetchAccount!(conn)
            }
            const { provider, conn } = resolveCapable(params, 'fetchPositions')
            return provider.fetchPositions!(conn)
          })
          .then((result) => post({ type: 'data:response', reqId: m.reqId, result }))
          .catch((err) => post({ type: 'data:response', reqId: m.reqId, error: String(err?.message ?? err) }))
      } else if (m.method === 'order' || m.method === 'closePosition') {
        const params = m.params as (OrderParams & ClosePositionParams) | undefined
        Promise.resolve()
          .then((): Promise<unknown> => {
            if (m.method === 'order') {
              const { provider, conn } = resolveCapable(params, 'placeOrder')
              return provider.placeOrder!(params as OrderParams, conn)
            }
            const { provider, conn } = resolveCapable(params, 'closePosition')
            return provider.closePosition!(params as ClosePositionParams, conn)
          })
          .then((result) => post({ type: 'data:response', reqId: m.reqId, result }))
          .catch((err) => post({ type: 'data:response', reqId: m.reqId, error: String(err?.message ?? err) }))
      }
    },
    'data:subscribe'(m) {
      const subId = m.subId as number
      try {
        const params = m.params as DataParams
        const { provider, conn } = resolve(params)
        const unsub = provider.subscribe(params, conn, (candle) =>
          post({ type: 'data:tick', subId, candle })
        )
        hostSubs.set(subId, unsub)
      } catch {
        // Unresolvable subscription (e.g. provider not connected) — history()
        // already surfaced the error to the widget; nothing to stream.
      }
    },
    'data:unsubscribe'(m) {
      const unsub = hostSubs.get(m.subId as number)
      if (unsub) {
        unsub()
        hostSubs.delete(m.subId as number)
      }
    },
  }

  function onMessage(e: MessageEvent) {
    if (e.source !== opts.iframe()?.contentWindow) return
    const m = e.data
    if (!m || m.__nexow !== true) return
    handlers[m.type]?.(m)
  }

  // Full teardown on widget unmount: drop subscriptions and deregister from the
  // hub. (A plain frame swap only clearSubs()s; the new 'ready' re-registers.)
  function dispose() {
    clearSubs()
    bus.unregisterBridge(opts.widgetId())
  }

  return { onMessage, clearSubs, dispose }
}

// One host-side window 'message' listener shared by every widget/link iframe.
//
// Without this, each WidgetRuntime and LinksRuntime registers its OWN global
// 'message' listener, so the browser fans every postMessage out to all N of them
// and each does a source comparison before discarding — O(N) per message and N
// listener registrations. Here a single listener routes each message straight to
// the owning frame's handler via a Map<Window, consumer>, so routing is O(1) after
// a frame's first message.
//
// A frame's contentWindow is null until it boots and changes on every frame swap,
// so the map can't be populated up front — it's filled lazily on a cache miss by
// asking the live consumer set which one owns the source window, then caching it.

export interface FrameConsumer {
  /** True when `w` is this consumer's current iframe contentWindow. */
  matches: (w: Window) => boolean
  /** The origin this frame's messages must carry: its real origin on the sandbox host, or
   *  'null' for an opaque srcdoc frame. Omitted = unchecked (legacy consumers). */
  origin?: () => string
  /** Handle a message already known to originate from this consumer's frame. */
  handle: (e: MessageEvent) => void
}

const consumers = new Set<FrameConsumer>()
const byWindow = new Map<Window, FrameConsumer>()
let installed = false

// Exported for tests; in the browser it's wired to the single window listener.
export function dispatch(e: MessageEvent): void {
  const m = e.data
  // Cheap O(1) reject of foreign traffic (HMR, devtools, extensions) before any
  // consumer scan — only our iframes post `__nexow` messages.
  if (!m || m.__nexow !== true) return
  const src = e.source as Window | null
  if (!src) return

  let owner = byWindow.get(src)
  if (!owner) {
    // Unknown source — a freshly-booted or frame-swapped iframe. Find its owner
    // and cache the mapping, evicting any stale window the consumer used before.
    for (const c of consumers) {
      if (c.matches(src)) {
        for (const [w, o] of byWindow) if (o === c) byWindow.delete(w)
        byWindow.set(src, c)
        owner = c
        break
      }
    }
  }
  // A frame that navigated away from the origin it was created on (or a window that merely
  // shares our `source` mapping) must not keep speaking for it.
  if (owner?.origin && e.origin !== owner.origin()) return
  owner?.handle(e)
}

/** Register a frame's message handler. Returns an unregister fn. Installs the
 *  single window listener on first use. */
export function registerFrameHandler(consumer: FrameConsumer): () => void {
  consumers.add(consumer)
  if (!installed && typeof window !== 'undefined') {
    window.addEventListener('message', dispatch)
    installed = true
  }
  return () => {
    consumers.delete(consumer)
    for (const [w, o] of byWindow) if (o === consumer) byWindow.delete(w)
  }
}

// Lightweight app-wide notification channel that plain (non-Vue) modules can use.
//
// Utils like safeStorage / widgetDb run outside component context, so they can't
// call useToast() directly. They call notify() here instead; a client plugin
// registers a sink that forwards to Nuxt UI's toaster. Until a sink is registered
// (SSR, early boot, tests) notify() still logs to the console, so a failure is
// never fully silent. This is the "make data-loss observable" surface for the
// durability work (SCALABILITY_FINDINGS #22, #28).

export type NotifyLevel = 'info' | 'success' | 'warn' | 'error'

/** A button on the toast — e.g. "See what happened" on a failed sync. */
export interface AppNoticeAction {
  label: string
  onClick: () => void
}

export interface AppNotice {
  level: NotifyLevel
  title: string
  description?: string
  /**
   * What this notice is ABOUT — 'achievement' | 'promo' | 'tip' | 'alert' | 'error' |
   * 'system'. Recorded into the account's durable notice history (Account → Notices),
   * where it is what makes the log chartable. Omit and it is inferred from the level;
   * set it when the notice is a milestone or an offer rather than plain chrome.
   * Typed as the string union in ~/account/noticeEvent — kept structural here so this
   * module stays the dependency-free bottom of the stack.
   */
  kind?: 'achievement' | 'promo' | 'tip' | 'alert' | 'error' | 'system'
  /** Which subsystem is speaking ('credits', 'sync', 'marketplace', …). Defaults to 'app'. */
  source?: string
  /** Small structured payload kept with the history row for drill-down. Scalars only. */
  meta?: Record<string, string | number | boolean>
  /** Set false for pure UI chatter that isn't account history (a copied-to-clipboard
   *  confirmation). Everything else is recorded. */
  record?: boolean
  /** How long to show it, in ms. `0` keeps it up until dismissed. Omit for the toaster's
   *  default. A routine success should be brief; something the user must ACT on should not
   *  vanish before they've read it. */
  duration?: number
  actions?: AppNoticeAction[]
  /** Makes the whole toast a button (its actions keep their own clicks). For a notice
   *  that IS a doorway — an invitation that just arrived — rather than a report. */
  onClick?: () => void
  /** Bypass the identical-title throttle. For notices the user's own action just triggered,
   *  where swallowing the second one would look like the app ignored them. */
  force?: boolean
}

type Sink = (n: AppNotice) => void

let _sink: Sink | null = null
// Throttle identical titles so a burst of repeated write failures (e.g. a full
// disk hit on every debounced persist) can't flood the UI with toasts.
const _lastShown = new Map<string, number>()
const THROTTLE_MS = 8000

/** Wire the UI toaster (called once from a client plugin). */
export function registerNotifySink(sink: Sink): void {
  _sink = sink
}

/** Drop the identical-title throttle. Tests call this so a prior case's notice
 *  cannot swallow the next case's for 8s; production never needs it. */
export function clearNotifyThrottle(): void {
  _lastShown.clear()
}

/** Surface a notice: always logs; routes to the UI when a sink is registered. */
export function notify(n: AppNotice): void {
  const line = `[nexow] ${n.title}${n.description ? ` — ${n.description}` : ''}`
  if (n.level === 'error') console.error(line)
  else if (n.level === 'warn') console.warn(line)
  if (!_sink) return
  if (!n.force) {
    const now = Date.now()
    const last = _lastShown.get(n.title) ?? 0
    if (now - last < THROTTLE_MS) return
    _lastShown.set(n.title, now)
  }
  // The sink must never throw back into a storage/data caller.
  try {
    _sink(n)
  } catch {
    /* ignore toaster failures */
  }
}

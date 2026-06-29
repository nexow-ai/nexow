// Shared poll loop for the REST-polled venues (OANDA / Alpaca / Alpha Vantage).
// Replaces three byte-identical setTimeout loops with one factory and adds the
// resilience they all lacked: capped exponential backoff on failure, a
// fatal-vs-transient classification, and surfacing a terminal error to the widget
// instead of re-arming the same fixed-cadence poll forever — which on a dead key
// or an exhausted Alpha Vantage quota meant invisible, indefinite hammering
// (SCALABILITY_FINDINGS #17, #31).

const MAX_BACKOFF_MS = 5 * 60_000

/**
 * Classify a polling error. Auth failures and quota exhaustion are FATAL — stop
 * polling and surface to the widget, since retrying can't help and only wastes
 * the user's quota. Transient errors (network blips, 429, 5xx) back off and keep
 * retrying.
 */
export function classifyPollError(err: unknown): { fatal: boolean; message: string } {
  const e = (err ?? {}) as {
    status?: number
    statusCode?: number
    response?: { status?: number }
    data?: { message?: string }
    message?: string
  }
  const status = e.status ?? e.statusCode ?? e.response?.status
  const message = String(e.data?.message ?? e.message ?? err ?? 'Live data error')
  if (status === 401 || status === 403) {
    return { fatal: true, message: 'Authentication failed — check this connection’s API key.' }
  }
  if (/\binvalid\b.*\bkey\b|unauthor|key (was )?rejected|key is invalid/i.test(message)) {
    return { fatal: true, message: 'This connection’s API key was rejected.' }
  }
  // Alpha Vantage signals its 25/day quota with a plain-text note (HTTP 200), not
  // a 429 — match its wording so we stop instead of burning the rest of the quota.
  if (/requests per day|standard api rate limit|thank you for using alpha vantage|api call frequency|rate-limited/i.test(message)) {
    return { fatal: true, message: 'Alpha Vantage rate limit reached — live updates paused.' }
  }
  return { fatal: false, message }
}

export interface PollingSubscribeOptions<T> {
  /** Fetch the latest value; return undefined when there's nothing new. */
  fetchLast: () => Promise<T | undefined>
  /** Deliver a fetched value to the subscriber. */
  onValue: (v: T) => void
  /** Normal (success) poll cadence in ms. */
  baseMs: number
  /** Called once with a terminal error when polling stops (auth/quota). */
  onError?: (message: string) => void
}

/** Start a resilient poll loop; returns an unsubscribe fn that halts it. */
export function pollingSubscribe<T>(opts: PollingSubscribeOptions<T>): () => void {
  let stopped = false
  let timer: ReturnType<typeof setTimeout> | null = null
  let failures = 0
  const poll = async () => {
    if (stopped) return
    let delay = opts.baseMs
    try {
      const v = await opts.fetchLast()
      if (v !== undefined && !stopped) opts.onValue(v)
      failures = 0
    } catch (err) {
      const { fatal, message } = classifyPollError(err)
      if (fatal) {
        if (!stopped) opts.onError?.(message)
        return // stop — don't re-arm against a dead key / exhausted quota
      }
      failures++
      // base * 2^n, capped, plus jitter so many widgets don't retry in lockstep.
      delay = Math.min(opts.baseMs * 2 ** Math.min(failures, 10), MAX_BACKOFF_MS) + Math.floor(Math.random() * 250)
    }
    if (!stopped) timer = setTimeout(poll, delay)
  }
  void poll()
  return () => {
    stopped = true
    if (timer) clearTimeout(timer)
  }
}

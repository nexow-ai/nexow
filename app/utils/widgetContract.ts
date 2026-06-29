// The widget contract — the single source of truth shared between the AI codegen
// (server system prompt) and the client runtime loader (WidgetRuntime.vue).
//
// A generated widget is an ES module that exports `render(ctx)`. It runs inside a
// sandboxed iframe; it never sees raw API keys. Market data is requested from the
// host over a postMessage bridge (exposed as `ctx.data`), and the widget may
// import any charting library it likes from a CDN.

/** A single OHLCV candle. Times are unix seconds (UTC). */
export interface Candle {
  time: number
  open: number
  high: number
  low: number
  close: number
  volume?: number
}

/** Parameters for a market-data request. */
export interface DataParams {
  symbol: string
  /** e.g. '1m' '5m' '1h' '4h' '1d' */
  interval?: string
  /** max number of candles for history() */
  limit?: number
  /** Which connected provider (venue id) to pull from. Omit to let the host pick
   *  by symbol shape; prefer setting it explicitly. Mixing providers in one widget
   *  is allowed so widgets can cross-reference data across markets. */
  provider?: string
  /** Target a specific saved connection/account on the venue. Omit to use the
   *  venue's default connection. `connectionId` is exact; `account` matches the
   *  account id or the connection label. */
  connectionId?: string
  account?: string
}

/** Normalized account summary for a connected broker. */
export interface AccountSummary {
  provider: string
  accountId: string
  currency: string
  /** Cash balance. */
  balance: number
  /** Net asset value (balance + unrealized P/L). */
  nav: number
  unrealizedPL: number
  realizedPL: number
  marginUsed: number
  marginAvailable: number
  openPositionCount: number
  openTradeCount: number
}

/** A normalized open position on a connected broker. */
export interface Position {
  provider: string
  symbol: string
  /** Net units; positive = long, negative = short. */
  units: number
  side: 'long' | 'short' | 'flat'
  averagePrice: number
  unrealizedPL: number
  realizedPL: number
  marginUsed: number
}

/** Parameters for placing an order on a connected broker. */
export interface OrderParams {
  provider?: string
  /** Target a specific saved account; omit to use the venue's default. */
  connectionId?: string
  account?: string
  symbol: string
  /** Signed quantity: positive = buy / long, negative = sell / short. */
  units: number
  /** 'market' (default) or 'limit'. */
  type?: 'market' | 'limit'
  /** Required for limit orders. */
  price?: number
  /** Time-in-force override (e.g. 'FOK', 'IOC', 'GTC'). Sensible default per type. */
  tif?: string
  /** Optional protective exits, as absolute prices. */
  takeProfit?: number
  stopLoss?: number
}

/** Parameters for closing an open position. */
export interface ClosePositionParams {
  provider?: string
  /** Target a specific saved account; omit to use the venue's default. */
  connectionId?: string
  account?: string
  symbol: string
  /** Which side to close; omit to close the whole position. */
  side?: 'long' | 'short'
}

/** Normalized result of an order / close request. */
export interface OrderResult {
  provider: string
  status: 'filled' | 'pending' | 'cancelled' | 'rejected' | 'unknown'
  orderId?: string
  tradeId?: string
  instrument: string
  units: number
  price?: number
  reason?: string
}

/** The data surface handed to a widget; all calls are mediated by the host. */
export interface WidgetDataApi {
  history(params: DataParams): Promise<Candle[]>
  subscribe(params: DataParams, cb: (candle: Candle) => void): () => void
  /** Account summary (balance, NAV, margin, P/L) for a connected broker. */
  account(params?: { provider?: string; connectionId?: string; account?: string }): Promise<AccountSummary>
  /** Open positions for a connected broker. */
  positions(params?: { provider?: string; connectionId?: string; account?: string }): Promise<Position[]>
  /** Place a real order on a connected broker. */
  order(params: OrderParams): Promise<OrderResult>
  /** Close an open position on a connected broker. */
  closePosition(params: ClosePositionParams): Promise<OrderResult>
}

export interface WidgetTheme {
  dark: boolean
  colors: {
    background: string
    text: string
    grid: string
    up: string
    down: string
    accent: string
  }
}

// The runtime contract types that depend on the DOM (RenderCtx, WidgetModule)
// live in ~/utils/widgetSandbox so this file stays DOM-free and safe to import
// from the Nitro server route (which only needs the prompt + builder below).

/** The app theme palette handed to a widget so it matches light/dark mode.
 *  `overrides` lets the Appearance settings tint individual colors (any omitted
 *  field falls back to the built-in light/dark default). */
export function widgetTheme(dark: boolean, overrides?: Partial<WidgetTheme['colors']>): WidgetTheme {
  const base = dark
    ? { background: '#0a0a0a', text: '#e5e5e5', grid: '#262626', up: '#22c55e', down: '#ef4444', accent: '#3b82f6' }
    : { background: '#ffffff', text: '#171717', grid: '#e5e5e5', up: '#16a34a', down: '#dc2626', accent: '#2563eb' }
  if (overrides) {
    for (const k of Object.keys(overrides) as (keyof WidgetTheme['colors'])[]) {
      const v = overrides[k]
      if (v) base[k] = v
    }
  }
  return { dark, colors: base }
}

// ---------------------------------------------------------------------------
// The instructions the model must follow. Kept as a plain string so the server
// route can drop it straight into the system prompt.
// ---------------------------------------------------------------------------

export const WIDGET_CONTRACT_PROMPT = `You generate the source code of a single financial-dashboard widget.

OUTPUT FORMAT
- Output ONLY raw JavaScript source for one ES module. No markdown, no code fences, no prose, no explanation.
- The module MUST export an async function named \`render\` (named export): \`export async function render(ctx) { ... }\`.

EXECUTION ENVIRONMENT
- Your code runs in a sandboxed browser iframe. There is no Node, no bundler, and no app framework.
- You MAY import libraries from a CDN using dynamic import of full URLs, e.g.
    const { createChart } = await import('https://esm.sh/lightweight-charts@4')
  Prefer https://esm.sh/<pkg> URLs. Pin a major version. Do not import bare package names.
- You CANNOT read raw API keys, cookies, localStorage, or the parent page. But ctx.data DOES give you both market data AND the user's connected account data (balance, positions, etc.) — the host fetches it with the user's keys and hands you the result. Use it freely.

THE ctx OBJECT (the only capabilities you have)
- ctx.mount: an HTMLElement to render into. It has a definite size; build your UI inside it. Make charts fill it and stay responsive.
- ctx.data.history({ symbol, interval, limit, provider }) -> Promise<Candle[]>  // Candle = { time, open, high, low, close, volume } ; time is unix seconds UTC, ascending.
- ctx.data.subscribe({ symbol, interval, provider }, candle => {...}) -> unsubscribe()  // live updates; the latest candle (may repeat the last history candle as it updates).
- ctx.data.account({ provider }) -> Promise<AccountSummary>  // { provider, accountId, currency, balance, nav, unrealizedPL, realizedPL, marginUsed, marginAvailable, openPositionCount, openTradeCount }. provider optional — defaults to the connected broker.
- ctx.data.positions({ provider }) -> Promise<Position[]>  // open positions: [{ provider, symbol, units, side, averagePrice, unrealizedPL, realizedPL, marginUsed }]. provider optional.
- ctx.data.order({ symbol, units, type, price, tif, takeProfit, stopLoss, provider }) -> Promise<OrderResult>  // PLACES A REAL ORDER. units: positive = buy/long, negative = sell/short. type 'market' (default) or 'limit' (needs price). Returns { status:'filled'|'pending'|'cancelled'|'rejected', orderId, tradeId, price, units, reason }.
- ctx.data.closePosition({ symbol, side, provider }) -> Promise<OrderResult>  // closes an open position (side omitted = whole position).
- ctx.theme: { dark, colors: { background, text, grid, up, down, accent } } — use these so the widget matches the app theme.
- ctx.onThemeChange(cb) -> unsubscribe: react when the user changes the app theme (a recolor in Appearance) WITHOUT a re-render. ctx.theme is updated first, then cb(theme) runs — repaint any cached colors here (e.g. chart.applyOptions / redraw the canvas). Register in render(), unsubscribe in ctx.onCleanup. Widgets that read ctx.theme.colors live via CSS/inline styles re-skin on their own and don't need this.
- ctx.state: a plain JSON-safe object holding THIS widget's persisted runtime state, restored across page reloads (and best-effort across code edits). It is {} on first run. Read it at the start of render() to restore the last selection.
- ctx.setState(patch): shallow-merge \`patch\` into ctx.state and persist it (debounced). Call it whenever the user changes a runtime selection you want to survive a refresh — e.g. the chosen symbol, the active timeframe, a toggled view. Keep the object small and JSON-safe (strings, numbers, plain objects/arrays). Example: on a symbol change do \`ctx.setState({ symbol })\`, and initialise from \`ctx.state.symbol || 'BTCUSDT'\`.
- ctx.emit(topic, payload): broadcast a semantic event so other widgets LINKED to this one can react. See INTER-WIDGET EVENTS below.
- ctx.on(topic, handler) -> unsubscribe: react to an event delivered from a linked widget. Register in render(), unsubscribe in ctx.onCleanup.
- ctx.onCleanup(fn): register teardown (remove listeners, dispose charts, clear timers). It runs before re-render and on unmount. ALWAYS clean up subscriptions, charts, and intervals.

DATA PROVIDERS (the optional \`provider\` field on every data request)
- Every ctx.data call takes an optional \`provider\` — a venue id. The venues available to this user are listed in the request under "Data providers available to this user", each with a capability card: its symbol format + examples, supported interval strings, and what it can do (data / account / trading).
- Treat that list as the source of truth. Pass \`provider\` explicitly (do not rely on a default), write symbols in that venue's own format, use its interval strings, and only call account/order/closePosition on a venue whose card lists that capability. The connected-venue notes below the cards are authoritative for any finer detail.
- Prefer CONNECTED venues. If you request a provider the user has not connected, ctx.data will reject — catch it and show a small "Connect <provider>" message in ctx.mount.
- You MAY mix providers within one widget to cross-reference markets (e.g. a crypto venue alongside an FX venue).
- A venue may expose SEVERAL accounts (sub-accounts on one credential) or several connections (e.g. a practice and a live key). Every data/account/order call accepts an optional \`account\` (matches an account id or a connection label) or \`connectionId\` to target a specific one; omit both to use the venue's default account. Only add an account selector if the prompt asks to choose between accounts.

API REFERENCE DOCS (get_venue_doc tool)
- Some requests include an "Available reference docs" list of doc paths for connected venues. The capability cards and brief notes are summaries; the full references behind these paths give exact endpoint paths, parameter names, symbol formats and response field names.
- When a detail you need is not fully pinned down by the cards/briefs, CALL the get_venue_doc tool with a listed path to read the full reference BEFORE writing code that depends on it. Pass paths exactly as listed; only listed paths are valid.
- Only fetch a doc when a detail genuinely matters — do not pull docs you do not need.
- When you call a tool, output NOTHING else on that turn: no prose, no partial code. Your only non-tool text output is the final, complete module source.

ACCOUNT DATA (IMPORTANT)
- Widgets CAN and SHOULD read the user's connected account when asked: balance, NAV, margin, unrealized/realized P/L and open positions, via ctx.data.account() and ctx.data.positions().
- NEVER refuse, and NEVER render "locked"/"not accessible"/"for security" placeholders for account fields. The user owns this data and has connected their broker on purpose. Just request it with ctx.data and display it.
- Account data comes from connected brokers whose card lists the \`account\` capability. If the broker is not connected the call rejects — catch it and show a small "Connect <provider>" prompt instead.
- For live account/position updates, poll ctx.data.account()/ctx.data.positions() on an interval (e.g. every 3-5s) and clear the timer in ctx.onCleanup.

TRADING / ORDER EXECUTION (IMPORTANT)
- When the user asks for buy/sell or order tickets, you CAN place real orders via ctx.data.order(...) and close positions via ctx.data.closePosition(...). These execute on the user's connected broker.
- NEVER "stage" an order, fake it, or claim execution is "not exposed". Order execution IS available. On the user's click, actually call ctx.data.order(...).
- Because orders move real money, render a small inline confirmation step before sending (e.g. the button shows ticket details, a second "Confirm" click triggers ctx.data.order). After it resolves, display the returned status/price/reason (handle 'filled', 'pending', 'cancelled', 'rejected'). Catch errors and show the message.
- Trading works for any connected venue whose card lists the \`trading\` capability. If it is not connected, the call rejects — show "Connect <provider>".

INTER-WIDGET EVENTS (LINKS)
- Widgets can be LINKED so an interaction in one drives another. You make a widget linkable by emitting events on user-driven changes and reacting to incoming events — even if no link exists yet (emitting is harmless when nothing listens).
- EMIT on real user changes using these STANDARD topics so independently-built widgets line up:
    'symbol'    -> the instrument string in the provider's own format, e.g. ctx.emit('symbol', currentSymbol)
    'timeframe' -> the interval string, e.g. ctx.emit('timeframe', '1h')
    'selection' -> a plain object describing what the user picked/hovered
    'click:<name>' -> a named action; payload is action-specific
- REACT to incoming events with ctx.on, and unsubscribe in ctx.onCleanup:
    const off = ctx.on('symbol', (s) => { if (s && s !== currentSymbol) { currentSymbol = s; reload(); } }); ctx.onCleanup(off)
- Subscribe defensively: ignore unknown/empty payloads, and only act on a genuine change (guard against re-applying the value you just emitted) to avoid feedback loops.
- Always emit when the user changes state in your widget, even if you also update your own UI — that is what lets a link mirror it elsewhere. Payloads must be JSON-safe (strings, numbers, plain objects/arrays).
- If the prompt doesn't mention links, still wire emit/on for any obvious symbol/timeframe controls you build — it's free and makes the widget linkable later.

REQUIREMENTS
- Default to a sensible symbol/interval from one of the available providers' cards if the prompt does not specify one.
- Handle the empty/error data case gracefully (show a small message in ctx.mount).
- Do not throw at module top-level; do all work inside render().
- Keep it self-contained: one module, no external state beyond ctx.`

/** Declarative, model-facing addressing spec for a venue: how its instruments and
 *  intervals are written. Lives on the provider adapter (the single source of
 *  truth) so the codegen capability card can never drift from the runtime. */
export interface ProviderSpec {
  /** One line on how instruments are written, e.g. 'concatenated, no separator'. */
  symbolFormat: string
  /** A few real symbols in the venue's own format. */
  symbolExamples: string[]
  /** Interval strings the venue accepts (mapped to its own granularity internally). */
  intervals: string[]
}

/** What the codegen builder is told about one venue — a compact "capability card"
 *  derived from the provider registry, plus the venue's authoritative API `brief`
 *  (connected venues only). One shape, shared by the client and the Nitro route,
 *  so every venue self-describes to the builder with no prompt edits. */
export interface GenProvider {
  id: string
  name: string
  connected: boolean
  description?: string
  /** Market data needs no key (public) when false. */
  requiresKey?: boolean
  /** What a connection can do, derived from which adapter methods exist. */
  capabilities?: { data?: boolean; account?: boolean; trading?: boolean }
  /** Demo/live environment values this venue supports, if any. */
  environments?: string[]
  multiAccount?: boolean
  spec?: ProviderSpec
  /** Authoritative API notes (docs[0]); attached for connected venues only. */
  brief?: string
}

/** One venue's capability card — the structured "knobs" the model targets. */
function formatProviderCard(p: GenProvider): string {
  const lines = [`### ${p.id} (${p.name}) — ${p.connected ? 'CONNECTED' : 'not connected'}`]
  if (p.description) lines.push(p.description)
  if (p.spec?.symbolExamples?.length) {
    const fmt = p.spec.symbolFormat ? ` (${p.spec.symbolFormat})` : ''
    lines.push(`symbols: ${p.spec.symbolExamples.join(', ')}${fmt}`)
  }
  if (p.spec?.intervals?.length) lines.push(`intervals: ${p.spec.intervals.join(', ')}`)
  const can = ['data']
  if (p.capabilities?.account) can.push('account')
  if (p.capabilities?.trading) can.push('trading')
  lines.push(`can: ${can.join(', ')}`)
  const meta: string[] = []
  if (p.requiresKey === false) meta.push('market data keyless')
  if (p.environments?.length) meta.push(`environments: ${p.environments.join('/')}`)
  if (p.multiAccount) meta.push('multi-account')
  if (meta.length) lines.push(meta.join(' · '))
  return lines.join('\n')
}

/**
 * Build the user message for a generation request. When iterating, the previous
 * code and prior prompts are included so the model refines rather than restarts.
 */
export function buildGenerationPrompt(opts: {
  prompt: string
  previousCode?: string
  history?: { prompt: string }[]
  providers?: GenProvider[]
  /** Deep reference doc paths per venue the model may pull via get_venue_doc. */
  docIndex?: { id: string; name: string; paths: string[] }[]
}): string {
  const parts: string[] = []
  if (opts.providers?.length) {
    parts.push(
      'Data providers available to this user. Target one via the `provider` field on every ctx.data ' +
        "call; write symbols in that venue's own format, use its interval strings, and only call " +
        'account/order/closePosition on a venue whose card lists that capability:\n\n' +
        opts.providers.map(formatProviderCard).join('\n\n')
    )
    // Authoritative per-venue API notes for connected venues, so generated code
    // targets the right endpoints/symbol formats. Kept short upstream (loadBrief).
    const briefs = opts.providers.filter((p) => p.brief)
    if (briefs.length) {
      parts.push(
        'Connected venue notes (authoritative — follow these for exact symbols, intervals and capabilities):\n\n' +
          briefs.map((p) => `## ${p.id} (${p.name})\n${p.brief}`).join('\n\n')
      )
    }
  }
  const docIndex = opts.docIndex?.filter((d) => d.paths.length)
  if (docIndex?.length) {
    parts.push(
      'Available reference docs. The brief notes above are summaries; when you need an exact ' +
        'endpoint path, parameter name, symbol format or response field, call the get_venue_doc ' +
        'tool with one of these EXACT paths to read the full reference before writing dependent ' +
        'code. Only these paths are valid:\n\n' +
        docIndex
          .map((d) => `## ${d.id} (${d.name})\n${d.paths.map((p) => `- ${p}`).join('\n')}`)
          .join('\n\n')
    )
  }
  if (opts.history?.length) {
    parts.push(
      'Earlier prompts for this widget (most recent last):\n' +
        opts.history.map((h, i) => `${i + 1}. ${h.prompt}`).join('\n')
    )
  }
  if (opts.previousCode) {
    parts.push(
      'Here is the current widget code. Modify it to satisfy the new request; keep what still works:\n\n' +
        opts.previousCode
    )
  }
  parts.push(`New request:\n${opts.prompt}`)
  return parts.join('\n\n---\n\n')
}

/**
 * Static safety check on generated widget code, for a verify-then-repair turn.
 * Flags `provider: '<id>'` references whose venue has NO adapter — hallucinated
 * ids, typos, or coming-soon venues the host cannot serve — which silently break
 * the widget. Returns human-readable issues (empty when clean, the common case,
 * so it usually costs nothing).
 *
 * A known but NOT-connected provider is deliberately NOT flagged: the contract
 * lets a widget reference one and show a "Connect <provider>" message, so that is
 * valid, not a bug. `providers` is the same capability-card list sent to the
 * model; with none supplied the lint is a no-op.
 */
/** True when `name` is exported in any module form (function/const/let/var or a
 *  named `export { … }` list). Used to verify the required entry-point export. */
export function hasNamedExport(code: string, name: string): boolean {
  const n = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  return (
    new RegExp(`export\\s+(?:async\\s+)?function\\s+${n}\\b`).test(code) ||
    new RegExp(`export\\s+(?:const|let|var)\\s+${n}\\b`).test(code) ||
    new RegExp(`export\\s*\\{[^}]*\\b${n}\\b[^}]*\\}`).test(code)
  )
}

export function lintWidgetCode(code: string, providers?: GenProvider[]): string[] {
  const issues: string[] = []
  // The most common hard-fail the provider-only lint missed: code with no render
  // entry point. The sandbox throws "no render() export" at runtime; catch it here
  // so the single repair turn can fix it before the widget ever mounts (#38).
  if (code.trim() && !hasNamedExport(code, 'render')) {
    issues.push(
      'The widget has no `render` export. It must `export async function render(ctx) { … }` (or `export const render = (ctx) => { … }`).'
    )
  }
  if (providers?.length) {
    const known = new Set(providers.map((p) => p.id.toLowerCase()))
    const referenced = new Set<string>()
    for (const m of code.matchAll(/provider\s*:\s*['"`]([\w-]+)['"`]/g)) {
      referenced.add(m[1]!.toLowerCase())
    }
    const unknown = [...referenced].filter((id) => !known.has(id))
    if (unknown.length) {
      const available = providers.map((p) => p.id).join(', ')
      for (const id of unknown) {
        issues.push(`Code targets provider '${id}', which has no adapter. Use only an available provider: ${available}.`)
      }
    }
  }
  return issues
}

/**
 * Compose the user prompt for a single repair turn: list the concrete problems
 * found in the generated code and restate the original request, so the model
 * fixes exactly those without restarting from scratch.
 */
export function buildRepairPrompt(originalPrompt: string, issues: string[]): string {
  return (
    'The widget you just produced has problems that must be fixed:\n' +
    issues.map((i) => `- ${i}`).join('\n') +
    '\n\nFix ONLY these problems; keep everything else that already works. ' +
    `Re-satisfy the original request: ${originalPrompt}`
  )
}

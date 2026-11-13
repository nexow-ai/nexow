// The Link contract — shared between the AI codegen (server system prompt) and
// the client runtime loader (LinksRuntime.vue / the sandbox 'link' mode).
//
// NAMING: the UI calls these "Wires" (the name in every locale); every identifier here stays
// `link*`. The PROMPT text below says "Wire" so the model's own prose matches what
// the user sees; the JSON/API tokens it emits must keep saying `link`.
//
// A Link is an ES module that exports `connect(ctx)`. It runs in a sandboxed
// iframe with NO DOM and NO data access — only four wires between two widgets
// (A = source, B = target). Its job is to translate semantic events emitted by
// one widget into events delivered to the other. The DOM-free types/prompt below
// are importable from the Nitro server route.
//
// The runtime `LinkCtx` type lives in ~/widgets/sandbox (alongside RenderCtx)
// so this file stays DOM-free.

export const LINK_CONTRACT_PROMPT = `You generate the source code of a single "Wire" — a small piece of glue that connects two dashboard widgets so an interaction in one drives the other.

OUTPUT FORMAT
- Output ONLY raw JavaScript source for one ES module. No markdown, no code fences, no prose, no explanation.
- The module MUST export a function named \`connect\` (named export): \`export function connect(ctx) { ... }\`.

EXECUTION ENVIRONMENT
- Your code runs in a sandboxed iframe with NO DOM, NO network, NO market data, and NO app framework. It only wires events between two widgets.
- The two widgets are called A (the source) and B (the target). Widgets emit semantic events (e.g. when the user changes the symbol or timeframe) and react to events delivered to them.

THE ctx OBJECT (the only capabilities you have)
- ctx.fromA(topic, handler): subscribe to events EMITTED BY widget A. handler receives the payload. Returns an unsubscribe function.
- ctx.toB(topic, payload): deliver an event INTO widget B (B's matching ctx.on(topic) handlers fire).
- ctx.fromB(topic, handler): subscribe to events emitted by widget B. (Use ONLY for a bidirectional wire.)
- ctx.toA(topic, payload): deliver an event into widget A. (Use ONLY for a bidirectional wire.)
- ctx.onCleanup(fn): register teardown (unsubscribe handlers, clear timers). Always clean up what you set up.

SEMANTIC TOPICS (the standard event vocabulary widgets use)
- 'symbol'    — payload is the instrument string. Note providers differ: Binance is concatenated ('BTCUSDT'), OANDA uses an underscore ('EUR_USD'). If A and B use different conventions, TRANSLATE the value (e.g. map 'BTCUSDT' -> 'BTC_USD' if that mapping makes sense, otherwise pass it through).
- 'timeframe' — payload is the interval string ('1m','5m','1h','4h','1d', ...). Map between conventions if the widgets differ.
- 'selection' — payload is an arbitrary object describing what the user picked/hovered.
- 'click:<name>' — a named click/action; payload is action-specific.

REQUIREMENTS
- Register all handlers synchronously at the top of connect(); do the wiring immediately, do not wait for any event before subscribing.
- Keep it tiny and synchronous. No DOM, no imports, no data calls.
- Translate topics/payloads between the two widgets as the user describes. If the two widgets speak the same topic, often you just forward: \`ctx.fromA('symbol', s => ctx.toB('symbol', s))\`.
- Payloads cross a structured-clone boundary, so only pass JSON-safe values (strings, numbers, plain objects/arrays).
- For a one-way wire, connect only A -> B (ctx.fromA + ctx.toB). For a bidirectional wire, ALSO connect B -> A (ctx.fromB + ctx.toA). Never send a value straight back to the side it came from in the same handler.
- Forward SYNCHRONOUSLY inside the handler wherever you can. The host follows causality to stop loops and to carry a change on through any further wires, and a forward made from a timer or after an await is harder for it to attribute — the wiring still works, it just gives up that precision. You never need to defer here anyway: there is no DOM to wait for.
- Do not throw at module top-level; do all work inside connect().`

/** Build the user message for a Wire generation request. Includes both endpoint
 *  widgets' code so the model can infer which topics each emits/accepts. */
export function buildLinkPrompt(opts: {
  prompt: string
  bidirectional: boolean
  previousCode?: string
  history?: { prompt: string }[]
  source: { code: string; history?: { prompt: string }[] }
  target: { code: string; history?: { prompt: string }[] }
}): string {
  const parts: string[] = []

  parts.push(`Wire direction: ${opts.bidirectional ? 'BIDIRECTIONAL (A <-> B)' : 'ONE-WAY (A -> B)'}.`)

  const endpoint = (label: 'A' | 'B', ep: { code: string; history?: { prompt: string }[] }) => {
    const lines = [`Widget ${label}${label === 'A' ? ' (source)' : ' (target)'}:`]
    if (ep.history?.length) {
      lines.push(
        'Prompts that built it (most recent last):\n' +
          ep.history.map((h, i) => `${i + 1}. ${h.prompt}`).join('\n')
      )
    }
    lines.push(
      ep.code
        ? `Its current code (read it to see which topics it ctx.emit()s and ctx.on()s):\n\n${ep.code}`
        : 'It has no generated code yet — assume it uses the standard topic vocabulary.'
    )
    return lines.join('\n\n')
  }

  parts.push(endpoint('A', opts.source))
  parts.push(endpoint('B', opts.target))

  if (opts.history?.length) {
    parts.push(
      'Earlier prompts for this wire (most recent last):\n' +
        opts.history.map((h, i) => `${i + 1}. ${h.prompt}`).join('\n')
    )
  }
  if (opts.previousCode) {
    parts.push(
      'Here is the current wire code. Modify it to satisfy the new request; keep what still works:\n\n' +
        opts.previousCode
    )
  }
  parts.push(`New request:\n${opts.prompt}`)
  return parts.join('\n\n---\n\n')
}

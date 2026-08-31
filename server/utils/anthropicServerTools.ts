// Server-side normalization of Anthropic SERVER tools relayed from the browser.
//
// From the `_20260209` generation, web_search / web_fetch default to
// `allowed_callers: ['code_execution_20260120']` — the tool runs inside Anthropic's
// code-execution container (dynamic filtering). Models without programmatic tool
// calling (Haiku 4.5, every pre-adaptive id) reject that with a hard 400 for the
// WHOLE request:
//
//   "'claude-haiku-4-5-20251001' does not support programmatic tool calling. The
//    following tools have `allowed_callers` that require it: web_search. Explicitly
//    set `allowed_callers=["direct"]` on these tools ..."
//
// The client specs (COPILOT_SERVER_TOOLS, WEB_SEARCH_TOOL) carry `['direct']`, but the
// platform relays forward whatever bundle the browser is running — a tab opened before
// a deploy, or a deploy that lags the client fix, still sends the bare spec. The relay
// fills the field in so a stale client bundle gets a working turn, not a failed one
// (the same stance the routes take on `thinking` / `output_config` / `temperature`).

/** Server-tool generations whose default caller is the code-execution container. */
const CODE_EXEC_DEFAULT = /^web_(?:search|fetch)_(\d{8})$/
const FIRST_CODE_EXEC_GENERATION = '20260209'

/** Return `tools` with `allowed_callers: ['direct']` filled in on every web_search /
 *  web_fetch spec of a code-execution-default generation that doesn't already set the
 *  field. Everything else (client tool defs, older server-tool versions, specs with an
 *  explicit caller list) is returned by reference, untouched. */
export function requireDirectCallers(tools: unknown[]): unknown[] {
  return tools.map((t) => {
    if (!t || typeof t !== 'object') return t
    const spec = t as { type?: unknown, allowed_callers?: unknown }
    if (typeof spec.type !== 'string') return t
    const version = CODE_EXEC_DEFAULT.exec(spec.type)?.[1]
    if (!version || version < FIRST_CODE_EXEC_GENERATION) return t
    if (Array.isArray(spec.allowed_callers) && spec.allowed_callers.length) return t
    return { ...spec, allowed_callers: ['direct'] }
  })
}

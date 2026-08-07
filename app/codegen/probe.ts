// The probe_url tool's shared result formatting — what the widget-building model
// sees after probing a public endpoint mid-generation. Pure and Nuxt-free so all
// three executors (the Nitro generate route, the widgets:build sweep, and the BYOK
// in-browser loop) produce byte-identical tool results and can never drift.
//
// WHY THIS EXISTS. The single biggest source of dead widgets was code written
// against an imagined API: the model reached for an endpoint from memory (or from
// a Public APIs directory row, whose link is a documentation PAGE, not an
// endpoint), guessed the response shape, and the widget rendered an eternal
// spinner or an empty chart. probe_url closes that loop: the model fetches the
// endpoint WHILE BUILDING — through the exact same server proxy ctx.data.http()
// uses at runtime, so a probe that succeeds is a runtime call that succeeds — and
// writes the parsing code against the response it actually saw.

/** Cap on the body handed back to the model. Enough to read any sane API's shape
 *  (a few full records of a list response) without letting one probe of a huge
 *  payload eat the context the code still has to fit in. */
export const PROBE_RESULT_MAX_CHARS = 6000

/** Structural mirror of openHttp's OpenHttpResponse / the /api/connections/http
 *  body, declared locally so this module imports nothing server-side. */
export interface ProbeHttpResponse {
  status: number
  data: unknown
  text: string
  cached?: boolean
}

/** Render a completed probe (any HTTP status — a 404 is an answer, not an error)
 *  into the tool-result string fed back to the model. */
export function formatProbeResult(res: ProbeHttpResponse): string {
  const isJson = res.data !== null && res.data !== undefined
  const body = isJson ? JSON.stringify(res.data, null, 1) : (res.text ?? '')
  if (!body.trim()) {
    return `HTTP ${res.status} — empty body. If you expected data, the URL or its parameters are wrong; fix them or choose another source.`
  }
  const truncated = body.length > PROBE_RESULT_MAX_CHARS
  const shown = truncated ? body.slice(0, PROBE_RESULT_MAX_CHARS) : body
  return (
    `HTTP ${res.status} (${isJson ? 'JSON' : 'non-JSON'}${truncated ? ', truncated' : ''})\n` +
    shown +
    (truncated ? '\n…(truncated — the full body continues; treat the shape above as representative)' : '')
  )
}

/** Render a probe that never reached the upstream (blocked host, bad URL, timeout,
 *  oversized body — our own proxy refusals). Worded so the model treats it as a
 *  verdict on the URL, not a transient hiccup to ship anyway. */
export function formatProbeFailure(err: unknown): string {
  const raw = err as { data?: { statusMessage?: unknown }; statusMessage?: unknown } | null
  const message =
    (typeof raw?.data?.statusMessage === 'string' && raw.data.statusMessage) ||
    (typeof raw?.statusMessage === 'string' && raw.statusMessage) ||
    (err instanceof Error ? err.message : String(err))
  return (
    `Probe failed before reaching the API: ${message}. ` +
    "A widget's ctx.data.http() call to this URL would fail the same way — fix the URL or pick a different source; do not ship it unprobed."
  )
}

/** Short display label for a probed URL (the host), for activity chips and the
 *  persisted action transcript. Falls back to a prefix of the raw string. */
export function probeHostLabel(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, '')
  } catch {
    return url.slice(0, 40)
  }
}

// ---------------------------------------------------------------------------
// The write_widget probe check — the enforcement half of "VERIFY BEFORE YOU
// SHIP". The prompt asks the model to probe every ctx.data.http() endpoint it is
// not certain of; this is the part that NOTICES when it didn't. The write_widget
// executor knows both sides deterministically — the module source it was just
// handed and which URLs probe_url fetched this turn — so it can hand back a
// one-time "these are unverified, probe them now and rewrite" result while the
// tool loop still has rounds to act on it. Chat/sweep only: one-shot generation
// has no write_widget (code arrives as the text turn).
// ---------------------------------------------------------------------------

/** Comparable identity of an endpoint: origin + pathname, query dropped (params
 *  vary per call without changing the shape), template literals cut at their
 *  first interpolation so a static prefix still compares. Null if unparseable. */
function urlKeyPrefix(url: string): string | null {
  const literal = url.split('${')[0]!
  try {
    const u = new URL(literal)
    return u.origin + u.pathname
  } catch {
    return null
  }
}

/** The https URL literals the code passes to ctx.data.http(). Deliberately scoped
 *  to http() call sites — CDN imports, ctx.image()/ctx.video() args and doc links
 *  are URLs too, but none of them is a data endpoint worth probing. */
export function extractHttpCallUrls(code: string): string[] {
  const out = new Set<string>()
  const call = /ctx\s*\.\s*data\s*\.\s*http\s*\(/g
  for (let m = call.exec(code); m; m = call.exec(code)) {
    // The url literal sits inside the call's argument object, within a short
    // window of the opening paren (a widget assembling the URL earlier in a
    // variable is out of reach — this check is best-effort, not a gate).
    const window = code.slice(m.index, m.index + 400)
    const url = window.match(/https:\/\/[^'"`\s\\]+/)
    if (url) out.add(url[0])
  }
  return [...out]
}

/** Which of the code's ctx.data.http() endpoints were never probed this turn.
 *  Prefix-matched both ways on origin+path so a probe of the concrete URL covers
 *  a templated call to the same endpoint (and vice versa). */
export function unprobedHttpUrls(code: string, probedUrls: Iterable<string>): string[] {
  const probed = [...probedUrls].map(urlKeyPrefix).filter((k): k is string => !!k)
  return extractHttpCallUrls(code).filter((url) => {
    const key = urlKeyPrefix(url)
    if (!key) return false
    return !probed.some((p) => p.startsWith(key) || key.startsWith(p))
  })
}

/** The write_widget tool result. Clean case: the exact acknowledgement the three
 *  executors have always returned. Unprobed case (sent at most once per turn —
 *  pass `alreadyWarned`): the same acknowledgement plus a directive to verify the
 *  named endpoints and rewrite while the loop still has rounds. */
export function writeWidgetToolResult(unprobed: string[], alreadyWarned: boolean): string {
  const saved = 'Widget saved. It is now rendering in the panel.'
  if (!unprobed.length || alreadyWarned) {
    return `${saved} Now tell the user briefly what you built or changed.`
  }
  const list = unprobed.slice(0, 3).join(' , ')
  return (
    `${saved} WARNING: the code calls ${unprobed.length} endpoint(s) you never probed this turn: ${list}. ` +
    'Unverified endpoints are the most common way a widget ships broken. Unless you are already CERTAIN ' +
    'each one works and returns exactly the shape your code parses (you probed it in an earlier turn, or a ' +
    'reference doc pins it down), call probe_url on them NOW and then write_widget again with any fixes. ' +
    'If they check out, just tell the user briefly what you built or changed.'
  )
}

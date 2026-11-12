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

/**
 * A probe request, normalized from the model's tool input into the shape every
 * executor sends to the open-HTTP proxy.
 *
 * POST is here because ctx.data.http() has it, and the gap between the two was a real
 * hole: a SPARQL, Overpass QL or GraphQL query does not fit in a URL, so the endpoints
 * MOST likely to be written wrong were exactly the ones the model could not verify. A
 * GET probe of them proves nothing either — Overpass answers 400 without a query and
 * WDQS just holds the connection open — so a wrong query looked identical to a right
 * one until someone ran the widget. (A Wikidata example shipped twice filtering on a
 * property that matches zero items, which one POST probe would have caught.)
 *
 * Kept in this shared module for the same reason the formatters are: four executors
 * (the Nitro generate route, the widgets:build sweep, the BYOK in-browser loop and the
 * starter-pack build script) must send byte-identical requests.
 */
export interface ProbeRequest {
  url: string
  as: 'json' | 'text'
  /** Only POST is ever sent; anything else normalizes to a plain GET. */
  method?: 'POST'
  /** Verbatim request body — the query itself, never JSON-re-encoded. */
  body?: string
  /** The model's own `headers` plus a POST's `content-type`; the proxy keeps only its
   *  safe subset (accept, accept-language, x-tenant…) and drops everything else. */
  headers?: Record<string, string>
}

/** The string-valued entries of the tool's `headers` input; anything else is ignored. */
function probeHeaders(raw: unknown): Record<string, string> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {}
  const out: Record<string, string> = {}
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (typeof v === 'string') out[k] = v
  }
  return out
}

/** Normalize `probe_url` tool input into a ProbeRequest. */
export function probeRequestFrom(input: Record<string, unknown>): ProbeRequest {
  const req: ProbeRequest = {
    url: String(input?.url ?? ''),
    as: input?.as === 'text' ? 'text' : 'json'
  }
  const headers = probeHeaders(input?.headers)
  if (Object.keys(headers).length) req.headers = headers
  if (String(input?.method ?? '').toUpperCase() !== 'POST') return req
  req.method = 'POST'
  req.body = typeof input?.body === 'string' ? input.body : JSON.stringify(input?.body ?? {})
  const contentType = typeof input?.contentType === 'string' && input.contentType.trim()
    ? input.contentType.trim()
    // A body with no stated type is JSON far more often than not, and the proxy needs
    // one: a SPARQL endpoint handed `application/json` rejects the query outright.
    : 'application/json'
  req.headers = { ...headers, 'content-type': contentType }
  return req
}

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
  // A BINARY file (a .glb model, an HDR, a font, an image) probed as text. Its bytes
  // decode into NUL characters and replacement marks — useless to the model, and poison
  // downstream: Postgres jsonb refuses a NUL, so one such result made every checkpoint and
  // progress write of the build fail, and each slice silently restarted from the last
  // checkpoint that did land, redoing (and re-billing) the same work again and again.
  if (!isJson && looksBinary(body)) {
    return (
      `HTTP ${res.status} (binary body, ${body.length} bytes as text — not text or JSON). ` +
      'The URL answers with a binary file (a 3D model, image, texture, font or archive). ' +
      'Load it in the widget with `await ctx.data.asset(url)` (a blob: URL for the loader); never parse it as text.'
    )
  }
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

/** Does this decoded body look like bytes rather than text? A NUL never appears in real text;
 *  failing that, many U+FFFD replacement marks or control characters in the head of the body
 *  is what a UTF-8 decode of a binary file looks like. */
export function looksBinary(text: string): boolean {
  if (!text) return false
  if (text.includes('\u0000')) return true
  const head = text.slice(0, 4096)
  let odd = 0
  for (let i = 0; i < head.length; i++) {
    const c = head.charCodeAt(i)
    if (c === 0xfffd || (c < 0x20 && c !== 0x09 && c !== 0x0a && c !== 0x0d)) odd++
  }
  return odd > 8 && odd / head.length > 0.1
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

// ---------------------------------------------------------------------------
// The verifier agent — the DETERMINISTIC half of "VERIFY BEFORE YOU SHIP".
// writeWidgetToolResult (below) only WARNS the model about unprobed endpoints;
// whether it acts is up to the model. The tool loop's verifier closes the gap:
// as soon as write_widget lands it probes those same endpoints itself (and lints
// the module), concurrently with the model writing its prose summary, and a
// failure buys one automatic in-turn repair round with the probe output as
// evidence. These helpers are the verifier's pure, testable pieces.
// ---------------------------------------------------------------------------

/** Cap on verifier-initiated probes per written module — enough for any sane
 *  widget (most call 1-2 endpoints), a guard against a pathological one. */
export const MAX_VERIFY_PROBES = 5

/** Read a formatted probe result (formatProbeResult / formatProbeFailure output)
 *  back into a verdict: an issue line when the endpoint is unusable, else null.
 *  String-level on purpose — the verifier sees exactly what the model sees. */
export function probeIssue(url: string, result: string): string | null {
  const text = (result ?? '').trim()
  if (text.startsWith('Probe failed')) {
    const reason = text.split('\n')[0]!.slice(0, 260)
    return `The ctx.data.http() endpoint ${url} is unreachable — ${reason}`
  }
  const status = text.match(/^HTTP (\d{3})/)
  if (status && Number(status[1]) >= 400) {
    return `The ctx.data.http() endpoint ${url} answered HTTP ${status[1]} — the URL or its parameters are wrong. Probe output:\n${text.slice(0, 400)}`
  }
  return null
}

/** The user-turn message for the verifier's automatic in-turn repair round. */
export function buildVerifierRepairPrompt(issues: string[]): string {
  return (
    'Automatic verification of the widget you just wrote found problems that WILL break it at runtime:\n' +
    issues.map((i) => `- ${i}`).join('\n') +
    '\n\nFix ONLY these problems — edit_file for a targeted change, write_file to replace a whole module — and keep ' +
    'everything else exactly as it is. If an endpoint is dead, work down the data-source ladder (another venue, a corrected ' +
    'URL you can probe successfully, or clearly-labelled sample data) instead of shipping the broken URL. ' +
    'Your reply to the user is already on screen and stays there. At most one short sentence about the fix, for the build log.'
  )
}

/**
 * The unprobed-endpoint nudge appended to a FILE-TOOL result that changed the tree.
 *
 * Distinct from writeWidgetToolResult on purpose: that one opens with "Widget saved. It
 * is now rendering" and closes with "write_widget again", which is exactly wrong after
 * an edit_file — nothing was saved yet, and re-emitting the whole module through the
 * deprecated alias is the costliest possible fix. Returns '' when there is nothing to
 * say, so a caller can append it unconditionally.
 */
export function unprobedTreeWarning(unprobed: string[], alreadyWarned: boolean): string {
  if (!unprobed.length || alreadyWarned) return ''
  const list = unprobed.slice(0, 3).join(' , ')
  return (
    `WARNING: the widget now calls ${unprobed.length} endpoint(s) you never probed this turn: ${list}. ` +
    'Unverified endpoints are the most common way a widget ships broken. Unless you are already CERTAIN ' +
    'each one works and returns exactly the shape the code parses (you probed it in an earlier turn, or a ' +
    'reference doc pins it down), call probe_url on them NOW and fix the call with edit_file if it is wrong.'
  )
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
    'reference doc pins it down), call probe_url on them NOW and fix the code (edit_file, or write_widget again) with what you learn. ' +
    'If they check out, just tell the user briefly what you built or changed.'
  )
}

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

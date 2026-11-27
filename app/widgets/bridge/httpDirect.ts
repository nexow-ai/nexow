// Browser-direct fallback for ctx.data.http().
//
// Every widget HTTP read goes through /api/connections/http, and that is right: the
// sandbox has no network, and the proxy owns the safety rules. But the proxy egresses from
// Cloudflare's shared IP ranges, and a growing list of public APIs refuse those ranges
// outright or rate-limit them as one noisy client: Binance (403, region block), ESPN and
// the Art Institute of Chicago (403), CoinGecko, Jolpica F1, The Space Devs and
// iNaturalist (429). Measured 2026-11-25 against production: ten starter widgets showed
// "no data" for that reason alone, while the same URLs answered the user's own browser.
//
// So when the proxy comes back with one of those refusals, the HOST page (not the
// sandbox, which stays locked) retries the same read straight from the browser — the
// user's IP, the user's rate-limit bucket. Only where that is as safe as the proxied read:
//   - GET only, text/JSON only (no binary), never a POST body;
//   - https, to a public host name (no IP literals, localhost or internal suffixes);
//   - no credentials, no referrer, and no request headers beyond the CORS-safelisted
//     Accept / Accept-Language — so the browser sends no preflight and nothing the widget
//     could use to carry the user's identity;
//   - the upstream must itself allow cross-origin reads (CORS). If it does not, the fetch
//     fails and the widget gets the proxy's original answer, unchanged.

import type { HttpParams, HttpResult } from '~/connections/contract'

/** Upstream statuses that mean "not from that IP", worth one direct try. */
const REFUSED_FROM_PROXY = new Set([403, 429, 451])
/** Same cap the proxy applies to the text it hands back. */
const TEXT_CAP = 2_000_000
const DIRECT_TIMEOUT_MS = 15_000

const PRIVATE_SUFFIXES = ['.local', '.localhost', '.internal', '.lan', '.home', '.arpa']

/** A public DNS name: not an IP literal, not localhost, not an internal suffix. */
export function isPublicHostname(hostname: string): boolean {
  const h = hostname.toLowerCase().replace(/\.$/, '')
  if (!h || !h.includes('.')) return false
  if (h === 'localhost' || PRIVATE_SUFFIXES.some((s) => h.endsWith(s))) return false
  // IPv4 literal, or an IPv6 literal (URL.hostname keeps the brackets).
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(h) || h.startsWith('[')) return false
  return true
}

/** Whether a proxied answer should be retried from the browser. */
export function shouldTryDirect(params: HttpParams, proxied: unknown): boolean {
  const status = Number((proxied as { status?: unknown } | null)?.status)
  if (!REFUSED_FROM_PROXY.has(status)) return false
  if ((params.method ?? 'GET') !== 'GET' || params.as === 'binary' || params.body !== undefined) return false
  let url: URL
  try {
    url = new URL(String(params.url))
  } catch {
    return false
  }
  return url.protocol === 'https:' && !url.username && !url.password && isPublicHostname(url.hostname)
}

/** Only the CORS-safelisted read headers, so the request stays "simple" (no preflight). */
function safelistedHeaders(headers: HttpParams['headers']): Record<string, string> {
  const out: Record<string, string> = {}
  for (const [key, value] of Object.entries(headers ?? {})) {
    const k = key.toLowerCase()
    if ((k === 'accept' || k === 'accept-language') && typeof value === 'string' && /^[\w\s.,;=*/+-]*$/.test(value)) {
      out[k] = value
    }
  }
  return out
}

/**
 * The same read, from the browser. Resolves to a proxy-shaped result on a 2xx, or null
 * when it cannot help (CORS refusal, network error, non-2xx) — the caller then keeps the
 * proxy's answer.
 */
export async function fetchHttpDirect(
  params: HttpParams,
  fetchImpl: typeof fetch = fetch
): Promise<HttpResult | null> {
  try {
    const res = await fetchImpl(String(params.url), {
      method: 'GET',
      mode: 'cors',
      credentials: 'omit',
      referrerPolicy: 'no-referrer',
      cache: 'no-store',
      headers: safelistedHeaders(params.headers),
      signal: AbortSignal.timeout(DIRECT_TIMEOUT_MS)
    })
    if (!res.ok) return null
    const text = (await res.text()).slice(0, TEXT_CAP)
    let data: unknown = null
    if (params.as !== 'text') {
      try {
        data = JSON.parse(text)
      } catch {
        // Not JSON: like the proxy, data stays null and the text carries the body.
      }
    }
    return { status: res.status, data, text }
  } catch {
    return null
  }
}

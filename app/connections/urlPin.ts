// Pinning a bare URL to a widget — the "add an endpoint the catalog has never heard
// of" half of the connections picker.
//
// WHY THIS EXISTS. A widget reaches an arbitrary endpoint through `ctx.data.http({ url })`
// and always could; what it could not do was TELL anyone. The picker offered venues
// (161 of them) and the keyless Public APIs directory (~700), and if the endpoint you
// wanted was in neither there was nowhere to put it: you named it in the message, the
// model may or may not have kept it across turns, and the widget's connections popover
// reported it as nothing at all. Worse, a model that could not place the URL routinely
// reached for a plain `fetch()`, which the sandbox CSP blocks — the "Blocked network
// call" row users kept hitting right after creating a widget.
//
// So a URL becomes a PIN, in the same flat `venueIds` list the composer already
// persists and syncs (useWidgetChatPrefs). It is namespaced exactly like a directory
// entry (`public_apis:<slug>@<host>`), for the same reason: everything that only knows
// venues can keep ignoring it — `getVenue('url:https://…')` is simply undefined — while
// the two consumers that care (the prompt's pinned-source list and the connections
// popover) resolve it.
//
// NOT A SECURITY BOUNDARY. `parseWidgetUrl` refuses anything that is not a parseable
// https URL, which is a typo check, not a guard: the real SSRF boundary is
// `parseOpenHttpUrl` in server/utils/openHttp.ts (no loopback, no private ranges, no
// metadata hosts, revalidated on every redirect), and it runs on every call whatever
// the client pinned. Duplicating those rules here would be a second copy to drift.

/** Prefix marking a pinned URL inside the composer's venue list. */
export const URL_PIN_PREFIX = 'url:'

/** Longest URL a pin may carry — the same ceiling /api/connections/http enforces on
 *  the url it is handed, so a pin can never be one the proxy would refuse to read. */
export const MAX_PIN_URL = 2000

/**
 * The canonical URL for a pin, or null when the input is not one we can call.
 *
 * Accepts a bare host ("api.frankfurter.app/latest") by assuming https, because that
 * is how people paste an endpoint, and refuses every other scheme outright: `http:`
 * would be blocked downstream anyway, and `javascript:`/`data:` are not endpoints.
 */
export function parseWidgetUrl(input: string): string | null {
  const raw = (input || '').trim()
  if (!raw || raw.length > MAX_PIN_URL) return null
  // A scheme-less paste is the common case; anything with a scheme must be https.
  const candidate = /^[a-z][a-z0-9+.-]*:/i.test(raw) ? raw : `https://${raw}`
  let url: URL
  try {
    url = new URL(candidate)
  } catch {
    return null
  }
  if (url.protocol !== 'https:') return null
  // A host with no dot is a typo, not a domain ("localhost" included — the proxy
  // refuses it, and saying so here costs one round trip less).
  if (!url.hostname.includes('.')) return null
  return url.toString().length > MAX_PIN_URL ? null : url.toString()
}

/** Pin id for a URL. The URL is carried verbatim so nothing has to be looked up to
 *  resolve it — unlike a directory entry, a pinned URL IS its own record. */
export function urlPinId(url: string): string {
  return `${URL_PIN_PREFIX}${url}`
}

/** Is this pinned id a bare URL rather than a venue or a directory entry? */
export function isUrlPin(id: string): boolean {
  return id.startsWith(URL_PIN_PREFIX)
}

/** The URL inside a pin id (empty string for anything that is not one). */
export function urlPinUrl(id: string): string {
  return isUrlPin(id) ? id.slice(URL_PIN_PREFIX.length) : ''
}

/** Hostname of a pinned URL, `www.` kept as written — what a row shows as its title.
 *  Falls back to the raw URL so a malformed stored pin still renders as something. */
export function urlPinHost(id: string): string {
  const url = urlPinUrl(id)
  try {
    return new URL(url).hostname
  } catch {
    return url || id
  }
}

/** How a pinned URL is described to the model. It names the ONE call that works —
 *  a plain fetch inside the sandbox is blocked by connect-src, and a model that
 *  reaches for one burns a build turn producing a widget that cannot load. */
export function urlPinNote(url: string): string {
  return `${url} — an endpoint the user added for this widget. Read it with ctx.data.http({ url: '${url}' }) (keyless, proxied, CORS-free); never with fetch().`
}

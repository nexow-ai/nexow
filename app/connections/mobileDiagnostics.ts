// What the mobile widget frame tells the app about its connectors.
//
// The phone runs a widget in a WebView on /embed/w/<id>; everything that decides
// whether a venue answers — the Bearer listing, the account resolution, the venue
// call through its proxy — happens in this page, out of the app's sight. When a
// connector "does not work" on the phone, the app had nothing to show but a widget
// saying so. These events are the page's half of the app's connector journal: named
// steps with a status, an HTTP code, a venue id — never a credential.
//
// Delivered through flutter_inappwebview's JavaScript handler, which exists only
// inside the app's WebView; in a browser `window.flutter_inappwebview` is absent and
// this is a no-op. Everything is sanitised here, on the way out, because the
// receiving journal is shown on screen and kept in memory: an upstream error message
// is the one field whose content this page does not choose, and a venue that echoed
// a key back would otherwise carry it into the app.

/** The handler name the app registers on its WebView (widget_frame.dart). */
export const MOBILE_DIAG_HANDLER = 'nexowConnectorDiag'

export type MobileDiagStep = 'listing' | 'accounts' | 'call' | 'stream'

export interface MobileDiagEvent {
  step: MobileDiagStep
  ok: boolean
  venue?: string
  method?: string
  status?: number
  count?: number
  venues?: string[]
  latMs?: number
  detail?: string
}

const MAX_DETAIL = 160
/** Long opaque runs — tokens, keys, signatures, JWTs — are never a sentence. */
const OPAQUE = /[A-Za-z0-9_\-+/=.]{24,}/g
const BEARER = /bearer\s+\S+/gi
const IDENT = /^[a-z0-9_:-]{1,48}$/i

/** [text] with anything that could be a secret masked, and bounded. */
export function redactDetail(text: string): string {
  const masked = text.replace(BEARER, 'Bearer …').replace(OPAQUE, '…')
  return masked.length > MAX_DETAIL ? `${masked.slice(0, MAX_DETAIL - 1)}…` : masked
}

function ident(value: unknown): string | undefined {
  return typeof value === 'string' && IDENT.test(value) ? value : undefined
}

function finite(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? Math.round(value) : undefined
}

/** Only the fields above, each checked for shape. */
export function sanitizeDiagEvent(event: MobileDiagEvent): MobileDiagEvent {
  const out: MobileDiagEvent = { step: event.step, ok: event.ok === true }
  const venue = ident(event.venue)
  if (venue) out.venue = venue
  const method = ident(event.method)
  if (method) out.method = method
  const status = finite(event.status)
  if (status !== undefined) out.status = status
  const count = finite(event.count)
  if (count !== undefined) out.count = count
  const latMs = finite(event.latMs)
  if (latMs !== undefined) out.latMs = latMs
  if (Array.isArray(event.venues)) {
    const venues = event.venues.map(ident).filter((v): v is string => !!v).slice(0, 24)
    if (venues.length) out.venues = venues
  }
  if (typeof event.detail === 'string' && event.detail.trim()) out.detail = redactDetail(event.detail.trim())
  return out
}

interface InAppWebViewBridge {
  callHandler?: (name: string, ...args: unknown[]) => unknown
}

/** Send [event] to the app, when this page runs inside it. Never throws. */
export function mobileDiag(event: MobileDiagEvent): void {
  if (!import.meta.client) return
  try {
    const bridge = (window as unknown as { flutter_inappwebview?: InAppWebViewBridge }).flutter_inappwebview
    if (typeof bridge?.callHandler !== 'function') return
    void Promise.resolve(bridge.callHandler(MOBILE_DIAG_HANDLER, sanitizeDiagEvent(event))).catch(() => {})
  } catch {
    // Diagnostics must never be the reason a widget fails.
  }
}

/** The HTTP status an ofetch / h3 error carries, when it carries one. */
export function errorStatus(error: unknown): number | undefined {
  const e = error as { statusCode?: unknown; status?: unknown; response?: { status?: unknown } } | null
  const status = e?.statusCode ?? e?.status ?? e?.response?.status
  return typeof status === 'number' ? status : undefined
}

/** A short, redacted sentence for [error]. */
export function errorDetail(error: unknown): string {
  const message = (error as { message?: unknown } | null)?.message
  return redactDetail(typeof message === 'string' ? message : String(error))
}

export type WebEmbedBlockReason = 'frame-ancestors' | 'x-frame-options' | 'fetch-error'

export interface WebEmbedBlock {
  reason: WebEmbedBlockReason
  message: string
  header?: string
  headerValue?: string
}

export interface WebEmbedCheckResult {
  url: string
  finalUrl: string
  embeddable: boolean
  block?: WebEmbedBlock
}

export interface WebEmbedServerResult {
  url: string
  finalUrl: string
  html: string
  truncated: boolean
}

export interface WebEmbedRemoteBrowserResult {
  url: string
  viewerUrl: string
  provider?: string
  expiresAt?: string
  /**
   * The provider's session id, when the provider is one we can hang up on.
   *
   * A remote browser is billed by the hour and the plan caps how many can run at
   * once, so the client is expected to hand it back (see releaseRemoteBrowser)
   * the moment the widget closes or points somewhere else — rather than leaving
   * a real Chrome idling until `timeout` expires. Absent for the generic
   * browser-agent provider, which owns its own lifecycle.
   */
  sessionId?: string
  /**
   * True when the site turned the plain cloud browser away and the session that
   * opened went out through Browserbase's residential proxy. Browserbase sessions
   * only; the route uses it to remember the site needs the proxy from the start.
   */
  proxied?: boolean
  /**
   * The tab this viewer shows (Browserbase's page id). A session can hold several —
   * a link that opens a new tab becomes a widget of its own on the same browser —
   * and each has its own live view.
   */
  pageId?: string
}

/** One tab of a live Browserbase session, as the client may see it. */
export interface RemoteBrowserPageInfo {
  id: string
  /** Null until the tab is on a page the URL gate accepts (about:blank, a private host…). */
  url: string | null
  title: string | null
  viewerUrl: string
}

export interface RemoteBrowserViewport {
  width: number
  height: number
}

export interface RemoteBrowserConfig {
  endpoint?: string
  apiKey?: string
  provider?: string
  browserbaseApiKey?: string
  browserbaseProjectId?: string
  viewport?: Partial<RemoteBrowserViewport>
  /**
   * The Browserbase context to run in: a persistent user-data directory (cookies,
   * logins, storage) that belongs to one widget. Saved back when the session ends.
   * Browserbase only, and set by the server from its own records, never the body.
   */
  contextId?: string
  /** Start on the residential proxy: this site is known to turn plain cloud
   *  browsers away, so trying without it first would only burn a session. */
  preferProxy?: boolean
  /** Open here instead of the requested URL: the page the widget was last on. The
   *  result still names the requested URL. Ignored unless it passes the URL guard. */
  resumeUrl?: string
  /** Session lifetime in seconds, clamped to what Browserbase accepts. */
  sessionTimeout?: number
  /** The account the session is opened for. Stamped on the Browserbase session
   *  (userMetadata) so the drive route can refuse a session that is not the caller's.
   *  Set by the server from the signed-in user, never from the body. */
  owner?: string
}

const CHECK_TIMEOUT_MS = 8000
const SERVER_FETCH_TIMEOUT_MS = 10000
const REMOTE_BROWSER_TIMEOUT_MS = 15000
const BROWSERBASE_TIMEOUT_MS = 30000
const BROWSERBASE_API_BASE = 'https://api.browserbase.com/v1'
/** The userMetadata key that names the account a session was opened for. */
export const BROWSERBASE_OWNER_KEY = 'nexowOwner'
/** An hour: long enough that a widget left open is not cut off mid-read, and the
 *  client renews a visible one before it lapses (see useCloudBrowser). */
const DEFAULT_BROWSERBASE_SESSION_TIMEOUT_S = 3600
const MIN_BROWSERBASE_SESSION_TIMEOUT_S = 60
const MAX_BROWSERBASE_SESSION_TIMEOUT_S = 21600
/** A context is synced when its `persist: true` session closes, and Browserbase
 *  refuses to hand it to a new session until that finishes. Two waits cover a
 *  reload or a proxy retry that follows a release straight away. */
const CONTEXT_BUSY_BACKOFF_MS = [2000, 4000] as const
/** A 429 is every concurrent browser taken — often by a session this user just
 *  released (a reload, another widget) that is still winding down. Wait it out. */
const CAPACITY_BACKOFF_MS = [1500, 3000, 5000] as const
/** Shorter lifetimes to fall back to when a Browserbase plan refuses the one asked
 *  for (the free plan caps sessions well under an hour), so no deployment has to know
 *  its plan's cap to get a browser at all. The client renews before expiresAt either way. */
const SESSION_TIMEOUT_FALLBACKS_S = [900, 300] as const
/** How long a bot-check interstitial ("Just a moment…") is given to clear itself —
 *  Browserbase solves captchas on its own, and many challenges pass on a wait. */
const CHALLENGE_SETTLE_MS = 5000
const DEFAULT_REMOTE_BROWSER_VIEWPORT: RemoteBrowserViewport = { width: 960, height: 640 }
const MIN_REMOTE_BROWSER_VIEWPORT: RemoteBrowserViewport = { width: 480, height: 320 }
const MAX_REMOTE_BROWSER_VIEWPORT: RemoteBrowserViewport = { width: 1600, height: 1200 }
export const SERVER_EMBED_MAX_BYTES = 500_000
/** Longest page title remembered (the column's limit). */
const MAX_PAGE_TITLE = 300

function safeError(message: string): Error {
  const err = new Error(message)
  err.name = 'WebEmbedError'
  return err
}

function ipv4Parts(hostname: string): number[] | null {
  if (!/^\d{1,3}(?:\.\d{1,3}){3}$/.test(hostname)) return null
  const parts = hostname.split('.').map((part) => Number(part))
  return parts.every((part) => Number.isInteger(part) && part >= 0 && part <= 255) ? parts : null
}

function isPrivateIpv4(hostname: string): boolean {
  const parts = ipv4Parts(hostname)
  if (!parts) return false
  const a = parts[0]!
  const b = parts[1]!
  return (
    a === 0 ||
    a === 10 ||
    a === 127 ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 100 && b >= 64 && b <= 127)
  )
}

/**
 * Expand an IPv6 literal (brackets already stripped) to its eight hextets, or
 * null if it isn't one. A trailing dotted-quad (`::ffff:127.0.0.1`) is folded
 * into the last two hextets first, which is also the form the URL parser hands
 * back after normalising (`::ffff:7f00:1`).
 */
function ipv6Hextets(hostname: string): number[] | null {
  if (!hostname.includes(':')) return null
  let text = hostname
  const dotted = text.match(/(\d{1,3}(?:\.\d{1,3}){3})$/)
  if (dotted) {
    const quad = ipv4Parts(dotted[1]!)
    if (!quad) return null
    const high = ((quad[0]! << 8) | quad[1]!).toString(16)
    const low = ((quad[2]! << 8) | quad[3]!).toString(16)
    text = `${text.slice(0, dotted.index)}${high}:${low}`
  }
  const halves = text.split('::')
  if (halves.length > 2) return null
  const head = halves[0] ? halves[0].split(':').filter(Boolean) : []
  const tail = halves.length === 2 && halves[1] ? halves[1].split(':').filter(Boolean) : []
  const groups = halves.length === 2
    ? [...head, ...Array(8 - head.length - tail.length).fill('0'), ...tail]
    : head
  if (groups.length !== 8) return null
  const hextets = groups.map((group) => (/^[0-9a-f]{1,4}$/.test(group) ? Number.parseInt(group, 16) : NaN))
  return hextets.every((n) => Number.isInteger(n)) ? hextets : null
}

/**
 * The IPv6 half of the private-host gate.
 *
 * Prefix STRING tests can't do this job: `URL.hostname` keeps the brackets, so
 * `startsWith('fd')` never matches `[fd00::1]`, and an IPv4-mapped loopback
 * arrives normalised as `::ffff:7f00:1` — which looks nothing like `127.0.0.1`
 * but routes there. Both were reachable before this parsed the address.
 */
function isPrivateIpv6(hostname: string): boolean {
  const hextets = ipv6Hextets(hostname)
  if (!hextets) return false
  const first = hextets[0]!
  if ((first & 0xfe00) === 0xfc00) return true // fc00::/7  unique local
  if ((first & 0xffc0) === 0xfe80) return true // fe80::/10 link local
  if ((first & 0xffc0) === 0xfec0) return true // fec0::/10 site local (deprecated, still private)

  // Everything else here is an `::`-prefixed form: the unspecified address,
  // loopback, and the two IPv4 embeddings.
  const zeroPrefix = hextets.slice(0, 5).every((h) => h === 0)
  if (!zeroPrefix) return false
  if (hextets[5] !== 0 && hextets[5] !== 0xffff) return false
  const [high, low] = [hextets[6]!, hextets[7]!]
  if (high === 0 && (low === 0 || low === 1)) return true // :: and ::1
  return isPrivateIpv4(`${high >> 8}.${high & 0xff}.${low >> 8}.${low & 0xff}`)
}

function isBlockedHostname(hostname: string): boolean {
  const host = hostname.toLowerCase()
  // URL.hostname keeps the brackets on an IPv6 literal; strip them once here so
  // every test below sees the address rather than "[fd00::1]".
  const bare = host.startsWith('[') && host.endsWith(']') ? host.slice(1, -1) : host
  return (
    bare === 'localhost' ||
    bare.endsWith('.localhost') ||
    bare.endsWith('.local') ||
    bare.endsWith('.internal') ||
    isPrivateIpv4(bare) ||
    isPrivateIpv6(bare)
  )
}

/** Every rule a URL must pass before we will fetch it — first hop or redirect. */
function assertEmbeddableUrl(url: URL): void {
  if (url.protocol !== 'https:') throw safeError('Only HTTPS web page URLs are supported')
  if (url.username || url.password) throw safeError('Credentials are not allowed in web page URLs')
  if (url.port && url.port !== '443') throw safeError('Custom ports are not allowed in web page URLs')
  if (isBlockedHostname(url.hostname)) throw safeError('Local or private hosts cannot be embedded')
}

export function normalizeWebEmbedUrl(rawUrl: unknown): URL {
  const text = typeof rawUrl === 'string' ? rawUrl.trim() : ''
  if (!text) throw safeError('Missing web page URL')
  let url: URL
  try {
    url = new URL(text)
  } catch {
    throw safeError('Web page URL is not valid')
  }
  assertEmbeddableUrl(url)
  return url
}

const MAX_EMBED_REDIRECTS = 5
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308])

/**
 * fetch() that re-runs the private-host gate on EVERY hop.
 *
 * `redirect: 'follow'` hands the whole gate to the first URL and nothing looks
 * again: a public HTTPS page that 302s to `http://169.254.169.254/latest/meta-data/`
 * or to an RFC1918 address was followed, and for the server preview that private
 * host's body came back to the caller as `html`. Following by hand is the only
 * way to see the destinations.
 *
 * Returns the final URL alongside the response — with manual redirects `res.url`
 * is the last URL we asked for, so callers must not fall back to the first one.
 */
export async function fetchGuarded(
  url: URL,
  init: RequestInit
): Promise<{ res: Response, finalUrl: string }> {
  let current = url
  for (let hop = 0; hop <= MAX_EMBED_REDIRECTS; hop++) {
    const res = await fetch(current.toString(), { ...init, redirect: 'manual' })
    // Defensively: this helper decides where to go next, it does not classify
    // upstream failures. A response whose header access throws must fall through
    // as "not a redirect" and be handled by the caller, exactly as it was before
    // redirects were followed by hand.
    let location: string | null = null
    try {
      location = res.headers.get('location')
    } catch {
      return { res, finalUrl: current.toString() }
    }
    if (!REDIRECT_STATUSES.has(res.status) || !location) {
      return { res, finalUrl: res.url || current.toString() }
    }
    let next: URL
    try {
      next = new URL(location, current)
    } catch {
      throw safeError('This site redirected somewhere Nexow could not read')
    }
    assertEmbeddableUrl(next)
    current = next
  }
  throw safeError('This site redirected too many times')
}

function frameAncestorDirectives(csp: string | null | undefined): string[][] {
  if (!csp) return []
  const directives: string[][] = []
  for (const policy of csp.split(',')) {
    for (const rawDirective of policy.split(';')) {
      const parts = rawDirective.trim().split(/\s+/).filter(Boolean)
      if ((parts[0] || '').toLowerCase() === 'frame-ancestors') directives.push(parts.slice(1))
    }
  }
  return directives
}

function originFromUrl(value: string): URL | null {
  try {
    return new URL(value)
  } catch {
    return null
  }
}

function sourceAllowsAncestor(source: string, ancestorOrigin: string, targetOrigin: string): boolean {
  const token = source.trim()
  if (!token || token === "'none'") return false
  if (token === '*') return true
  if (token === "'self'") return ancestorOrigin === targetOrigin

  const ancestor = originFromUrl(ancestorOrigin)
  if (!ancestor) return false
  const lower = token.toLowerCase()
  if (/^[a-z][a-z0-9+.-]*:$/.test(lower)) return ancestor.protocol === lower

  let scheme: string | null = null
  let hostPart = token
  const schemeMatch = token.match(/^([a-z][a-z0-9+.-]*):\/\/(.+)$/i)
  if (schemeMatch) {
    scheme = `${schemeMatch[1]!.toLowerCase()}:`
    hostPart = schemeMatch[2]!
  }
  if (scheme && ancestor.protocol !== scheme) return false

  const host = hostPart.split('/')[0]!.split(':')[0]!.toLowerCase()
  if (!host || host === '*') return true
  const ancestorHost = ancestor.hostname.toLowerCase()
  if (host.startsWith('*.')) return ancestorHost.endsWith(`.${host.slice(2)}`)
  return ancestorHost === host
}

export function detectFrameBlock(opts: {
  targetUrl: string
  finalUrl?: string
  ancestorOrigin: string
  contentSecurityPolicy?: string | null
  xFrameOptions?: string | null
}): WebEmbedBlock | null {
  const targetOrigin = new URL(opts.finalUrl || opts.targetUrl).origin
  const cspDirectives = frameAncestorDirectives(opts.contentSecurityPolicy)
  for (const sources of cspDirectives) {
    const allowed = sources.some((source) => sourceAllowsAncestor(source, opts.ancestorOrigin, targetOrigin))
    if (!allowed) {
      return {
        reason: 'frame-ancestors',
        message: 'This site blocks browser embeds with its Content Security Policy.',
        header: 'content-security-policy',
        headerValue: `frame-ancestors ${sources.join(' ')}`
      }
    }
  }

  const xfo = opts.xFrameOptions?.split(',')[0]?.trim() ?? ''
  if (!xfo) return null
  const upper = xfo.toUpperCase()
  if (upper === 'DENY') {
    return {
      reason: 'x-frame-options',
      message: 'This site blocks browser embeds with X-Frame-Options.',
      header: 'x-frame-options',
      headerValue: xfo
    }
  }
  if (upper === 'SAMEORIGIN' && opts.ancestorOrigin !== targetOrigin) {
    return {
      reason: 'x-frame-options',
      message: 'This site only allows embeds from its own origin.',
      header: 'x-frame-options',
      headerValue: xfo
    }
  }
  if (upper.startsWith('ALLOW-FROM ')) {
    const allowedOrigin = xfo.slice('ALLOW-FROM '.length).trim()
    let matches = false
    try {
      matches = new URL(allowedOrigin).origin === opts.ancestorOrigin
    } catch {
      matches = false
    }
    if (!matches) {
      return {
        reason: 'x-frame-options',
        message: 'This site only allows embeds from selected origins.',
        header: 'x-frame-options',
        headerValue: xfo
      }
    }
  }
  return null
}

function timeoutSignal(ms: number): AbortSignal | undefined {
  return typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function'
    ? AbortSignal.timeout(ms)
    : undefined
}

function framePolicyHeaders(res: Response): { contentSecurityPolicy: string | null; xFrameOptions: string | null } {
  return {
    contentSecurityPolicy: res.headers.get('content-security-policy'),
    xFrameOptions: res.headers.get('x-frame-options')
  }
}

function hasFramePolicySignal(res: Response): boolean {
  const { contentSecurityPolicy, xFrameOptions } = framePolicyHeaders(res)
  return !!xFrameOptions || frameAncestorDirectives(contentSecurityPolicy).length > 0
}

function detectFrameBlockFromResponse(
  res: Response,
  targetUrl: string,
  // Passed in rather than read off `res.url`: redirects are followed by hand, so
  // the response only knows the LAST hop we asked for.
  finalUrl: string,
  ancestorOrigin: string
): WebEmbedBlock | null {
  const { contentSecurityPolicy, xFrameOptions } = framePolicyHeaders(res)
  return detectFrameBlock({
    targetUrl,
    finalUrl,
    ancestorOrigin,
    contentSecurityPolicy,
    xFrameOptions
  })
}

async function fetchWebEmbedCheck(
  url: URL,
  method: 'HEAD' | 'GET'
): Promise<{ res: Response, finalUrl: string }> {
  return await fetchGuarded(url, {
    method,
    signal: timeoutSignal(CHECK_TIMEOUT_MS),
    headers: {
      Accept: 'text/html,application/xhtml+xml;q=0.9,*/*;q=0.1',
      ...(method === 'GET' ? { Range: 'bytes=0-0' } : {})
    }
  })
}

export async function checkWebEmbed(rawUrl: unknown, ancestorOrigin: string): Promise<WebEmbedCheckResult> {
  const url = normalizeWebEmbedUrl(rawUrl)
  let probe: { res: Response, finalUrl: string }
  try {
    probe = await fetchWebEmbedCheck(url, 'HEAD')
  } catch {
    try {
      probe = await fetchWebEmbedCheck(url, 'GET')
    } catch {
      return {
        url: url.toString(),
        finalUrl: url.toString(),
        embeddable: false,
        block: {
          reason: 'fetch-error',
          message: 'Nexow could not check this site before embedding it.'
        }
      }
    }
  }

  const { res } = probe
  let finalUrl = probe.finalUrl
  let block = detectFrameBlockFromResponse(res, url.toString(), finalUrl, ancestorOrigin)
  if (!block && !hasFramePolicySignal(res)) {
    try {
      const getProbe = await fetchWebEmbedCheck(url, 'GET')
      finalUrl = getProbe.finalUrl
      block = detectFrameBlockFromResponse(getProbe.res, url.toString(), finalUrl, ancestorOrigin)
    } catch {
      // HEAD succeeded and did not expose a frame policy. Keep that result rather
      // than marking the site blocked just because the secondary probe failed.
    }
  }
  return { url: url.toString(), finalUrl, embeddable: !block, ...(block ? { block } : {}) }
}

function escapeAttr(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
}

function stripUnsafeHtml(html: string): string {
  return html
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '')
    .replace(/<script\b[^>]*\/?>/gi, '')
    .replace(/<(iframe|object|embed)\b[^>]*>[\s\S]*?<\/\1>/gi, '')
    .replace(/<(iframe|object|embed)\b[^>]*\/?>/gi, '')
    .replace(/<meta\b[^>]*http-equiv=["']?content-security-policy["']?[^>]*>/gi, '')
    .replace(/<base\b[^>]*>/gi, '')
    .replace(/\s+on[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '')
    .replace(/\s+(href|src)\s*=\s*(["'])\s*javascript:[\s\S]*?\2/gi, '')
}

export function buildServerEmbedHtml(rawHtml: string, finalUrl: string): string {
  const sourceUrl = new URL(finalUrl)
  const base = `<base href="${escapeAttr(sourceUrl.toString())}">`
  const csp = [
    "default-src https: data: blob:",
    "script-src 'none'",
    "connect-src 'none'",
    "object-src 'none'",
    "frame-src 'none'",
    "style-src 'unsafe-inline' https:",
    'img-src https: data: blob:',
    'font-src https: data:',
    'form-action https:'
  ].join('; ')
  const meta = `<meta http-equiv="Content-Security-Policy" content="${escapeAttr(csp)}">`
  const safe = stripUnsafeHtml(rawHtml)
  if (/<head\b[^>]*>/i.test(safe)) return safe.replace(/<head\b([^>]*)>/i, `<head$1>${meta}${base}`)
  return `<!doctype html><html><head>${meta}${base}</head><body>${safe}</body></html>`
}

async function readTextWithLimit(res: Response, maxBytes: number): Promise<{ text: string; truncated: boolean }> {
  const contentLength = Number(res.headers.get('content-length') || 0)
  if (contentLength > maxBytes) throw safeError('Server preview is too large')
  if (!res.body) {
    const text = await res.text()
    return { text: text.slice(0, maxBytes), truncated: text.length > maxBytes }
  }

  const reader = res.body.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  let truncated = false
  while (true) {
    const { value, done } = await reader.read()
    if (done) break
    if (!value) continue
    total += value.byteLength
    if (total > maxBytes) {
      truncated = true
      const overflow = total - maxBytes
      chunks.push(value.slice(0, value.byteLength - overflow))
      break
    }
    chunks.push(value)
  }
  const bytes = new Uint8Array(chunks.reduce((sum, chunk) => sum + chunk.byteLength, 0))
  let offset = 0
  for (const chunk of chunks) {
    bytes.set(chunk, offset)
    offset += chunk.byteLength
  }
  return { text: new TextDecoder().decode(bytes), truncated }
}

export async function fetchServerEmbed(rawUrl: unknown): Promise<WebEmbedServerResult> {
  const url = normalizeWebEmbedUrl(rawUrl)
  const { res, finalUrl } = await fetchGuarded(url, {
    method: 'GET',
    signal: timeoutSignal(SERVER_FETCH_TIMEOUT_MS),
    headers: { Accept: 'text/html,application/xhtml+xml;q=0.9,*/*;q=0.1' }
  })
  if (!res.ok) throw safeError(`Server preview failed with HTTP ${res.status}`)
  const contentType = res.headers.get('content-type') || ''
  if (contentType && !/text\/html|application\/xhtml\+xml/i.test(contentType)) {
    throw safeError('Server preview only supports HTML pages')
  }
  const { text, truncated } = await readTextWithLimit(res, SERVER_EMBED_MAX_BYTES)
  if (truncated) throw safeError('Server preview is too large for static mode. Use remote browser instead.')
  // `finalUrl` comes from fetchGuarded — the last hop it actually validated.
  return {
    url: url.toString(),
    finalUrl,
    html: buildServerEmbedHtml(text, finalUrl),
    truncated
  }
}

function optionalString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined
}

function nestedString(data: unknown, path: string[]): string | undefined {
  let cur = data
  for (const part of path) {
    if (!cur || typeof cur !== 'object') return undefined
    cur = (cur as Record<string, unknown>)[part]
  }
  return optionalString(cur)
}

export function remoteBrowserViewerUrl(data: unknown): string | null {
  return (
    optionalString((data as Record<string, unknown> | null)?.viewerUrl) ??
    optionalString((data as Record<string, unknown> | null)?.viewer_url) ??
    optionalString((data as Record<string, unknown> | null)?.liveUrl) ??
    optionalString((data as Record<string, unknown> | null)?.live_url) ??
    optionalString((data as Record<string, unknown> | null)?.sessionUrl) ??
    optionalString((data as Record<string, unknown> | null)?.session_url) ??
    optionalString((data as Record<string, unknown> | null)?.url) ??
    nestedString(data, ['session', 'viewerUrl']) ??
    nestedString(data, ['session', 'viewer_url']) ??
    nestedString(data, ['session', 'liveUrl']) ??
    nestedString(data, ['session', 'live_url']) ??
    null
  )
}

function remoteBrowserSocketUrl(data: unknown): string | null {
  return (
    optionalString((data as Record<string, unknown> | null)?.websocketUrl) ??
    optionalString((data as Record<string, unknown> | null)?.websocket_url) ??
    optionalString((data as Record<string, unknown> | null)?.wsUrl) ??
    optionalString((data as Record<string, unknown> | null)?.ws_url) ??
    nestedString(data, ['session', 'websocketUrl']) ??
    nestedString(data, ['session', 'websocket_url']) ??
    null
  )
}

function assertPublicViewerUrl(rawUrl: string): string {
  let url: URL
  try {
    url = new URL(rawUrl)
  } catch {
    throw safeError('Remote browser returned an invalid viewer URL')
  }
  if (url.protocol !== 'https:') throw safeError('Remote browser viewer URL must be HTTPS')
  if (isBlockedHostname(url.hostname)) throw safeError('Remote browser viewer URL cannot target a local/private host')
  return url.toString()
}

function browserbaseViewerUrl(rawUrl: string): string {
  const safeUrl = new URL(assertPublicViewerUrl(rawUrl))
  safeUrl.searchParams.set('navbar', 'false')
  return safeUrl.toString()
}

function browserbaseApiUrl(path: string): string {
  return `${BROWSERBASE_API_BASE}${path}`
}

function viewportDimension(value: unknown, fallback: number, min: number, max: number): number {
  const n = typeof value === 'number' ? value : Number.NaN
  if (!Number.isFinite(n)) return fallback
  return Math.min(max, Math.max(min, Math.round(n)))
}

function normalizeRemoteBrowserViewport(viewport?: Partial<RemoteBrowserViewport>): RemoteBrowserViewport {
  return {
    width: viewportDimension(
      viewport?.width,
      DEFAULT_REMOTE_BROWSER_VIEWPORT.width,
      MIN_REMOTE_BROWSER_VIEWPORT.width,
      MAX_REMOTE_BROWSER_VIEWPORT.width
    ),
    height: viewportDimension(
      viewport?.height,
      DEFAULT_REMOTE_BROWSER_VIEWPORT.height,
      MIN_REMOTE_BROWSER_VIEWPORT.height,
      MAX_REMOTE_BROWSER_VIEWPORT.height
    )
  }
}

function appendUrlPath(base: string, path: string): string {
  const url = new URL(base)
  url.pathname = `${url.pathname.replace(/\/+$/, '')}${path}`
  return url.toString()
}

function responseMessage(data: unknown): string | undefined {
  return (
    nestedString(data, ['value', 'message']) ??
    nestedString(data, ['value', 'error']) ??
    optionalString((data as Record<string, unknown> | null)?.message) ??
    optionalString((data as Record<string, unknown> | null)?.error)
  )
}

async function readJson(res: Response): Promise<unknown> {
  return res.json().catch(() => null)
}

async function assertOkJson(res: Response, label: string): Promise<unknown> {
  const data = await readJson(res)
  if (res.ok) return data
  const message = responseMessage(data)
  throw safeError(`${label} failed with HTTP ${res.status}${message ? `: ${message}` : ''}`)
}

interface BrowserbaseSession {
  id: string
  seleniumRemoteUrl: string
  signingKey: string
  expiresAt?: string
}

/**
 * The widget's remembered context can't be used: deleted, expired, or made under a
 * different Browserbase key than the one this request spends. The caller makes a
 * fresh context and tries once more — the logins are gone either way, and the
 * page still opens.
 */
export class BrowserbaseContextGoneError extends Error {
  constructor() {
    super('The cloud browser could not reuse its saved session')
    this.name = 'WebEmbedError'
  }
}

/**
 * Browserbase refused to start a session (quota spent, every concurrent slot taken,
 * a plan limit). Carries the status for the route to map; the provider's own words
 * stay in the server log — they name accounts and plans the user has nothing to do with.
 */
export class BrowserbaseRefusedError extends Error {
  constructor(readonly status: number) {
    super('The cloud browser could not start')
    this.name = 'WebEmbedError'
  }
}

let sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

/** Test seam: the context backoff and the challenge wait are real seconds. */
export function setWebEmbedSleepForTests(fn: ((ms: number) => Promise<void>) | null): void {
  sleep = fn ?? ((ms: number) => new Promise((resolve) => setTimeout(resolve, ms)))
}

function parseBrowserbaseSession(data: unknown): BrowserbaseSession {
  const id = optionalString((data as Record<string, unknown> | null)?.id)
  const seleniumRemoteUrl = optionalString((data as Record<string, unknown> | null)?.seleniumRemoteUrl)
  const signingKey = optionalString((data as Record<string, unknown> | null)?.signingKey)
  if (!id || !seleniumRemoteUrl || !signingKey) {
    throw safeError('Browserbase did not return a usable browser session')
  }
  return {
    id,
    seleniumRemoteUrl,
    signingKey,
    expiresAt: optionalString((data as Record<string, unknown> | null)?.expiresAt)
  }
}

function parseWebDriverSessionId(data: unknown): string {
  const sessionId =
    nestedString(data, ['value', 'sessionId']) ??
    optionalString((data as Record<string, unknown> | null)?.sessionId)
  if (!sessionId) throw safeError('Browserbase WebDriver did not return a session id')
  return sessionId
}

function browserbaseHeaders(apiKey: string): Record<string, string> {
  return {
    'content-type': 'application/json',
    accept: 'application/json',
    'x-bb-api-key': apiKey
  }
}

/** Ask Browserbase to end a session. Never throws — every caller is already on a
 *  path where nothing better can be done (an error unwind, or a widget being torn
 *  down), and the session's own `timeout` is the backstop. Returns whether the
 *  provider actually confirmed it, so a caller that reports back can be honest. */
async function releaseBrowserbaseSession(sessionId: string, apiKey: string): Promise<boolean> {
  const res = await fetch(browserbaseApiUrl(`/sessions/${encodeURIComponent(sessionId)}`), {
    method: 'POST',
    signal: timeoutSignal(BROWSERBASE_TIMEOUT_MS),
    headers: browserbaseHeaders(apiKey),
    body: JSON.stringify({ status: 'REQUEST_RELEASE' })
  }).catch(() => null)
  return !!res?.ok
}

/** Browserbase's refusal of a context still being synced from the session before. */
function contextBusy(status: number, message: string): boolean {
  if (status === 409) return true
  return /context/i.test(message) && /in use|busy|locked|already|being (?:used|synced|saved)|concurren/i.test(message)
}

/** Browserbase's refusal of the session lifetime asked for — over the plan's cap.
 *  Any 400/422 counts: the wording of that refusal is undocumented, and a shorter
 *  retry for some other bad request costs one more refusal, nothing else. */
function timeoutRefused(status: number): boolean {
  return status === 400 || status === 422
}

/** Browserbase's refusal of a context it does not have (any more, or under this key). */
function contextGone(status: number, message: string): boolean {
  if (status === 404) return true
  return /context/i.test(message) && /not found|does not exist|doesn't exist|invalid|unknown|deleted/i.test(message)
}

export function sessionTimeoutSeconds(value: unknown): number {
  const n = typeof value === 'number' ? value : Number(value)
  if (!Number.isFinite(n) || n <= 0) return DEFAULT_BROWSERBASE_SESSION_TIMEOUT_S
  return Math.min(MAX_BROWSERBASE_SESSION_TIMEOUT_S, Math.max(MIN_BROWSERBASE_SESSION_TIMEOUT_S, Math.round(n)))
}

interface BrowserbaseSessionOptions {
  projectId?: string
  viewport: RemoteBrowserViewport
  contextId?: string
  proxies: boolean
  timeout: number
  owner?: string
}

async function createBrowserbaseSession(apiKey: string, opts: BrowserbaseSessionOptions): Promise<BrowserbaseSession> {
  const browserSettings: Record<string, unknown> = { viewport: opts.viewport }
  if (opts.contextId) browserSettings.context = { id: opts.contextId, persist: true }
  const body: Record<string, unknown> = { timeout: opts.timeout, browserSettings }
  // `true` is Browserbase's managed residential pool. Only on the retry (or for a
  // site already known to need it): proxied bandwidth is billed by the gigabyte.
  if (opts.proxies) body.proxies = true
  if (opts.projectId) body.projectId = opts.projectId
  if (opts.owner) body.userMetadata = { [BROWSERBASE_OWNER_KEY]: opts.owner }

  const shorter: number[] = SESSION_TIMEOUT_FALLBACKS_S.filter((t) => t < opts.timeout)
  let busyWaits = 0
  let capacityWaits = 0
  for (;;) {
    const res = await fetch(browserbaseApiUrl('/sessions'), {
      method: 'POST',
      signal: timeoutSignal(BROWSERBASE_TIMEOUT_MS),
      headers: browserbaseHeaders(apiKey),
      body: JSON.stringify(body)
    })
    const data = await readJson(res)
    if (res.ok) return parseBrowserbaseSession(data)
    const message = responseMessage(data) ?? ''
    if (opts.contextId) {
      const wait = CONTEXT_BUSY_BACKOFF_MS[busyWaits]
      if (wait !== undefined && contextBusy(res.status, message)) {
        busyWaits++
        await sleep(wait)
        continue
      }
      if (contextGone(res.status, message)) throw new BrowserbaseContextGoneError()
    }
    const capacityWait = res.status === 429 ? CAPACITY_BACKOFF_MS[capacityWaits] : undefined
    if (capacityWait !== undefined) {
      capacityWaits++
      await sleep(capacityWait)
      continue
    }
    const next = shorter.shift()
    if (next !== undefined && timeoutRefused(res.status)) {
      body.timeout = next
      continue
    }
    console.warn(`[web-embed] Browserbase session creation failed with HTTP ${res.status}${message ? `: ${message}` : ''}`)
    throw new BrowserbaseRefusedError(res.status)
  }
}

/** Make a context: the persistent user-data directory one widget's sessions share. */
async function createBrowserbaseContext(apiKey: string, projectId: string | undefined): Promise<string> {
  const res = await fetch(browserbaseApiUrl('/contexts'), {
    method: 'POST',
    signal: timeoutSignal(BROWSERBASE_TIMEOUT_MS),
    headers: browserbaseHeaders(apiKey),
    body: JSON.stringify(projectId ? { projectId } : {})
  })
  const data = await assertOkJson(res, 'Browserbase context creation')
  const id = optionalString((data as Record<string, unknown> | null)?.id)
  if (!id) throw safeError('Browserbase did not return a context id')
  return id
}

interface WebDriverHandle {
  base: string
  id: string
  headers: Record<string, string>
}

async function openWebDriver(session: BrowserbaseSession): Promise<WebDriverHandle> {
  const headers = {
    'content-type': 'application/json',
    accept: 'application/json',
    'x-bb-signing-key': session.signingKey
  }
  const sessionRes = await fetch(appendUrlPath(session.seleniumRemoteUrl, '/session'), {
    method: 'POST',
    signal: timeoutSignal(BROWSERBASE_TIMEOUT_MS),
    headers,
    body: JSON.stringify({
      capabilities: {
        alwaysMatch: {
          browserName: 'chrome'
        }
      }
    })
  })
  const id = parseWebDriverSessionId(await assertOkJson(sessionRes, 'Browserbase WebDriver session'))
  return { base: session.seleniumRemoteUrl, id, headers }
}

async function navigateWebDriver(wd: WebDriverHandle, targetUrl: URL): Promise<void> {
  const navigationRes = await fetch(appendUrlPath(wd.base, `/session/${encodeURIComponent(wd.id)}/url`), {
    method: 'POST',
    signal: timeoutSignal(BROWSERBASE_TIMEOUT_MS),
    headers: wd.headers,
    body: JSON.stringify({ url: targetUrl.toString() })
  })
  await assertOkJson(navigationRes, 'Browserbase navigation')
}

/** What the cloud browser actually landed on, read from inside the page. */
export interface RemotePageProbe {
  /** The document's HTTP status (Navigation Timing `responseStatus`); 0 when unknown. */
  status?: number
  title?: string
  /** The start of the page's visible text. */
  text?: string
  /** The full length of the page's visible text — block pages are short. */
  textLength?: number
  url?: string
}

export type RemotePageVerdict = 'ok' | 'challenge' | 'blocked'

const PROBE_SCRIPT = [
  "var nav = performance.getEntriesByType('navigation')[0];",
  "var text = String((document.body && document.body.innerText) || '');",
  'return {',
  "  status: nav && typeof nav.responseStatus === 'number' ? nav.responseStatus : 0,",
  "  title: String(document.title || ''),",
  '  text: text.slice(0, 1500),',
  '  textLength: text.length,',
  '  url: String(location.href)',
  '};'
].join('\n')

/** Read the page the session is showing. Null when the probe itself fails — our
 *  own probe going wrong is never held against the site. */
async function probeRemotePage(wd: WebDriverHandle): Promise<RemotePageProbe | null> {
  try {
    const res = await fetch(appendUrlPath(wd.base, `/session/${encodeURIComponent(wd.id)}/execute/sync`), {
      method: 'POST',
      signal: timeoutSignal(BROWSERBASE_TIMEOUT_MS),
      headers: wd.headers,
      body: JSON.stringify({ script: PROBE_SCRIPT, args: [] })
    })
    if (!res.ok) return null
    const value = ((await readJson(res)) as { value?: unknown } | null)?.value
    return value && typeof value === 'object' ? value as RemotePageProbe : null
  } catch {
    return null
  }
}

/** Interstitials that clear themselves (or that Browserbase's solver clears) given a
 *  few seconds: Cloudflare's "Just a moment…" and its relatives. */
const CHALLENGE_MARKERS = [
  /just a moment/i,
  /checking (?:if the site connection is secure|your browser)/i,
  /verifying you are human/i,
  /ddos protection by/i,
  /enable javascript and cookies to continue/i
]

/** A page that is the refusal itself rather than the site. */
const BLOCK_TITLE_MARKERS = [
  /access denied/i,
  /attention required/i,
  /^\s*(?:403\s*)?forbidden\s*$/i,
  /request (?:was )?blocked/i,
  /you have been blocked/i,
  /pardon our interruption/i,
  /are you a (?:robot|human)/i,
  /bot (?:detected|check)/i
]

const BLOCK_TEXT_MARKERS = [
  ...BLOCK_TITLE_MARKERS,
  /unusual traffic/i,
  /verify (?:that )?you(?:'re| are) (?:a )?human/i,
  /automated (?:access|queries|requests)/i,
  /your (?:ip|request) (?:address )?has been (?:blocked|flagged)/i
]

/** Statuses a site answers a browser it has decided not to serve. */
const BLOCK_STATUSES = new Set([403, 429, 451, 503])

/** Visible text past this is a real page that merely mentions one of the phrases. */
const BLOCK_PAGE_MAX_TEXT = 3000

/**
 * Did the cloud browser get the site, or the site's refusal?
 *
 * Deliberately conservative: a wrong "blocked" costs a second, proxied session, but
 * the last attempt is shown whatever it says, so a false positive never hides a page
 * that did load.
 */
export function classifyRemotePage(probe: RemotePageProbe | null | undefined): RemotePageVerdict {
  if (!probe) return 'ok'
  const title = typeof probe.title === 'string' ? probe.title : ''
  const text = typeof probe.text === 'string' ? probe.text : ''
  const textLength = typeof probe.textLength === 'number' ? probe.textLength : text.length
  const status = typeof probe.status === 'number' ? probe.status : 0
  const short = textLength <= BLOCK_PAGE_MAX_TEXT
  if (CHALLENGE_MARKERS.some((re) => re.test(title) || (short && re.test(text)))) return 'challenge'
  if (BLOCK_STATUSES.has(status)) return 'blocked'
  if (BLOCK_TITLE_MARKERS.some((re) => re.test(title))) return 'blocked'
  if (short && BLOCK_TEXT_MARKERS.some((re) => re.test(text))) return 'blocked'
  return 'ok'
}

/** The verdict once a challenge has had its chance to clear. */
async function settledVerdict(wd: WebDriverHandle): Promise<RemotePageVerdict> {
  const first = classifyRemotePage(await probeRemotePage(wd))
  if (first !== 'challenge') return first
  await sleep(CHALLENGE_SETTLE_MS)
  const second = classifyRemotePage(await probeRemotePage(wd))
  return second === 'ok' ? 'ok' : 'blocked'
}

async function getBrowserbaseDebug(sessionId: string, apiKey: string): Promise<unknown> {
  const res = await fetch(browserbaseApiUrl(`/sessions/${encodeURIComponent(sessionId)}/debug`), {
    method: 'GET',
    signal: timeoutSignal(BROWSERBASE_TIMEOUT_MS),
    headers: {
      accept: 'application/json',
      'x-bb-api-key': apiKey
    }
  })
  return await assertOkJson(res, 'Browserbase live view')
}

/** The session's first tab — the page it was opened on. Its OWN live view, not the
 *  session's: that one follows whichever tab is in front, and a link opening a new
 *  tab would pull the widget's view away to it. */
async function getBrowserbaseViewerUrl(sessionId: string, apiKey: string): Promise<{ viewerUrl: string, pageId?: string }> {
  const data = await getBrowserbaseDebug(sessionId, apiKey)
  const viewerUrl =
    nestedString(data, ['pages', '0', 'debuggerFullscreenUrl']) ??
    optionalString((data as Record<string, unknown> | null)?.debuggerFullscreenUrl) ??
    optionalString((data as Record<string, unknown> | null)?.debuggerUrl) ??
    nestedString(data, ['pages', '0', 'debuggerUrl'])
  if (!viewerUrl) throw safeError('Browserbase did not return a live view URL')
  return { viewerUrl, pageId: nestedString(data, ['pages', '0', 'id']) }
}

/** Every tab of a live session, each with its own live view. Tabs whose live view
 *  fails the viewer guard are left out; a URL the page gate refuses reads as null. */
export async function browserbasePages(sessionId: string, apiKey: string): Promise<RemoteBrowserPageInfo[]> {
  const data = await getBrowserbaseDebug(normalizeRemoteBrowserSessionId(sessionId), apiKey)
  const pages = (data as { pages?: unknown } | null)?.pages
  if (!Array.isArray(pages)) return []
  const out: RemoteBrowserPageInfo[] = []
  for (const raw of pages) {
    const page = (raw ?? {}) as Record<string, unknown>
    const id = optionalString(page.id)
    const live = optionalString(page.debuggerFullscreenUrl) ?? optionalString(page.debuggerUrl)
    if (!id || !live) continue
    let viewerUrl: string
    try {
      viewerUrl = browserbaseViewerUrl(live)
    } catch {
      continue
    }
    out.push({
      id,
      url: optionalResumeUrl(optionalString(page.url))?.toString() ?? null,
      title: optionalString(page.title)?.trim().slice(0, MAX_PAGE_TITLE) || null,
      viewerUrl
    })
  }
  return out
}

interface BrowserbaseEmbedOptions {
  projectId?: string
  viewport: RemoteBrowserViewport
  contextId?: string
  preferProxy: boolean
  timeout: number
  owner?: string
}

/**
 * Open `navigateTo` in a Browserbase session, escalating to the residential proxy
 * when the site turns the plain browser away.
 *
 * Attempts are [direct, proxy] — or just [proxy] for a site already known to need
 * it. An attempt fails over when navigation errors or the page is the site's own
 * refusal (classifyRemotePage); its session is released before the next one opens,
 * so a widget never holds two. The LAST attempt is shown whatever the probe thinks
 * of it: the user can see a refusal for themselves, and a misread page still loads.
 * Infrastructure failures (session or WebDriver creation, the live view) are not a
 * site's doing, so they fail at once rather than retrying on someone's bill.
 */
async function startBrowserbaseEmbed(
  url: URL,
  navigateTo: URL,
  apiKey: string,
  opts: BrowserbaseEmbedOptions
): Promise<WebEmbedRemoteBrowserResult> {
  const plan = opts.preferProxy ? [true] : [false, true]
  const shown = async (session: BrowserbaseSession, proxied: boolean): Promise<WebEmbedRemoteBrowserResult> => {
    const live = await getBrowserbaseViewerUrl(session.id, apiKey)
    return {
      url: url.toString(),
      viewerUrl: browserbaseViewerUrl(live.viewerUrl),
      provider: 'browserbase',
      expiresAt: session.expiresAt,
      sessionId: session.id,
      proxied,
      ...(live.pageId ? { pageId: live.pageId } : {})
    }
  }
  let lastError: unknown = null
  /** A direct attempt that reached a page the probe called a refusal. Kept running
   *  until the proxied attempt has a page of its own: if that one fails, this is
   *  what the user sees ("the last attempt is shown") instead of nothing. */
  let fallback: BrowserbaseSession | null = null
  const dropFallback = async () => {
    if (fallback) await releaseBrowserbaseSession(fallback.id, apiKey)
    fallback = null
  }
  for (let i = 0; i < plan.length; i++) {
    const proxies = plan[i]!
    const last = i === plan.length - 1
    let session: BrowserbaseSession | null = null
    try {
      session = await createBrowserbaseSession(apiKey, {
        projectId: opts.projectId,
        viewport: opts.viewport,
        contextId: opts.contextId,
        proxies,
        timeout: opts.timeout,
        owner: opts.owner
      })
      const wd = await openWebDriver(session)
      let reached = true
      try {
        await navigateWebDriver(wd, navigateTo)
      } catch (err) {
        if (last && !fallback) throw err
        reached = false
        lastError = err
      }
      if (reached && (last || await settledVerdict(wd) === 'ok')) {
        const result = await shown(session, proxies)
        await dropFallback()
        return result
      }
      if (reached) {
        lastError = safeError('This site blocked the cloud browser')
        fallback = session
        session = null
        continue
      }
      const released = session.id
      session = null
      await releaseBrowserbaseSession(released, apiKey)
    } catch (err) {
      if (session?.id) await releaseBrowserbaseSession(session.id, apiKey)
      if (!fallback) throw err
      lastError = err
    }
  }
  if (fallback) {
    const kept: BrowserbaseSession = fallback
    try {
      return await shown(kept, false)
    } catch (err) {
      await dropFallback()
      throw err
    }
  }
  throw lastError instanceof Error ? lastError : safeError('This site blocked the cloud browser, even through a residential proxy')
}

/** True when this config drives Browserbase rather than a self-hosted agent — the
 *  agent, when fully configured, shadows Browserbase (see startRemoteBrowserEmbed). */
export function usesBrowserbase(config: RemoteBrowserConfig): boolean {
  const endpoint = optionalString(config.endpoint)
  const apiKey = optionalString(config.apiKey)
  return (!endpoint || !apiKey) && !!optionalString(config.browserbaseApiKey)
}

function optionalResumeUrl(raw: unknown): URL | null {
  if (typeof raw !== 'string' || !raw.trim()) return null
  try {
    return normalizeWebEmbedUrl(raw)
  } catch {
    return null
  }
}

export async function startRemoteBrowserEmbed(
  rawUrl: unknown,
  config: RemoteBrowserConfig
): Promise<WebEmbedRemoteBrowserResult> {
  const url = normalizeWebEmbedUrl(rawUrl)
  const endpoint = optionalString(config.endpoint)
  const apiKey = optionalString(config.apiKey)
  const browserbaseApiKey = optionalString(config.browserbaseApiKey)
  const browserbaseProjectId = optionalString(config.browserbaseProjectId)
  const provider = optionalString(config.provider)
  const viewport = normalizeRemoteBrowserViewport(config.viewport)
  if ((!endpoint || !apiKey) && browserbaseApiKey) {
    return startBrowserbaseEmbed(url, optionalResumeUrl(config.resumeUrl) ?? url, browserbaseApiKey, {
      projectId: browserbaseProjectId,
      viewport,
      contextId: optionalString(config.contextId),
      preferProxy: config.preferProxy === true,
      timeout: sessionTimeoutSeconds(config.sessionTimeout),
      owner: optionalString(config.owner)
    })
  }
  if (!endpoint || !apiKey) throw safeError('Remote browser is not configured')

  let endpointUrl: URL
  try {
    endpointUrl = new URL(endpoint)
  } catch {
    throw safeError('Remote browser endpoint is not valid')
  }
  if (endpointUrl.protocol !== 'https:') throw safeError('Remote browser endpoint must be HTTPS')

  const res = await fetch(endpointUrl.toString(), {
    method: 'POST',
    signal: timeoutSignal(REMOTE_BROWSER_TIMEOUT_MS),
    headers: {
      'content-type': 'application/json',
      accept: 'application/json',
      authorization: `Bearer ${apiKey}`
    },
    body: JSON.stringify({
      url: url.toString(),
      mode: 'interactive',
      transport: 'viewer',
      viewport
    })
  })
  if (!res.ok) throw safeError(`Remote browser failed with HTTP ${res.status}`)

  const data = await res.json().catch(() => null)
  const viewerUrl = remoteBrowserViewerUrl(data)
  if (!viewerUrl) {
    if (remoteBrowserSocketUrl(data)) {
      throw safeError('Remote browser returned a WebSocket URL but no embeddable viewer URL')
    }
    throw safeError('Remote browser did not return a viewer URL')
  }

  return {
    url: url.toString(),
    viewerUrl: assertPublicViewerUrl(viewerUrl),
    provider,
    expiresAt: optionalString((data as Record<string, unknown> | null)?.expiresAt) ??
      optionalString((data as Record<string, unknown> | null)?.expires_at)
  }
}

/**
 * Delete a widget's Browserbase context — the sign-ins of a widget that is gone.
 * True when it is gone at Browserbase (deleted now, or already: a 404 is the same
 * outcome), false when the call failed and should be tried again later. Never throws.
 */
export async function deleteRemoteBrowserContext(apiKey: string, rawContextId: unknown): Promise<boolean> {
  const contextId = typeof rawContextId === 'string' ? rawContextId.trim() : ''
  if (!apiKey || !BROWSERBASE_SESSION_ID_RE.test(contextId)) return false
  const res = await fetch(browserbaseApiUrl(`/contexts/${encodeURIComponent(contextId)}`), {
    method: 'DELETE',
    signal: timeoutSignal(BROWSERBASE_TIMEOUT_MS),
    headers: { accept: 'application/json', 'x-bb-api-key': apiKey }
  }).catch(() => null)
  return !!res && (res.ok || res.status === 404)
}

/** A fresh Browserbase context for a widget, or null when this deployment has no
 *  Browserbase (or it refused). Best-effort: without one the session still opens,
 *  it just forgets its logins when it closes. */
export async function createRemoteBrowserContext(config: RemoteBrowserConfig): Promise<string | null> {
  if (!usesBrowserbase(config)) return null
  try {
    return await createBrowserbaseContext(
      optionalString(config.browserbaseApiKey)!,
      optionalString(config.browserbaseProjectId)
    )
  } catch {
    return null
  }
}

/** Browserbase session ids are opaque, but they are ids — not paths. Anything
 *  else is refused before it can be interpolated into a provider URL. */
const BROWSERBASE_SESSION_ID_RE = /^[A-Za-z0-9_-]{8,128}$/

export function normalizeRemoteBrowserSessionId(raw: unknown): string {
  const id = typeof raw === 'string' ? raw.trim() : ''
  if (!BROWSERBASE_SESSION_ID_RE.test(id)) throw safeError('Invalid remote browser session id')
  return id
}

/**
 * Hand a remote browser back before its timeout expires.
 *
 * Best-effort on purpose: this runs on widget teardown, so a failure here must
 * never surface as an error the user has to deal with — the session's own
 * `timeout` is the backstop. Returns whether the provider confirmed the release,
 * so the answer means "it's gone", not "we sent something".
 */
export async function releaseRemoteBrowser(rawSessionId: unknown, config: RemoteBrowserConfig): Promise<boolean> {
  const sessionId = normalizeRemoteBrowserSessionId(rawSessionId)
  const apiKey = optionalString(config.browserbaseApiKey)
  if (!apiKey) return false
  return await releaseBrowserbaseSession(sessionId, apiKey)
}

/** The page a live session is on (`pages[0].url` of its debug view), or null. */
export function browserbasePageUrl(debug: unknown): string | null {
  return nestedString(debug, ['pages', '0', 'url']) ?? null
}

/**
 * Where a session is right now, and what that page calls itself — read just before it
 * is released, so the widget reopens on that page next time and the history can name
 * it. Best-effort and guarded: a page the URL gate would refuse (a private host, a
 * non-HTTPS one) is not remembered.
 */
export async function remoteBrowserPage(
  rawSessionId: unknown,
  config: RemoteBrowserConfig
): Promise<{ url: string, title: string | null } | null> {
  const apiKey = optionalString(config.browserbaseApiKey)
  if (!apiKey) return null
  try {
    const sessionId = normalizeRemoteBrowserSessionId(rawSessionId)
    const res = await fetch(browserbaseApiUrl(`/sessions/${encodeURIComponent(sessionId)}/debug`), {
      method: 'GET',
      signal: timeoutSignal(BROWSERBASE_TIMEOUT_MS),
      headers: { accept: 'application/json', 'x-bb-api-key': apiKey }
    })
    if (!res.ok) return null
    const debug = await readJson(res)
    const url = optionalResumeUrl(browserbasePageUrl(debug))?.toString()
    if (!url) return null
    const title = nestedString(debug, ['pages', '0', 'title'])?.trim().slice(0, MAX_PAGE_TITLE) || null
    return { url, title }
  } catch {
    return null
  }
}

// What the page-driving module (./webBrowserDriver) builds on. Exported by name rather
// than by moving the code: the WebDriver plumbing stays next to the session lifecycle
// that creates it.
export {
  appendUrlPath,
  assertOkJson,
  browserbaseApiUrl,
  optionalResumeUrl,
  openWebDriver,
  optionalString,
  parseBrowserbaseSession,
  readJson,
  safeError,
  timeoutSignal,
  BROWSERBASE_TIMEOUT_MS
}
export type { BrowserbaseSession, WebDriverHandle }

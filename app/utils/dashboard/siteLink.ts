// What a link clicked INSIDE a widget actually means.
//
// A widget's sandbox is `allow-scripts` only, so an anchor in there can never
// navigate anywhere useful on its own (see the interception block in
// ~/widgets/sandbox.ts). The host intercepts the click and has to decide, from the
// raw href attribute alone, which of four very different things the author meant:
//
//   site     — an external page to put on the canvas as a widget
//   app      — one of OUR routes; codegen/widgetPrompt.ts explicitly asks the model
//              to emit `/${username}` profile links, so this is a first-class case,
//              not an edge one. It must be classified HERE, before anything can
//              reach resolveWebEmbed — embedding our own origin is a privilege
//              escalation the embed layer refuses outright (see ~/widgets/embedMedia).
//   external — mailto:/tel:/http:, which belong to the OS or a real browser tab
//   ignore   — in-page anchors and unopenable schemes
//
// Pure and node-testable: `appOrigin` is a parameter rather than a
// window.location read, and nothing here imports Nuxt.

import { embedWidgetTitle, normalizeEmbedUrl, parseEmbedUrl } from './embedWidget'

export type SiteLinkIntent =
  /** An external page — open it as a widget on the canvas. */
  | { kind: 'site'; url: string; key: string; title: string }
  /** One of our own routes — navigate the app. NEVER embed. */
  | { kind: 'app'; path: string }
  /** Hand off to the OS / a real browser tab. */
  | { kind: 'external'; href: string }
  | { kind: 'ignore'; reason: 'empty' | 'hash' | 'scheme' | 'unparseable' }

/** Never openable and never embeddable — swallow the click entirely. */
const IGNORED_SCHEME_RE = /^(javascript|data|blob|about|file|vbscript|chrome|chrome-extension):/i
/** Real destinations we can't render, but the OS can. */
const HANDOFF_SCHEME_RE = /^(mailto|tel|sms|callto|facetime):/i
const HAS_SCHEME_RE = /^[a-z][a-z0-9+.-]*:/i
/** `./x`, `../x` — a srcdoc has no meaningful base URL, so these mean nothing. */
const DOT_RELATIVE_RE = /^\.\.?\//

/**
 * Query params that identify a campaign or a referrer rather than the document.
 * Stripped so the same article shared from two places dedupes to one widget.
 * `utm_*` is handled by prefix.
 */
const TRACKING_PARAMS = new Set([
  'gclid', 'fbclid', 'msclkid', 'yclid', 'dclid',
  'mc_cid', 'mc_eid', 'igshid', 'ref_src', 'ref_url', 'si', '_ga'
])

function isTrackingParam(name: string): boolean {
  const k = name.toLowerCase()
  return k.startsWith('utm_') || TRACKING_PARAMS.has(k)
}

/**
 * The URL to embed, plus the key to dedupe on.
 *
 * Two outputs because they differ in exactly one way: the URL keeps the fragment
 * (it's the anchor the user clicked and the page should scroll there), the key
 * drops it (same page ⇒ same widget). Built on parseEmbedUrl so the https-only
 * rule and the host lowercasing stay in one place.
 */
export function canonicalSiteUrl(raw: string): { url: string; key: string } | null {
  const parsed = parseEmbedUrl(raw)
  if (!parsed) return null

  let u: URL
  try {
    u = new URL(parsed)
  } catch {
    return null
  }

  for (const name of [...u.searchParams.keys()]) {
    if (isTrackingParam(name)) u.searchParams.delete(name)
  }
  const url = u.toString()

  // The key is composed by hand rather than via URL.toString() so the three
  // normalisations (no www., no trailing slash, sorted query) are all visible.
  const host = u.hostname.replace(/^www\./, '')
  let path = u.pathname
  if (path.length > 1 && path.endsWith('/')) path = path.slice(0, -1)
  if (path === '/') path = ''
  u.searchParams.sort()
  const query = u.searchParams.toString()
  const key = `${u.protocol}//${host}${u.port ? `:${u.port}` : ''}${path}${query ? `?${query}` : ''}`

  return { url, key }
}

function siteIntent(url: string): SiteLinkIntent {
  const canon = canonicalSiteUrl(url)
  if (!canon) return { kind: 'ignore', reason: 'unparseable' }
  return { kind: 'site', url: canon.url, key: canon.key, title: embedWidgetTitle(canon.url) }
}

function appIntent(absolute: string, appOrigin: string): SiteLinkIntent {
  try {
    const u = new URL(absolute, appOrigin)
    return { kind: 'app', path: `${u.pathname}${u.search}${u.hash}` }
  } catch {
    return { kind: 'ignore', reason: 'unparseable' }
  }
}

/**
 * Decide what a raw href attribute from inside a widget means.
 *
 * Takes the RAW attribute, never the resolved `a.href` IDL property: a srcdoc
 * iframe inherits the parent's base URL, so the browser has already rewritten
 * `/alice` into `https://<our-app>/alice` by the time you read `.href` — which
 * destroys the one distinction this function exists to make.
 */
export function classifySiteLink(rawHref: string, appOrigin: string): SiteLinkIntent {
  const raw = (rawHref ?? '').trim()
  if (!raw) return { kind: 'ignore', reason: 'empty' }

  // In-page anchors are how widget tab UIs are built. Never touch them.
  if (raw.startsWith('#')) return { kind: 'ignore', reason: 'hash' }
  if (IGNORED_SCHEME_RE.test(raw)) return { kind: 'ignore', reason: 'scheme' }
  if (HANDOFF_SCHEME_RE.test(raw)) return { kind: 'external', href: raw }
  if (DOT_RELATIVE_RE.test(raw)) return { kind: 'ignore', reason: 'unparseable' }

  // Protocol-relative: adopt https and fall through to the origin comparison.
  const candidate = raw.startsWith('//') ? `https:${raw}` : raw

  if (candidate.startsWith('/')) return appIntent(candidate, appOrigin)

  if (HAS_SCHEME_RE.test(candidate)) {
    const lower = candidate.toLowerCase()
    if (!lower.startsWith('https://') && !lower.startsWith('http://')) {
      return { kind: 'ignore', reason: 'scheme' }
    }
    let u: URL
    try {
      u = new URL(candidate)
    } catch {
      return { kind: 'ignore', reason: 'unparseable' }
    }
    // Our own origin is checked BEFORE the http rule, not after: a dev server runs
    // on http://localhost, and there an in-app link would otherwise be handed to a
    // browser tab instead of routed.
    if (u.origin === appOrigin) return appIntent(candidate, appOrigin)
    // Otherwise http:// goes to a real tab rather than being silently upgraded —
    // the same rule normalizeEmbedUrl's docblock states for typed URLs.
    if (lower.startsWith('http://')) return { kind: 'external', href: candidate }
    return siteIntent(candidate)
  }

  // Schemeless and not path-like: "example.com/x". Same "type example.com and
  // mean it" semantics normalizeEmbedUrl already implements for typed input, but
  // stricter — a bare word like "readme" is a broken link, not a hostname.
  const filled = normalizeEmbedUrl(candidate)
  let u: URL
  try {
    u = new URL(filled)
  } catch {
    return { kind: 'ignore', reason: 'unparseable' }
  }
  if (!u.hostname.includes('.') || /\s/.test(u.hostname)) return { kind: 'ignore', reason: 'unparseable' }
  if (u.origin === appOrigin) return appIntent(filled, appOrigin)
  return siteIntent(filled)
}

// A widget sent privately to one person (0156 widget_direct_shares): its page is
// /ws/<share-id>, and the link travels as an ordinary DM — the share's title on
// one line, the link on the next. That message shape is written by the mobile
// app's "Send privately" (nexow-mobile lib/src/features/widgets/sharing/
// widget_shares.dart, widgetShareMessage/widgetShareIn); the parser below
// mirrors its regex so both clients draw the same message as the same card.
//
// Unlike /p/<id> and /r/<id>, this is NOT a public permalink: the row is
// readable by its sender and recipient only, so the page is client-only,
// noindex, and absent from the sitemap.

import { publicShareOrigin } from '~/utils/profile/publicUrl'

/** A share id is a Postgres uuid (gen_random_uuid). */
export const WIDGET_SHARE_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export function isWidgetShareId(value: string): boolean {
  return WIDGET_SHARE_ID_RE.test(value)
}

export function widgetSharePath(shareId: string): string {
  return `/ws/${shareId}`
}

/**
 * The production app origin. The mobile app only draws a share as a card when
 * the link's host is exactly this one (its Env.webHost), so a message written
 * from a preview or a local build must still point here — the page it opens is
 * the same row, read through the recipient's own session.
 */
export const CANONICAL_APP_ORIGIN = 'https://x.nexow.ai'

/** The origin a share link is written with: the configured canonical one
 *  (runtimeConfig.public.publicProfileOrigin) when set, production otherwise —
 *  never the page's own origin, which on a preview is a host nobody else reads. */
export function widgetShareOrigin(): string {
  return publicShareOrigin() || CANONICAL_APP_ORIGIN
}

export function widgetShareUrl(shareId: string, origin: string = widgetShareOrigin()): string {
  return `${origin.replace(/\/+$/, '')}${widgetSharePath(shareId)}`
}

/**
 * The DM that carries a share: its title on one line, its link on the next.
 * Byte for byte what the mobile app's widgetShareMessage writes, so both
 * clients draw it as the same card whoever sent it.
 */
export function widgetShareMessage(title: string, shareId: string, origin: string = widgetShareOrigin()): string {
  return `${title}\n${widgetShareUrl(shareId, origin)}`
}

// Same shape as the mobile app's `_shareLinkRe`: the host is captured so it can
// be checked against ours, and the link must end at whitespace or the end of
// the text — a longer path is some other page.
const SHARE_LINK_RE = /https?:\/\/([^\s/]+)\/ws\/([0-9a-fA-F-]{36})(?=\s|$)/g

/**
 * The share a message carries, and its text without the link — or null.
 *
 * [hosts] are the hosts whose links count as ours (see widgetShareHosts): a
 * `/ws/<id>` on any other host is somebody else's page and stays a plain link.
 */
export function widgetShareIn(
  text: string | null | undefined,
  hosts: readonly string[]
): { shareId: string, rest: string | null } | null {
  if (!text) return null
  const allowed = new Set(hosts.map((h) => h.toLowerCase()).filter(Boolean))
  for (const match of text.matchAll(SHARE_LINK_RE)) {
    const host = match[1]!.toLowerCase()
    const shareId = match[2]!
    if (!allowed.has(host) || !isWidgetShareId(shareId)) continue
    const start = match.index ?? 0
    const rest = (text.slice(0, start) + text.slice(start + match[0].length)).trim()
    return { shareId, rest: rest || null }
  }
  return null
}

function hostOf(origin: string): string | null {
  try {
    return new URL(origin).host
  } catch {
    return null
  }
}

/**
 * The hosts a share link may point at: the canonical share origin (the one the
 * mobile app's APP_ORIGIN defaults to, and the one this app writes) and the
 * origin this page is served from (a preview deployment, localhost).
 */
export function widgetShareHosts(): string[] {
  const hosts = new Set<string>()
  const canonical = hostOf(widgetShareOrigin())
  if (canonical) hosts.add(canonical)
  // Production too when another canonical origin is configured: links written
  // by the mobile app always point there.
  const production = hostOf(CANONICAL_APP_ORIGIN)
  if (production) hosts.add(production)
  // `typeof window`, not only import.meta.client: the chat parsers also run in
  // plain node (unit tests, and any server caller), where there is no page host.
  if (import.meta.client && typeof window !== 'undefined') hosts.add(window.location.host)
  return [...hosts]
}

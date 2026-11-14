// The sitemap search engines read: the public pages, and every public thing a
// signed-out reader can open — profiles, public posts, shared dashboards.
//
// Public rooms (/r/<id>) are left out on purpose: their anonymous snapshot
// (server/api/public-room) cannot read chat_rooms on the service role today —
// 0121 grants it to `authenticated` only — so a crawler would get an error
// page. Add them here once that grant exists.
//
// A route, not a file in public/: most of it comes from the database. Without
// it /sitemap.xml fell through to the /<username> page and answered 200 with an
// empty "@sitemap.xml" profile, which Search Console rejects as HTML.
//
// It runs on the SERVICE ROLE, so the filters below are the privacy boundary,
// exactly as in server/api/public-post and public-profile: only
// `visibility = 'public'` posts that are listed in the feed (a listing-backing
// post with feed_listed=false lives on its marketplace page), and only columns
// that end up in a URL. Nothing private — a followers-only post, a widget sent
// privately (/ws/<id>) — may ever appear here: a sitemap is a list handed to
// crawlers.

import { serverSupabaseServiceRole } from '#supabase/server'
import type { Database } from '~/types/database.types'

/** Pages that exist whatever is in the database. */
export const STATIC_PATHS = ['/', '/community', '/docs', '/docs/privacy', '/docs/delete-account', '/docs/changelog']

/** Per-kind cap, well under the protocol's 50,000 URLs per file. When a kind
 *  gets near it, this becomes a sitemap index; until then one file is simpler
 *  for everyone. */
export const MAX_PER_KIND = 10_000

const USERNAME_RE = /^[a-z0-9_]{3,24}$/

export interface SitemapEntry {
  loc: string
  lastmod?: string | null
}

function xmlEscape(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;')
}

/** W3C date (what the protocol wants), or nothing for an unreadable value. */
function lastmod(value: string | null | undefined): string | null {
  if (!value) return null
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? null : date.toISOString()
}

export function renderSitemap(entries: SitemapEntry[]): string {
  const urls = entries.map((e) => {
    const mod = lastmod(e.lastmod)
    return `  <url><loc>${xmlEscape(e.loc)}</loc>${mod ? `<lastmod>${mod}</lastmod>` : ''}</url>`
  })
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">',
    ...urls,
    '</urlset>',
    ''
  ].join('\n')
}

export default defineEventHandler(async (event) => {
  const origin = getRequestURL(event).origin
  const client = serverSupabaseServiceRole<Database>(event)

  const [profiles, posts, screens, listings] = await Promise.all([
    client
      .from('profiles')
      .select('id, username, updated_at')
      .not('username', 'is', null)
      .order('updated_at', { ascending: false })
      .limit(MAX_PER_KIND),
    client
      .from('profile_posts')
      .select('id, updated_at')
      .eq('visibility', 'public')
      .eq('feed_listed', true)
      .order('updated_at', { ascending: false })
      .limit(MAX_PER_KIND),
    client
      .from('shared_screens')
      .select('profile_id, slug, updated_at')
      .order('updated_at', { ascending: false })
      .limit(MAX_PER_KIND),
    // Marketplace listings (/m/<id>, server-rendered with their docs). Only LISTED ones:
    // an unlisted listing is reachable by link and carries noindex.
    client
      .from('marketplace_assets')
      .select('id, root_id, author_id, published_at')
      .eq('unlisted', false)
      .order('published_at', { ascending: false })
      .limit(MAX_PER_KIND)
  ])

  for (const [name, res] of Object.entries({ profiles, posts, screens, listings })) {
    if (res.error) {
      console.error(`[nexow] sitemap ${name} lookup failed`, res.error)
      throw createError({ statusCode: 500, statusMessage: 'Could not build sitemap' })
    }
  }

  const usernames = new Map<string, string>()
  const entries: SitemapEntry[] = STATIC_PATHS.map((path) => ({ loc: `${origin}${path}` }))

  for (const p of profiles.data ?? []) {
    const handle = p.username?.toLowerCase()
    if (!handle || !USERNAME_RE.test(handle)) continue
    usernames.set(p.id, handle)
    entries.push({ loc: `${origin}/${handle}`, lastmod: p.updated_at })
  }
  for (const post of posts.data ?? []) {
    entries.push({ loc: `${origin}/p/${post.id}`, lastmod: post.updated_at })
  }
  // One URL per listing: the newest version of each lineage per author — what the catalogue
  // shows (browse_marketplace_assets' `latest`). Rows arrive newest first.
  const seenListings = new Set<string>()
  for (const l of listings.data ?? []) {
    const key = `${l.root_id}:${l.author_id}`
    if (seenListings.has(key)) continue
    seenListings.add(key)
    entries.push({ loc: `${origin}/m/${l.id}`, lastmod: l.published_at })
  }
  for (const screen of screens.data ?? []) {
    // A dashboard whose owner has no handle has no public page.
    const handle = usernames.get(screen.profile_id)
    if (!handle || !screen.slug) continue
    entries.push({
      loc: `${origin}/${handle}/d/${encodeURIComponent(screen.slug)}`,
      lastmod: screen.updated_at
    })
  }

  setHeader(event, 'content-type', 'application/xml; charset=utf-8')
  // Crawlers come a few times a day; an hour keeps the database out of it.
  setHeader(event, 'cache-control', 'public, max-age=3600')
  return renderSitemap(entries)
})

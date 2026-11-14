// A marketplace listing, as the server-rendered listing page (/m/<id>) shows it to anyone —
// a search engine included. Read through the caller's own session (marketplace_asset_detail
// is anon-callable and applies the paywall itself), so an owner's page and a stranger's page
// come from the same function, and a priced widget nobody here bought arrives as its pitch:
// title, description, picture, and its docs (0204) — never its code.
//
// The docs are trimmed to the pages and the pictures they embed (docsOnlyTree): the page
// only renders those, and a free widget's modules have no business in its HTML.

import { serverSupabaseClient } from '#supabase/server'
import type { Database } from '~/types/database.types'
import { docsOnlyTree, publishedDocsTree } from '~/widgets/docsPublic'
import type { WidgetFile } from '~/widgets/files'

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/

export interface PublicListing {
  assetId: string
  kind: string
  title: string
  description: string
  category: string
  tags: string[]
  authorUsername: string
  authorDisplayName: string | null
  authorAvatarUrl: string | null
  publishedAt: string
  priceUsdc: number
  installCount: number
  unlisted: boolean
  /** An https picture for og:image (the gallery's first image, else none). */
  image: string | null
  /** The widget's docs: pages + the pointers of what they embed. */
  docs: WidgetFile[] | null
}

function httpsImage(media: unknown): string | null {
  if (!Array.isArray(media)) return null
  for (const m of media) {
    const item = m as { type?: unknown; url?: unknown }
    if (item?.type === 'image' && typeof item.url === 'string' && item.url.startsWith('https://')) return item.url
  }
  return null
}

export default defineEventHandler(async (event): Promise<{ listing: PublicListing | null }> => {
  const id = String(getRouterParam(event, 'id') ?? '').trim().toLowerCase()
  if (!UUID_RE.test(id)) throw createError({ statusCode: 404, statusMessage: 'Listing not found' })

  const client = await serverSupabaseClient<Database>(event)
  const { data, error } = await client.rpc('marketplace_asset_detail', { p_asset_id: id })
  if (error) {
    console.error('[nexow] public listing lookup failed', error.message)
    throw createError({ statusCode: 500, statusMessage: 'Could not load listing' })
  }
  const row = Array.isArray(data) ? data[0] : null
  if (!row) return { listing: null }

  const tags = Array.isArray(row.tags) ? (row.tags as unknown[]).filter((x): x is string => typeof x === 'string') : []
  return {
    listing: {
      assetId: row.asset_id,
      kind: row.kind,
      title: row.title ?? '',
      description: row.description ?? '',
      category: row.category ?? '',
      tags,
      authorUsername: row.author_username ?? '',
      authorDisplayName: row.author_display_name ?? null,
      authorAvatarUrl: row.author_avatar_url ?? null,
      publishedAt: row.published_at,
      priceUsdc: Number(row.price_usdc ?? 0),
      installCount: row.install_count ?? 0,
      unlisted: row.unlisted === true,
      image: httpsImage(row.media),
      docs: row.kind === 'widget' ? docsOnlyTree(publishedDocsTree(row.preview)) : null
    }
  }
})

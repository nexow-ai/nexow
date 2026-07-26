// Reading the marketplace: browse the catalogue, fetch one asset's runnable payload
// (the install path), and load a lineage's history.
//
// The catalogue deliberately never ships code for screens/workspaces — browse returns
// a PREVIEW (layout wireframe + counts). Code arrives only when someone installs, via
// marketplace_asset_install, which is also what counts the download.

import type { Database } from '~/types/database.types'
import type { AssetHistoryNode, AssetInstallResult, AssetKind } from '~/marketplace/assetTypes'
import { parseInstallResult } from '~/marketplace/assetTypes'

/** A catalogue row, flattened (deep Database index types blow up template inference). */
export interface CatalogueAsset {
  assetId: string
  kind: AssetKind
  rootId: string
  parentId: string | null
  version: number
  title: string
  description: string
  category: string
  tags: unknown
  connectors: unknown
  installCount: number
  publishedAt: string
  authorId: string | null
  authorUsername: string | null
  authorDisplayName: string | null
  authorAvatarUrl: string | null
  originAuthorUsername: string
  isRemake: boolean
  lineageSize: number
  preview: unknown
  postId: string | null
}

export interface BrowseOptions {
  kind?: AssetKind | null
  query?: string | null
  category?: string | null
  connector?: string | null
  sort?: 'installs' | 'recent'
  limit?: number
  offset?: number
}

export function useMarketplaceAssets() {
  const supabase = useSupabaseClient<Database>()

  async function browse(options: BrowseOptions): Promise<CatalogueAsset[]> {
    const { data, error } = await supabase.rpc('browse_marketplace_assets', {
      p_kind: options.kind ?? null,
      p_query: options.query?.trim() || null,
      p_category: options.category ?? null,
      p_connector: options.connector ?? null,
      p_sort: options.sort ?? 'installs',
      p_limit: options.limit ?? 24,
      p_offset: options.offset ?? 0
    })
    if (error || !data) return []
    return data.map((row) => ({
      assetId: row.asset_id,
      kind: row.kind as AssetKind,
      rootId: row.root_id,
      parentId: row.parent_id,
      version: row.version,
      title: row.title,
      description: row.description,
      category: row.category,
      tags: row.tags,
      connectors: row.connectors,
      installCount: row.install_count,
      publishedAt: row.published_at,
      authorId: row.author_id,
      authorUsername: row.author_username,
      authorDisplayName: row.author_display_name,
      authorAvatarUrl: row.author_avatar_url,
      originAuthorUsername: row.origin_author_username,
      isRemake: row.is_remake,
      lineageSize: row.lineage_size,
      preview: row.preview,
      postId: row.post_id
    }))
  }

  /** Venue facets for the connector filter, scoped to one kind. */
  async function connectors(kind?: AssetKind | null): Promise<{ connector: string; n: number }[]> {
    const { data, error } = await supabase.rpc('browse_marketplace_connectors', { p_kind: kind ?? null })
    return error || !data ? [] : data
  }

  /** Pull the runnable payload + stamps (and count the install). */
  async function fetchForInstall(assetId: string): Promise<AssetInstallResult | null> {
    const { data, error } = await supabase.rpc('marketplace_asset_install', { p_asset_id: assetId })
    if (error) return null
    return parseInstallResult(data)
  }

  /** Every version sharing this asset's lineage, oldest first. */
  async function history(assetId: string): Promise<AssetHistoryNode[]> {
    const { data, error } = await supabase.rpc('marketplace_asset_history', { p_asset_id: assetId })
    if (error || !data) return []
    return data.map((row) => ({
      assetId: row.asset_id,
      parentId: row.parent_id,
      rootId: row.root_id,
      kind: row.kind as AssetKind,
      version: row.version,
      title: row.title,
      authorId: row.author_id,
      authorUsername: row.author_username,
      authorDisplayName: row.author_display_name,
      authorAvatarUrl: row.author_avatar_url,
      installCount: row.install_count,
      unlisted: row.unlisted,
      publishedAt: row.published_at
    }))
  }

  return { browse, connectors, fetchForInstall, history }
}

// Reading the marketplace: browse the catalogue, fetch one asset's runnable payload
// (the install path), and load a lineage's history.
//
// The catalogue deliberately never ships code for screens/workspaces — browse returns
// a PREVIEW (layout wireframe + counts). Code arrives only when someone installs, via
// marketplace_asset_install, which is also what counts the download.

import type { Database } from '~/types/database.types'
import type {
  AssetHistoryNode,
  AssetInstallResult,
  AssetKind,
  PaymentRequired
} from '~/marketplace/assetTypes'
import { parseInstallResult, parsePaymentRequired } from '~/marketplace/assetTypes'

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
  /** 0 for a free listing; otherwise what installing it costs in USDC. */
  priceUsdc: number
  /** The Solana address a purchase pays. Empty on free listings. */
  sellerWallet: string
  /** The viewer may install it: free, theirs, or already bought. */
  owned: boolean
}

export interface BrowseOptions {
  kind?: AssetKind | null
  query?: string | null
  category?: string | null
  connector?: string | null
  sort?: 'installs' | 'recent'
  limit?: number
  offset?: number
  /** 'free' / 'paid' narrow the catalogue to one side of the price line. */
  price?: 'free' | 'paid' | null
}

/** One of the caller's own listings, with what it has earned. */
export interface MyListing {
  assetId: string
  kind: AssetKind
  rootId: string
  version: number
  title: string
  category: string
  priceUsdc: number
  sellerWallet: string
  installCount: number
  unlisted: boolean
  publishedAt: string
  salesCount: number
  earnedUsdc: number
}

/** One of the caller's purchases. */
export interface MyPurchase {
  orderId: string
  assetId: string
  rootId: string
  kind: AssetKind
  title: string
  amountUsdc: number
  status: string
  txSignature: string | null
  sellerName: string
  createdAt: string
  paidAt: string | null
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
      p_offset: options.offset ?? 0,
      p_price: options.price ?? null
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
      postId: row.post_id,
      priceUsdc: Number(row.price_usdc ?? 0),
      sellerWallet: row.seller_wallet ?? '',
      owned: row.owned !== false
    }))
  }

  /** Venue facets for the connector filter, scoped to one kind. */
  async function connectors(kind?: AssetKind | null): Promise<{ connector: string; n: number }[]> {
    const { data, error } = await supabase.rpc('browse_marketplace_connectors', { p_kind: kind ?? null })
    return error || !data ? [] : data
  }

  /** Pull the runnable payload + stamps (and count the install). A PRICED asset the
   *  caller hasn't bought comes back as the paywall answer instead — see
   *  `fetchForInstallOrPrice` when the caller wants to tell the two apart. */
  async function fetchForInstall(assetId: string): Promise<AssetInstallResult | null> {
    const { data, error } = await supabase.rpc('marketplace_asset_install', { p_asset_id: assetId })
    if (error) return null
    return parseInstallResult(data)
  }

  /** The same call, keeping the paywall answer instead of collapsing it to null —
   *  what the catalogue uses to open checkout rather than show a failure. */
  async function fetchForInstallOrPrice(
    assetId: string
  ): Promise<{ result?: AssetInstallResult; payment?: PaymentRequired }> {
    const { data, error } = await supabase.rpc('marketplace_asset_install', { p_asset_id: assetId })
    if (error) return {}
    const payment = parsePaymentRequired(data)
    if (payment) return { payment }
    const result = parseInstallResult(data)
    return result ? { result } : {}
  }

  /** Everything the caller has published, with sales and earnings per listing. */
  async function myListings(): Promise<MyListing[]> {
    const { data, error } = await supabase.rpc('marketplace_my_listings')
    if (error || !data) return []
    return data.map((row) => ({
      assetId: row.asset_id,
      kind: row.kind as AssetKind,
      rootId: row.root_id,
      version: row.version,
      title: row.title,
      category: row.category,
      priceUsdc: Number(row.price_usdc ?? 0),
      sellerWallet: row.seller_wallet ?? '',
      installCount: row.install_count,
      unlisted: row.unlisted,
      publishedAt: row.published_at,
      salesCount: Number(row.sales_count ?? 0),
      earnedUsdc: Number(row.earned_usdc ?? 0)
    }))
  }

  /** Everything the caller has bought (settled and still-open orders). */
  async function myPurchases(): Promise<MyPurchase[]> {
    const { data, error } = await supabase.rpc('marketplace_my_purchases')
    if (error || !data) return []
    return data.map((row) => ({
      orderId: row.order_id,
      assetId: row.asset_id,
      rootId: row.root_id,
      kind: row.kind as AssetKind,
      title: row.title,
      amountUsdc: Number(row.amount_usdc ?? 0),
      status: row.status,
      txSignature: row.tx_signature,
      sellerName: row.seller_name,
      createdAt: row.created_at,
      paidAt: row.paid_at
    }))
  }

  /**
   * Reprice (or repoint) one of the caller's own listings. Only these two columns
   * are mutable — the freeze trigger rejects any attempt to rewrite what the asset
   * IS, and RLS confines the update to rows the caller authored.
   */
  async function updateListing(
    assetId: string,
    patch: { priceUsdc?: number; sellerWallet?: string; unlisted?: boolean }
  ): Promise<boolean> {
    const update: Database['public']['Tables']['marketplace_assets']['Update'] = {
      ...(patch.priceUsdc !== undefined ? { price_usdc: patch.priceUsdc } : {}),
      ...(patch.sellerWallet !== undefined ? { seller_wallet: patch.sellerWallet } : {}),
      ...(patch.unlisted !== undefined ? { unlisted: patch.unlisted } : {})
    }
    if (!Object.keys(update).length) return true
    const { error } = await supabase.from('marketplace_assets').update(update).eq('id', assetId)
    return !error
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

  return {
    browse,
    connectors,
    fetchForInstall,
    fetchForInstallOrPrice,
    history,
    myListings,
    myPurchases,
    updateListing
  }
}

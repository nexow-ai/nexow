// Reading the marketplace: browse the catalogue, fetch one asset's runnable payload
// (the install path), and load a lineage's history.
//
// The catalogue deliberately never ships code for screens/workspaces — browse returns
// a PREVIEW (layout wireframe + counts). Code arrives only when someone installs, via
// marketplace_asset_install, which is also what counts the download.

import type { Database, Json } from '~/types/database.types'
import type {
  AssetHistoryNode,
  AssetInstallResult,
  AssetKind,
  AssetMedia,
  PaymentRequired
} from '~/marketplace/assetTypes'
import { parseAssetMedia, parseInstallResult, parsePaymentRequired } from '~/marketplace/assetTypes'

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
  /** The author's own words for what it is inside its category ("options flow"). */
  subcategory: string
  tags: unknown
  connectors: unknown
  installCount: number
  /** People who opened the listing (0103). Interest and adoption are different
   *  signals; a card that showed only the second said nothing about the first. */
  viewCount: number
  /** Listings that forked this one's lineage — "others built on this". */
  forkCount: number
  /** Likes and comments on the listing's backing post: the same social layer the
   *  community sees, summarised on the card. */
  likeCount: number
  commentCount: number
  publishedAt: string
  authorId: string | null
  authorUsername: string | null
  authorDisplayName: string | null
  authorAvatarUrl: string | null
  originAuthorUsername: string
  isRemake: boolean
  lineageSize: number
  /** The widget lineage this listing publishes, when it has one. Cards key their
   *  live fork counter on it. */
  lineageId: string | null
  preview: unknown
  postId: string | null
  /** 0 for a free listing; otherwise what installing it costs in USDC. */
  priceUsdc: number
  /** The Solana address a purchase pays. Empty on free listings. */
  sellerWallet: string
  /** The viewer may install it: free, theirs, or already bought. */
  owned: boolean
  /** The gallery's FIRST item, which is all a card draws. The rest arrives with
   *  the listing page. */
  cover: AssetMedia | null
}

/** One listing as its own page (`/?market=<asset-id>`): everything a card shows,
 *  plus the gallery, the author's blurb, and whether this version is still listed. */
export interface AssetDetail extends CatalogueAsset {
  media: AssetMedia[]
  authorAbout: string
  /** The author retracted THIS version. It still opens — somebody's link points at
   *  it, and they may already own it — but the page says so. */
  unlisted: boolean
  /** The lineage this one forked off, when the payload records a fork edge (the
   *  lineage it publishes, `lineageId`, comes with every catalogue row). */
  forkedFromLineageId: string | null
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
  /** What the seller actually received — the sale price minus any royalty this
   *  listing owed upstream. */
  earnedUsdc: number
  /** The cut this listing takes from other people's remakes of it (basis points).
   *  Frozen at publication. */
  royaltyBps: number
}

/** One settled royalty payment to the caller, from a sale of someone else's remake. */
export interface RoyaltyReceipt {
  orderId: string
  assetId: string
  title: string
  kind: AssetKind
  /** What the caller received from that sale. */
  amountUsdc: number
  /** The rate it was collected at (basis points). */
  bps: number
  /** How far up the lineage the caller sat from the listing that sold: 1 = its parent. */
  depth: number
  /** Who sold it. */
  sellerUsername: string
  paidAt: string | null
  txSignature: string | null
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
      subcategory: row.subcategory ?? '',
      tags: row.tags,
      connectors: row.connectors,
      installCount: row.install_count,
      viewCount: row.view_count ?? 0,
      forkCount: row.fork_count ?? 0,
      likeCount: row.like_count ?? 0,
      commentCount: row.comment_count ?? 0,
      publishedAt: row.published_at,
      authorId: row.author_id,
      authorUsername: row.author_username,
      authorDisplayName: row.author_display_name,
      authorAvatarUrl: row.author_avatar_url,
      originAuthorUsername: row.origin_author_username,
      isRemake: row.is_remake,
      lineageSize: row.lineage_size,
      lineageId: row.lineage_id ?? null,
      preview: row.preview,
      postId: row.post_id,
      priceUsdc: Number(row.price_usdc ?? 0),
      sellerWallet: row.seller_wallet ?? '',
      owned: row.owned !== false,
      // The cover comes back as the raw first gallery entry — reuse the array
      // parser so one bad URL is dropped here exactly as it would be on the page.
      cover: parseAssetMedia([row.cover])[0] ?? null
    }))
  }

  /**
   * One listing, by id — what `/?market=<asset-id>` renders.
   *
   * Public: no session required, because a link posted anywhere has to open for a
   * stranger, and the page's whole job is to convince one. The paywall is the
   * server's, not the page's: a priced asset the caller hasn't bought comes back
   * with a locked preview and `owned: false`.
   */
  async function detail(assetId: string): Promise<AssetDetail | null> {
    const { data, error } = await supabase.rpc('marketplace_asset_detail', { p_asset_id: assetId })
    if (error || !data) return null
    const row = Array.isArray(data) ? data[0] : null
    if (!row) return null
    return {
      assetId: row.asset_id,
      kind: row.kind as AssetKind,
      rootId: row.root_id,
      parentId: row.parent_id,
      version: row.version,
      title: row.title,
      description: row.description,
      category: row.category,
      subcategory: row.subcategory ?? '',
      tags: row.tags,
      connectors: row.connectors,
      media: parseAssetMedia(row.media),
      installCount: row.install_count,
      viewCount: row.view_count ?? 0,
      forkCount: row.fork_count ?? 0,
      // The detail RPC answers about the listing, not its backing post — the page
      // renders the real comment thread rather than a count, so these stay at zero.
      likeCount: 0,
      commentCount: 0,
      publishedAt: row.published_at,
      unlisted: row.unlisted === true,
      authorId: row.author_id,
      authorUsername: row.author_username,
      authorDisplayName: row.author_display_name,
      authorAvatarUrl: row.author_avatar_url,
      authorAbout: row.author_about ?? '',
      originAuthorUsername: row.origin_author_username,
      isRemake: row.is_remake,
      lineageSize: row.lineage_size,
      lineageId: row.lineage_id ?? null,
      forkedFromLineageId: row.forked_from_lineage_id ?? null,
      preview: row.preview,
      postId: row.post_id,
      priceUsdc: Number(row.price_usdc ?? 0),
      sellerWallet: row.seller_wallet ?? '',
      owned: row.owned !== false,
      cover: parseAssetMedia(row.media)[0] ?? null
    }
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
    if (error) throw error
    return (data ?? []).map((row) => ({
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
      earnedUsdc: Number(row.earned_usdc ?? 0),
      royaltyBps: Number(row.royalty_bps ?? 0)
    }))
  }

  /** Everything the caller has bought (settled and still-open orders). */
  async function myPurchases(): Promise<MyPurchase[]> {
    const { data, error } = await supabase.rpc('marketplace_my_purchases')
    if (error) throw error
    return (data ?? []).map((row) => ({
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
   * Settled ROYALTY income: what other people's remakes of the caller's work have
   * paid them. Separate from `myListings` because it is not income from a listing the
   * caller owns — it arrives from sales of somebody else's.
   *
   * The total comes from its own RPC rather than from summing the rows: the list is
   * capped at 200, and a total summed from a capped list is a total that quietly
   * becomes wrong for exactly the authors it matters most to.
   */
  async function myRoyalties(): Promise<{ rows: RoyaltyReceipt[]; total: number }> {
    const [list, total] = await Promise.all([
      supabase.rpc('marketplace_royalties_earned'),
      supabase.rpc('marketplace_royalties_total')
    ])
    if (list.error) throw list.error
    if (total.error) throw total.error
    const rows = (list.data ?? []).map((row) => ({
      orderId: row.order_id,
      assetId: row.asset_id,
      title: row.title,
      kind: row.kind as AssetKind,
      amountUsdc: Number(row.amount_usdc ?? 0),
      bps: Number(row.bps ?? 0),
      depth: Number(row.depth ?? 0),
      sellerUsername: row.seller_username ?? '',
      paidAt: row.paid_at,
      txSignature: row.tx_signature
    }))
    return { rows, total: Number(total.data ?? 0) }
  }

  /**
   * Reprice, repoint, retract or re-dress one of the caller's own listings. Only
   * these columns are mutable — the freeze trigger rejects any attempt to rewrite
   * what the asset IS, and RLS confines the update to rows the caller authored.
   * Media and subcategory are on this side of the line for the same reason price
   * is: they describe how the listing is PRESENTED, and adding a screenshot to last
   * month's work should not require republishing its code.
   */
  async function updateListing(
    assetId: string,
    patch: {
      priceUsdc?: number
      sellerWallet?: string
      unlisted?: boolean
      media?: AssetMedia[]
      subcategory?: string
    }
  ): Promise<boolean> {
    const update: Database['public']['Tables']['marketplace_assets']['Update'] = {
      ...(patch.priceUsdc !== undefined ? { price_usdc: patch.priceUsdc } : {}),
      ...(patch.sellerWallet !== undefined ? { seller_wallet: patch.sellerWallet } : {}),
      ...(patch.unlisted !== undefined ? { unlisted: patch.unlisted } : {}),
      ...(patch.media !== undefined ? { media: patch.media as unknown as Json } : {}),
      ...(patch.subcategory !== undefined ? { subcategory: patch.subcategory.slice(0, 40) } : {})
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
    detail,
    fetchForInstall,
    fetchForInstallOrPrice,
    history,
    myListings,
    myPurchases,
    myRoyalties,
    updateListing
  }
}

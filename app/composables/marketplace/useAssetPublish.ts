// Publishing an asset (widget / screen / workspace) to the marketplace.
//
// Everything goes through publish_marketplace_asset, which is the ONLY writer of the
// lineage table: it stamps the author (from auth.uid(), never from the client), the
// server-clock timestamp, and the version/root derived from the parent. Passing the
// parent — the asset id an installed copy was stamped with — is what turns "someone
// edited my dashboard and shared it" into a chain instead of an unrelated upload.
//
// The RPC also writes the announcement post when the author shares to the feed, so a
// publish is one round trip and can't half-succeed into an orphan post.

import type { Database, Json } from '~/types/database.types'
import { collectAssetPointers } from '~/widgets/assets'
import { publishAssetCopies } from '~/widgets/assetStore'
import type { AssetKind, AssetMedia, AssetOrigin, AssetPayload } from '~/marketplace/assetTypes'
import type { ScreenPayload } from '~/marketplace/assetTypes'
import { payloadConnectors } from '~/marketplace/capture'
import { scanWidgetCode } from '~/connections/scanWidgetCode'
import { getVenue } from '~/connections/connectionCatalog'
import { PROVIDERS } from '~/connections'
import { MAX_ROYALTY_BPS } from '~/marketplace/usdc'
import type { FeedEndpointDraft } from '~/widgets/dataFeedPublish'

export interface PublishInput {
  kind: AssetKind
  payload: AssetPayload
  description?: string
  category?: string
  tags?: string[]
  connectors?: string[]
  /** The installed version this is a remake/update of (from the local origin stamp). */
  parentAssetId?: string | null
  /** The community post this copy was imported from, when it came from the feed and
   *  no marketplace asset exists (see AssetOrigin.sourcePostId). The server verifies
   *  the post and credits its author as origin; ignored when parentAssetId is set. */
  sourcePostId?: string | null
  /** Post body, when also sharing to the community feed. */
  body?: string
  /** List on the Marketplace shelf. Defaults to true; false creates an unlisted asset. */
  listInMarketplace?: boolean
  shareToFeed?: boolean
  /** Audience for the feed announcement post. Defaults to public. */
  feedVisibility?: 'public' | 'followers' | 'friends' | 'private'
  /** 0 (the default) lists it free; anything above needs a payout wallet. */
  priceUsdc?: number
  /** The Solana address buyers pay. Snapshotted onto the listing, and remembered on
   *  the author's profile so the next share dialog prefills it. */
  sellerWallet?: string | null
  /** Screenshots / demo clips for the listing page. URLs only — the server refuses
   *  anything that isn't https. */
  media?: AssetMedia[]
  /** Free text under the category: what this IS, in the author's words. */
  subcategory?: string
  /**
   * Basis points (0-3000, i.e. up to 30%) this author collects on sales of listings
   * DESCENDED from this one — someone else's remake, not their own sales.
   *
   * Frozen at publication: an author who could raise it after somebody forked them
   * would be rewriting a deal already struck. Clamped server-side too, so a client bug
   * cannot list a 45% claim.
   */
  royaltyBps?: number
  /**
   * Publish the widget's keyed reads as audience-scoped GET endpoints under the
   * author's profile (migration 0132), so viewers without their own connection can
   * still run it. Omitted = no feed, which is the default and what every publish
   * before this feature meant.
   *
   * Sent as a SECOND rpc rather than an 18th parameter on publish_marketplace_asset:
   * adding a parameter there means dropping and re-creating the function to avoid a
   * PostgREST overload (see the 0124 header), and this is orthogonal to the listing.
   */
  dataFeed?: {
    lineageId: string
    audience: 'everyone' | 'followers' | 'friends' | 'friend_tag'
    audienceTag?: string | null
    ttlSeconds: number
    endpoints: FeedEndpointDraft[]
  }
}

/** Asset kinds the marketplace no longer accepts NEW listings for. The CHECK and
 *  the sanitizers keep the existing rows valid; only the writer refuses. */
export const LEGACY_PUBLISH_KINDS: readonly AssetKind[] = ['bot', 'agent']

export function isLegacyPublishKind(kind: AssetKind): boolean {
  return LEGACY_PUBLISH_KINDS.includes(kind)
}

export interface PublishResult {
  assetId: string
  postId: string | null
  version: number
  rootId: string
  publishedAt: string
}

/** Venue ids a widget's code references, for the catalogue's connector facets.
 *  Static scan only — used where no runtime instance exists to ask (library
 *  entries, screen payloads). */
export function detectWidgetConnectors(code: string): string[] {
  return scanWidgetCode(code).venueIds.filter((id) => !!PROVIDERS[id] || !!getVenue(id))
}

/** Venue ids a screen/workspace payload references, per detectWidgetConnectors. */
export function detectPayloadConnectors(screens: ScreenPayload[]): string[] {
  return payloadConnectors(screens, detectWidgetConnectors)
}

export function useAssetPublish() {
  const supabase = useSupabaseClient<Database>()
  const { userId } = useAuth()
  const publishing = ref(false)

  /** Publish. Returns the stamps on success, or an i18n error key. */
  async function publish(input: PublishInput): Promise<{ result?: PublishResult; error?: string }> {
    if (!userId.value) return { error: 'notSignedIn' }
    // Publishing frozen for the legacy kinds (plan Part M5): bots and agents are
    // widget apps now, and a NEW bot listing would be an artifact nobody can run
    // — the panels are gone. Existing listings stay on the shelf (installing one
    // yields a converted widget); the converted widget is what gets published.
    if (isLegacyPublishKind(input.kind)) return { error: 'legacyKind' }
    publishing.value = true
    try {
      // The widget's own files (images, PDFs, … — ~/widgets/assets) go public WITH its
      // code, or a buyer would get pointers to bytes only the author can read.
      await publishAssetCopies(collectAssetPointers(input.payload)).catch(() => 0)
      const { data, error } = await supabase.rpc('publish_marketplace_asset', {
        p_kind: input.kind,
        p_payload: input.payload as unknown as Json,
        p_description: (input.description ?? '').trim(),
        p_category: (input.category ?? 'other').trim() || 'other',
        p_tags: (input.tags ?? []) as unknown as Json,
        p_connectors: (input.connectors ?? []) as unknown as Json,
        p_parent_id: input.parentAssetId ?? null,
        p_source_post_id: input.sourcePostId ?? null,
        p_body: input.body?.trim() ? input.body.trim() : null,
        p_share_to_feed: input.shareToFeed !== false,
        p_list_in_marketplace: input.listInMarketplace !== false,
        p_visibility: input.feedVisibility ?? 'public',
        p_price_usdc: Math.max(0, Number(input.priceUsdc ?? 0)),
        p_seller_wallet: input.sellerWallet?.trim() || null,
        p_media: (input.media ?? []) as unknown as Json,
        p_subcategory: (input.subcategory ?? '').trim(),
        p_royalty_bps: Math.max(0, Math.min(MAX_ROYALTY_BPS, Math.round(input.royaltyBps ?? 0)))
      })
      if (error) {
        // The one rejection worth naming: a price with nowhere to send the money.
        return { error: /payout wallet/i.test(error.message ?? '') ? 'noWallet' : 'failed' }
      }
      const row = Array.isArray(data) ? data[0] : null
      if (!row) return { error: 'failed' }

      // The listing is published and must stand even if the feed does not: a failed
      // data feed is a widget that asks viewers to connect their own venue — the
      // status quo — not a failed publish. Report it, don't unwind.
      if (input.dataFeed?.endpoints.length) {
        const feed = input.dataFeed
        const { error: feedError } = await supabase.rpc('publish_widget_data_feed' as never, {
          p_lineage: feed.lineageId,
          p_asset_id: row.asset_id,
          p_audience: feed.audience,
          p_tag: feed.audienceTag ?? null,
          p_ttl_seconds: feed.ttlSeconds,
          p_endpoints: feed.endpoints.map((e) => ({
            slug: e.slug,
            method: e.method,
            venueId: e.venueId,
            connectionId: e.connectionId,
            paramEnum: e.paramEnum,
            opaque: e.opaque
          })) as unknown as Json
        } as never)
        if (feedError) console.warn('[nexow] widget published, data feed did not', feedError)
      }

      return {
        result: {
          assetId: row.asset_id,
          postId: row.post_id,
          version: row.version,
          rootId: row.root_id,
          publishedAt: row.published_at
        }
      }
    } catch {
      return { error: 'failed' }
    } finally {
      publishing.value = false
    }
  }

  /**
   * The provenance stamp to write back onto the local entry after publishing, so the
   * NEXT publish of that entry descends from this version instead of forking a new
   * lineage. `previous` carries the original creator's name down the chain.
   */
  function originFromPublish(
    kind: AssetKind,
    result: PublishResult,
    username: string,
    previous?: AssetOrigin
  ): AssetOrigin {
    return {
      kind,
      assetId: result.assetId,
      rootId: result.rootId,
      version: result.version,
      authorId: userId.value,
      authorUsername: username,
      originAuthorUsername: previous?.originAuthorUsername || username,
      publishedAt: result.publishedAt,
      installedAt: Date.now(),
      ...(result.postId
        ? { postId: result.postId }
        : previous?.postId
          ? { postId: previous.postId }
          : {}),
      ...(previous?.sourcePostId ? { sourcePostId: previous.sourcePostId } : {}),
      ...(previous?.compiled ? { compiled: true } : {})
    }
  }

  return { publish, publishing, originFromPublish }
}

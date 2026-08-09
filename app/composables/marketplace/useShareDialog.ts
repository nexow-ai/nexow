// The bits every "Share this" surface needs, in one place.
//
// Six different panels can open the share dialog (library widgets, screens,
// workspaces, bots, agents, themes). Without this they would each re-implement the
// sign-in gate, the "is this my own asset or someone else's" test and the payout
// address lookup — and drift. There is exactly one right answer to each, so it
// lives here and every surface asks for it.

import type { AssetMedia, AssetOrigin } from '~/marketplace/assetTypes'
import type { WidgetPublishScope } from '~/types/profileFeed'
import type { PostVisibility } from '~/utils/community/postVisibility'
import type { FeedEndpointDraft } from '~/widgets/dataFeedPublish'

/** What the share dialog emits — the same shape whatever is being shared. */
export interface ShareMeta {
  description: string
  category: string
  /** Free text under the category — what this is, in the author's words. */
  subcategory: string
  tags: string[]
  body: string
  /** List it on the Marketplace shelf. Off → unlisted; still installable from a feed post. */
  listInMarketplace: boolean
  shareToFeed: boolean
  /** Audience for the feed announcement when shareToFeed is on. */
  feedVisibility: PostVisibility
  /** 0 lists it free. */
  priceUsdc: number
  /** Empty on a free listing. */
  sellerWallet: string
  /** Screenshots / demo clips shown on the listing page. */
  media: AssetMedia[]
  /**
   * How much of a widget travels: the head alone or every version, and whether the
   * conversation goes with it. Meaningless for the other kinds, which have no
   * version rail and no thread — they get the default and ignore it.
   */
  scope: WidgetPublishScope
  /**
   * Publish the widget's keyed reads as GET endpoints under the author's profile,
   * so a viewer without their own connection can still run it. Absent = no feed,
   * which is the default and what every publish before this feature meant.
   */
  dataFeed?: {
    audience: 'everyone' | 'followers' | 'friends'
    ttlSeconds: number
    endpoints: FeedEndpointDraft[]
  }
  /**
   * Basis points (0-3000) this author collects when someone SELLS a remake of this.
   *
   * Applies to every kind, not just widgets: a bot, an agent or a theme can be
   * installed, changed and resold exactly as a widget can, and the person whose work
   * it was built on has the same claim either way.
   */
  royaltyBps: number
}

export function useShareDialog() {
  const { userId, profile, isAuthenticated, marketplaceIdentity } = useAuth()
  const { openAuth } = useAuthModal()

  /** The payout address a previous paid listing used, to prefill the dialog. Comes
   *  from the identity RPC rather than the profile row: those columns are private
   *  at the database level since 0138. */
  const savedWallet = computed(() => marketplaceIdentity.value.payoutWallet)

  /**
   * Gate a share on being signed in. Returns false (and opens the auth modal) when
   * the viewer isn't — claims can lag the live session by a beat, so only a truly
   * signed-out viewer gets prompted.
   */
  function requireAccount(): boolean {
    if (userId.value) return true
    if (!isAuthenticated.value) openAuth('email')
    return false
  }

  /** True when this copy's parent version is the viewer's own — an update rather
   *  than a remake of someone else's work. */
  function originIsMine(origin: AssetOrigin | null | undefined): boolean {
    return !!origin && !!userId.value && origin.authorId === userId.value
  }

  return { savedWallet, requireAccount, originIsMine, username: computed(() => profile.value?.username ?? '') }
}

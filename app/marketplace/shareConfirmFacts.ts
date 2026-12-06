// The review step of the share dialog (ShareAssetModal): the handful of facts about a
// publication that cannot be undone, as the bullet list the confirm screen shows.
import type { ShareMeta } from '~/composables/marketplace/useShareDialog'
import type { AssetOrigin } from '~/marketplace/assetTypes'
import { bpsToPercent, formatUsdc, shortAddress } from '~/marketplace/usdc'

export interface ShareConfirmFact { icon: string; text: string; warn?: boolean }

export function shareConfirmFacts(input: {
  draft: ShareMeta
  /** The kind carries versions and a thread (a widget). */
  canChooseScope: boolean
  publishedVersions: number
  chatTotal: number
  dataFeedVenues: string[]
  /** The data feed's refresh interval, as its picker labels it. */
  dataFeedEvery: string
  origin?: AssetOrigin | null
  originIsMine?: boolean
  t: (key: string, params?: Record<string, unknown>) => string
}): ShareConfirmFact[] {
  const { draft, canChooseScope, publishedVersions, chatTotal, dataFeedVenues, dataFeedEvery, origin, originIsMine, t } = input
  const facts: ShareConfirmFact[] = []
  if (draft.listInMarketplace) {
    facts.push({ icon: 'i-lucide-store', text: t('marketplace.publish.confirm.listed') })
  }
  // What of the author's own work is in the box. Said on the confirm screen because
  // both of these are irreversible disclosures: a published version can be unlisted
  // but never unsaid, and a conversation is the author's own words.
  if (canChooseScope) {
    facts.push(draft.scope.compiled
      ? { icon: 'i-lucide-package', text: t('marketplace.publish.confirm.compiled') }
      : {
          icon: draft.scope.versions === 'all' ? 'i-lucide-git-commit-horizontal' : 'i-lucide-file-code',
          text: draft.scope.versions === 'all'
            ? t('marketplace.publish.confirm.versionsAll', { n: publishedVersions })
            : t('marketplace.publish.confirm.versionsLatest')
        })
    if (draft.scope.chat) {
      facts.push({
        icon: 'i-lucide-messages-square',
        text: t('marketplace.publish.confirm.chat', { n: chatTotal }),
        warn: true
      })
    }
  }
  // Price is a marketplace fact. A feed-only share (website widget, or the shelf
  // switched off) has nothing to cost, so this bullet stays off with the section.
  if (draft.listInMarketplace) {
    facts.push({
      icon: draft.priceUsdc > 0 ? 'i-lucide-coins' : 'i-lucide-gift',
      text: draft.priceUsdc > 0
        ? t('marketplace.publish.confirm.price', {
            price: formatUsdc(draft.priceUsdc),
            address: shortAddress(draft.sellerWallet)
          })
        : t('marketplace.publish.confirm.free')
    })
  }
  facts.push({ icon: 'i-lucide-git-branch', text: t('marketplace.publish.confirm.permanent') })
  // Publishing data from the author's own credential is the most consequential
  // thing this dialog can do, so it is stated in full: who can read it, from which
  // venue, and how often it costs them an upstream call.
  if (draft.dataFeed) {
    facts.push({
      icon: 'i-lucide-radio',
      text: t('marketplace.publish.confirm.dataFeed', {
        venues: dataFeedVenues.join(', '),
        audience: t(`marketplace.publish.dataFeed.audience.${draft.dataFeed.audience}`),
        every: dataFeedEvery
      }),
      warn: true
    })
  }
  if (draft.shareToFeed) {
    facts.push({
      icon: 'i-lucide-megaphone',
      text: t('marketplace.publish.confirm.feed', {
        audience: t(`community.visibility.${draft.feedVisibility}`)
      })
    })
  }
  if (origin && !originIsMine) {
    facts.push({
      icon: 'i-lucide-users',
      text: t('marketplace.publish.confirm.credit', {
        name: origin.originAuthorUsername || origin.authorUsername
      })
    })
  }
  if (draft.royaltyBps > 0) {
    facts.push({
      icon: 'i-lucide-percent',
      // Frozen once published, so it belongs on the list of things that cannot be undone.
      text: t('marketplace.publish.confirm.royalty', { percent: bpsToPercent(draft.royaltyBps) })
    })
  }
  if (draft.priceUsdc > 0) {
    facts.push({ icon: 'i-lucide-shield-alert', text: t('marketplace.publish.confirm.noEscrow'), warn: true })
  }
  return facts
  return facts
}

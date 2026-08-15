<script setup lang="ts">
import { feedVenues, type FeedEndpointDraft } from '~/widgets/dataFeedPublish'
// THE share dialog. One dialog for every shareable thing in the app — a widget, a
// screen, a whole workspace, a bot, an agent, a theme — so "how do I share this?"
// has exactly one answer and one shape no matter where you started.
//
// It is organised as five plain questions, in the order people actually ask them:
//
//   1. HOW MUCH of it?     Widgets only: the active version alone or the whole build
//                          history, and whether the conversation goes with the code.
//                          First, because it is the only question about the THING —
//                          everything below is about the listing.
//   2. WHERE does it go?   Marketplace shelf and/or community feed — both on by
//                          default, either can be turned off (at least one stays).
//   3. WHAT does it cost?  Free (the default) or a USDC price, paid straight from
//                          the buyer's wallet to yours — no escrow, no cut.
//   4. HOW is it found?    Description, category, subcategory, tags.
//   5. HOW does it LOOK?   Screenshots and a demo clip for the listing page.
//
// …and then it stops and ASKS. Publishing is append-only and public: the row can
// never be edited into something else, the lineage records it forever, and a price
// points real money at a real wallet. A form whose last control is an irreversible
// public act should say what it is about to do, so the final step is a plain-words
// summary — what ships, to whom, at what price, into which wallet — and a button
// that confirms it.
//
// Two things are load-bearing beyond the form. The LINEAGE banner: when this copy
// was installed from someone else, publishing it is a remake, and the dialog says
// whose work it descends from BEFORE anything ships — credit is never a surprise
// discovered afterwards. And the PAYOUT wallet: a price without an address to pay
// is refused server-side, so the dialog makes connecting one part of setting a
// price rather than a separate errand.
//
// Identity, timestamp and version number are NOT collected here — the server stamps
// them from the session (see publish_marketplace_asset).
import { WIDGET_CATEGORIES } from '~/codegen/metaContract'
import {
  ASSET_ICONS,
  MAX_ASSET_MEDIA,
  isMediaUrl,
  mediaTypeOf,
  type AssetKind,
  type AssetMedia,
  type AssetOrigin
} from '~/marketplace/assetTypes'
import {
  MAX_ROYALTY_BPS,
  bpsToPercent,
  formatUsdc,
  isSolanaAddress,
  parsePrice,
  percentToBps,
  shortAddress
} from '~/marketplace/usdc'
import type { ShareMeta } from '~/composables/marketplace/useShareDialog'
import type { WidgetPublishScope, WidgetPublishVisibility } from '~/types/profileFeed'
import { MAX_PUBLISHED_VERSIONS } from '~/utils/community/widgetArtifact'
import { POST_VISIBILITIES, POST_VISIBILITY_ICONS, asPostVisibility, type PostVisibility } from '~/utils/community/postVisibility'

const props = defineProps<{
  open: boolean
  kind: AssetKind
  title: string
  /** Widgets / screens the payload contains, for the summary line. */
  widgetCount: number
  screenCount?: number
  /** Overrides the computed count summary (bots/agents pass their spec sentence). */
  summary?: string
  description?: string
  category?: string
  subcategory?: string
  tags?: string[]
  /** Provenance of the copy being published, when it descends from a published one. */
  origin?: AssetOrigin | null
  /** True when that parent version is the viewer's own (an update, not a remake). */
  originIsMine?: boolean
  publishing?: boolean
  /** Payout address remembered from a previous listing (profiles.payout_wallet). */
  savedWallet?: string | null
  /** How many versions and conversation turns this widget has — what the "how much
   *  of it travels" controls are offering. 0 hides the control it belongs to: an
   *  option that can only mean one thing is not a choice. */
  versionCount?: number
  chatCount?: number
  /**
   * The widget's keyed reads, already grouped into publishable endpoints by the
   * host (which knows the widget id and the author's connections). Empty or absent
   * hides the data-feed section entirely — a widget that reads nothing private has
   * no decision to make here.
   */
  dataFeedEndpoints?: FeedEndpointDraft[]
  /**
   * True when this widget is the "Insert website" / link-launch starter — a
   * wrapper around someone else's URL. Those cannot be listed on the marketplace
   * shelf (there is nothing original to sell), so the listing switch and the
   * price that depends on it stay off.
   */
  isWebsite?: boolean
}>()

const emit = defineEmits<{
  'update:open': [value: boolean]
  publish: [value: ShareMeta]
}>()

const { t } = useI18n({ useScope: 'global' })
const wallet = useSolanaWallet()
// Setting a price for the first time routes through the seller terms — one modal,
// once, signed with the wallet that will be paid.
const seller = useSellerSetup()

const { profile } = useAuth()

const description = ref('')
const category = ref('other')
const subcategory = ref('')
const tagsText = ref('')
const body = ref('')
/** Both destinations default on — publishing is sharing; opting out is the deliberate act. */
const listInMarketplace = ref(true)
const shareToFeed = ref(true)
const feedVisibility = ref<PostVisibility>('public')
// Publishing the author's own data is opt-IN and resets on every open: it spends
// their venue quota and exposes their reads, so it must never be a setting that
// quietly persists from a previous share.
const publishDataFeed = ref(false)
// String because UiSegmentedControl addresses items by string value; converted
// back at the draft boundary, which is the only place the number matters.
const dataFeedTtl = ref('300')
const pricing = ref<'free' | 'paid'>('free')
/**
 * The cut this author takes when someone SELLS a remake of this, as a percentage.
 *
 * Deliberately independent of `pricing`: giving something away free and asking for a
 * share when it is built on and SOLD is a coherent (and common) position, and tying the
 * royalty to your own price would make it impossible to state.
 */
const royaltyPercent = ref(0)
const priceText = ref('')
const walletText = ref('')
/** Typing an address is the ESCAPE HATCH, not the path. Connecting is one click and
 *  cannot produce a typo that sends every future sale into the void, so the field
 *  stays folded away until someone says they want a different wallet. */
const manualWallet = ref(false)
const media = ref<AssetMedia[]>([])
const mediaUrl = ref('')
/** 'form' collects, 'confirm' shows what is about to happen. */
const stage = ref<'form' | 'confirm'>('form')
const detailsOpen = ref(false)
/** How much of a widget travels. Both default to the narrow answer: publishing more
 *  of yourself should be something you chose, never something you didn't notice. */
const versionScope = ref<'latest' | 'all'>('latest')
/**
 * WHAT SHAPE this is handed over in — the three answers the publish boundary actually
 * has (see WidgetPublishVisibility).
 *
 * Defaults to 'private', which is the boundary every widget published before this
 * control existed already had: the code, none of the words. Changing that default would
 * retroactively reinterpret thousands of listings.
 */
const visibility = ref<WidgetPublishVisibility>('private')

// Refill from the entry each time the dialog opens, so reopening after a cancel
// doesn't show the previous entry's metadata.
watch(
  () => props.open,
  (open) => {
    if (!open) return
    description.value = props.description ?? ''
    category.value = props.category || 'other'
    subcategory.value = props.subcategory ?? ''
    tagsText.value = (props.tags ?? []).join(', ')
    body.value = ''
    // `marketplaceAllowed` is declared further down — inline the same test here so
    // this immediate watcher does not read it before it exists.
    const websiteWidget = props.kind === 'widget' && !!props.isWebsite
    listInMarketplace.value = !websiteWidget
    // Feed card only exists for widget / screen / workspace — the rest stay shelf-only.
    // A website widget has nowhere else to go, so the feed stays on.
    shareToFeed.value = websiteWidget || !['bot', 'agent', 'theme'].includes(props.kind)
    feedVisibility.value = asPostVisibility(profile.value?.default_post_visibility)
    publishDataFeed.value = false
    dataFeedTtl.value = '300'
    pricing.value = 'free'
    priceText.value = ''
    royaltyPercent.value = 0
    media.value = []
    mediaUrl.value = ''
    stage.value = 'form'
    detailsOpen.value = false
    versionScope.value = 'latest'
    visibility.value = 'private'
    // Prefer a wallet already connected in this session; fall back to the one the
    // last paid listing used.
    walletText.value = wallet.address.value || props.savedWallet || ''
    manualWallet.value = false
    // Silent — never opens Phantom's popup for someone who only wants to share.
    void wallet.restore()
  },
  { immediate: true }
)

// A wallet connected while the dialog is open fills the field, unless the author
// has typed a different address on purpose.
watch(wallet.address, (address) => {
  if (address && !walletText.value) walletText.value = address
})

// Widened to plain strings: the select's model is a free string (a payload restored
// from an older publish may carry a category this build no longer lists), and the
// literal union from WIDGET_CATEGORIES would reject it.
const categoryItems = computed<{ value: string; label: string }[]>(() =>
  WIDGET_CATEGORIES.map((c) => ({ value: c as string, label: t(`widget.categories.${c}`, c) }))
)

function tagList(): string[] {
  return [
    ...new Set(
      tagsText.value
        .split(/[,;]/)
        .map((s) => s.trim().toLowerCase().replace(/^#/, ''))
        .filter(Boolean)
    )
  ].slice(0, 8)
}

const detailsChip = computed(() => {
  const parts: string[] = []
  if (category.value && category.value !== 'other') {
    parts.push(t(`widget.categories.${category.value}`, category.value))
  }
  const sub = subcategory.value.trim()
  if (sub) parts.push(sub)
  const tags = tagList()
  if (tags.length) parts.push(tags.slice(0, 3).map((tag) => `#${tag}`).join(' '))
  return parts.join(' · ') || t('marketplace.publish.detailsHint')
})

const summary = computed(() => {
  // A widget's summary is the one that can change while the dialog is open: it
  // states what is in the box, and the controls above decide that. Saying "this
  // widget's active version" under a form where the author has just asked for all
  // twelve of them would be the dialog contradicting itself.
  if (props.kind === 'widget') return widgetSummary.value
  if (props.summary) return props.summary
  return props.kind === 'workspace'
    ? t('marketplace.publish.summaryWorkspace', {
        screens: props.screenCount ?? 0,
        widgets: props.widgetCount
      })
    : t('marketplace.publish.summaryScreen', { widgets: props.widgetCount })
})

// ---- How much of it travels --------------------------------------------------

/** Only a widget has a version rail and a build thread. The other kinds publish
 *  whole and have nothing to choose here. */
const canChooseScope = computed(() => props.kind === 'widget')
const versionTotal = computed(() => Math.max(props.versionCount ?? 0, 1))
const chatTotal = computed(() => props.chatCount ?? 0)
/** Offering "all versions" for a widget that has exactly one is offering nothing. */
const canPublishHistory = computed(() => canChooseScope.value && versionTotal.value > 1)
const canPublishChat = computed(() => canChooseScope.value && chatTotal.value > 0)
/** What "all" will actually send — the tail, when the rail is longer than the cap. */
const publishedVersions = computed(() =>
  canChooseVersions.value && versionScope.value === 'all'
    ? Math.min(versionTotal.value, MAX_PUBLISHED_VERSIONS)
    : 1
)

/** What the box contains, in one line that follows the switches above it. */
const widgetSummary = computed(() => {
  if (scope.value.compiled) return t('marketplace.publish.summaryWidgetCompiled')
  const all = scope.value.versions === 'all'
  const n = publishedVersions.value
  if (all && scope.value.chat) return t('marketplace.publish.summaryWidgetAllChat', { n })
  if (all) return t('marketplace.publish.summaryWidgetAll', { n })
  if (scope.value.chat) return t('marketplace.publish.summaryWidgetChat')
  return props.summary || t('marketplace.publish.summaryWidget')
})

const versionItems = computed(() => [
  { value: 'latest', label: t('marketplace.publish.scope.latest'), icon: 'i-lucide-file-code' },
  { value: 'all', label: t('marketplace.publish.scope.all'), icon: 'i-lucide-git-commit-horizontal' }
])

const versionHint = computed(() =>
  canChooseVersions.value && versionScope.value === 'all'
    ? t('marketplace.publish.scope.allHint', { n: publishedVersions.value })
    : t('marketplace.publish.scope.latestHint')
)

/**
 * The three shapes, offered only where they mean something. 'public' is hidden when
 * there is no conversation to publish: an option whose only distinguishing feature is
 * absent is not a choice, it is a lie about what will be sent.
 */
const visibilityItems = computed(() => [
  ...(canPublishChat.value
    ? [{
        value: 'public',
        label: t('marketplace.publish.visibility.public'),
        icon: 'i-lucide-messages-square'
      }]
    : []),
  { value: 'private', label: t('marketplace.publish.visibility.private'), icon: 'i-lucide-file-code' },
  { value: 'compiled', label: t('marketplace.publish.visibility.compiled'), icon: 'i-lucide-package' }
])

const visibilityHint = computed(() => {
  if (visibility.value === 'public') return t('marketplace.publish.visibility.publicHint', { n: chatTotal.value })
  if (visibility.value === 'compiled') return t('marketplace.publish.visibility.compiledHint')
  return t('marketplace.publish.visibility.privateHint')
})

/** Compiled fixes both switches, so the controls they belong to have nothing left to ask. */
const canChooseVersions = computed(() => canPublishHistory.value && visibility.value !== 'compiled')

const scope = computed<WidgetPublishScope>(() => {
  if (visibility.value === 'compiled') return { versions: 'latest', chat: false, compiled: true }
  return {
    versions: canChooseVersions.value ? versionScope.value : ('latest' as const),
    // 'public' IS "with the conversation" — that is what distinguishes it from
    // 'private' — so the mode carries the answer rather than a second switch
    // contradicting it.
    chat: canPublishChat.value && visibility.value === 'public'
  }
})

// ---- Where it goes -----------------------------------------------------------

// Kinds with no feed card yet (the feed can only render a widget / screen /
// workspace attachment), and priced listings — whose one-click "Add" in a feed post
// would be the wrong affordance for something that has to be bought. Both mirror
// what publish_marketplace_asset enforces, so the switch never promises a post the
// server will silently skip.
const feedSupportsKind = computed(() => !['bot', 'agent', 'theme'].includes(props.kind))
/** A website widget is someone else's page in a frame — it does not belong on the
 *  shelf, and there is nothing original to put a price on. */
const marketplaceAllowed = computed(() => !(props.kind === 'widget' && props.isWebsite))
const isPaid = computed(() => pricing.value === 'paid')

const MAX_ROYALTY_PERCENT = MAX_ROYALTY_BPS / 100
const ROYALTY_PRESETS = [0, 5, 10, 20, 30] as const
/** Clamped on read as well as on write: the ceiling is the promise, and a value that
 *  only holds while the control is used as intended is not a ceiling. */
const royaltyBps = computed(() => percentToBps(Math.min(Math.max(royaltyPercent.value, 0), MAX_ROYALTY_PERCENT)))
const canShareToFeed = computed(() => feedSupportsKind.value && !isPaid.value)
const feedBlockedReason = computed(() => {
  if (!feedSupportsKind.value) return t('marketplace.publish.feedUnsupported')
  if (isPaid.value) return t('marketplace.publish.feedPaid')
  return ''
})
/** Bots/agents/themes and paid listings have nowhere else to go — the shelf stays on.
 *  A website widget is the opposite: the shelf is not offered, so the switch is gone. */
const canToggleMarketplace = computed(
  () => marketplaceAllowed.value && feedSupportsKind.value
)
/** Whether the announcement post is actually going out — the audience the data
 *  feed inherits only exists when it is. */
const draftShareToFeed = computed(() => canShareToFeed.value && shareToFeed.value)
const canToggleFeed = computed(() => canShareToFeed.value && listInMarketplace.value)
const hasDestination = computed(() =>
  (marketplaceAllowed.value && listInMarketplace.value) || (canShareToFeed.value && shareToFeed.value)
)
/** Price and royalty only exist for a marketplace listing. Hidden (and reset)
 *  when the shelf is off — including for website widgets, where it never comes on. */
const showPricing = computed(() => marketplaceAllowed.value && listInMarketplace.value)

const feedVisibilityItems = computed(() => POST_VISIBILITIES.map((tier) => ({
  label: t(`community.visibility.${tier}`),
  icon: POST_VISIBILITY_ICONS[tier],
  type: 'checkbox' as const,
  checked: feedVisibility.value === tier,
  onSelect: () => { feedVisibility.value = tier }
})))

// Kinds with no feed card can't leave the shelf empty. A website widget can't
// leave the feed empty — the shelf is not offered.
watch(canShareToFeed, (ok) => {
  if (!marketplaceAllowed.value) {
    listInMarketplace.value = false
    shareToFeed.value = true
    return
  }
  if (!ok) {
    listInMarketplace.value = true
    shareToFeed.value = false
  }
}, { immediate: true })

// Turning the shelf off also turns the price off: a USDC amount with nowhere to
// list it would be a form contradicting itself. The feed takes over as the
// remaining destination so the author is never left with nowhere to publish.
watch(listInMarketplace, (on) => {
  if (on) return
  pricing.value = 'free'
  royaltyPercent.value = 0
  if (feedSupportsKind.value) shareToFeed.value = true
})

// ---- Price -------------------------------------------------------------------

const pricingItems = computed(() => [
  { value: 'free', label: t('marketplace.publish.free'), icon: 'i-lucide-gift' },
  { value: 'paid', label: t('marketplace.publish.paid'), icon: 'i-lucide-coins' }
])

/** One-tap prices — most listings are one of these. */
const PRICE_PRESETS = [5, 10, 20, 50]

const price = computed(() => parsePrice(priceText.value))
const priceValid = computed(() => isPaid.value ? price.value !== null && price.value > 0 : true)
/** Is the payout address itself usable? Separate from `walletValid` so the wallet
 *  row can name it (and only it) — a half-typed address is not an address to show. */
const payoutValid = computed(() => isSolanaAddress(walletText.value))
const walletValid = computed(() => !isPaid.value || payoutValid.value)
/** Selling needs the terms signed. Sharing for free never does. */
const needsSellerSetup = computed(() => isPaid.value && !seller.accepted.value)
const canPublish = computed(
  () => !props.publishing
    && hasDestination.value
    && priceValid.value
    && walletValid.value
    && !needsSellerSetup.value
)

// Paid needs the shelf (and skips the feed). Switching to a price is also the
// moment to ask for seller terms — being told what selling means AFTER filling
// in a price would be an ambush. A website widget cannot be priced, so a paid
// click is refused rather than quietly listing it.
watch(pricing, (mode) => {
  if (mode !== 'paid') return
  if (!marketplaceAllowed.value) {
    pricing.value = 'free'
    return
  }
  listInMarketplace.value = true
  shareToFeed.value = false
  if (!seller.accepted.value) seller.openSetup()
})

// The terms were just signed (in the root-mounted setup modal): adopt the wallet
// they were signed with, so the payout field is already right.
watch(seller.lastAccepted, (address) => {
  if (address) walletText.value = address
})

const priceHint = computed(() =>
  price.value && price.value > 0
    ? t('marketplace.publish.priceHint', { price: formatUsdc(price.value) })
    : t('marketplace.publish.pricePlaceholderHint')
)

/** A wallet was just connected from the row: adopt it outright. The author asked
 *  for THIS wallet by connecting it, so it wins over whatever was prefilled — and
 *  the hand-typed field folds away again, having been made unnecessary. */
function onWalletConnected(address: string) {
  walletText.value = address
  manualWallet.value = false
}

// ---- How it looks ------------------------------------------------------------

// URLs rather than uploads: the payload boundary this dialog feeds is "code only,
// never prompts", and it stays narrow by never carrying binaries. The kind is
// guessed from the URL so pasting a link is the whole interaction.
const mediaUrlValid = computed(() => !mediaUrl.value.trim() || isMediaUrl(mediaUrl.value.trim()))
const canAddMedia = computed(
  () => media.value.length < MAX_ASSET_MEDIA
    && !!mediaUrl.value.trim()
    && mediaUrlValid.value
    && !media.value.some((m) => m.url === mediaUrl.value.trim())
)

function addMedia() {
  if (!canAddMedia.value) return
  const url = mediaUrl.value.trim()
  media.value = [...media.value, { type: mediaTypeOf(url), url }]
  mediaUrl.value = ''
}

function removeMedia(url: string) {
  media.value = media.value.filter((m) => m.url !== url)
}

// ---- Publishing the widget's own data ----------------------------------------

const feedEndpoints = computed(() => props.dataFeedEndpoints ?? [])
const hasDataFeed = computed(() => canChooseScope.value && feedEndpoints.value.length > 0)

/**
 * The feed's audience is DERIVED, never a fourth control.
 *
 * Data published from the author's connection must not be readable by a wider
 * circle than the widget it belongs to, and two audience pickers a few pixels apart
 * would be an invitation to set them inconsistently. 'private' has no counterpart —
 * an announcement only the author can see, backing an endpoint other people call,
 * is incoherent — so it disables the feed instead of quietly widening it.
 */
const dataFeedAudience = computed<'everyone' | 'followers' | 'friends' | null>(() => {
  if (!draftShareToFeed.value) return 'everyone'
  switch (feedVisibility.value) {
    case 'public': return 'everyone'
    case 'followers': return 'followers'
    case 'friends': return 'friends'
    default: return null
  }
})

const dataFeedBlockedReason = computed(() => {
  if (dataFeedAudience.value === null) return t('marketplace.publish.dataFeed.blockedPrivate')
  return ''
})

const canPublishDataFeed = computed(() => hasDataFeed.value && dataFeedAudience.value !== null)

const dataFeedVenues = computed(() => feedVenues(feedEndpoints.value))

const ttlItems = computed(() => [
  { value: '30', label: t('marketplace.publish.dataFeed.ttl.30s') },
  { value: '300', label: t('marketplace.publish.dataFeed.ttl.5m') },
  { value: '3600', label: t('marketplace.publish.dataFeed.ttl.1h') },
  { value: '86400', label: t('marketplace.publish.dataFeed.ttl.1d') }
])

/** Plain words for one endpoint: "hourly candles for EUR_USD, GBP_USD". */
function endpointSummary(ep: FeedEndpointDraft): string {
  const values = Object.entries(ep.paramEnum)
    .flatMap(([, list]) => list.map(String))
    .slice(0, 6)
  return values.length
    ? t('marketplace.publish.dataFeed.endpointWithParams', {
        method: ep.method,
        venue: ep.venueId,
        values: values.join(', ')
      })
    : t('marketplace.publish.dataFeed.endpoint', { method: ep.method, venue: ep.venueId })
}

// ---- Confirming --------------------------------------------------------------

/** Everything the publish will carry, assembled once so the confirm screen and the
 *  emit can never describe two different things. */
const draft = computed<ShareMeta>(() => ({
  description: description.value.trim(),
  category: category.value || 'other',
  subcategory: subcategory.value.trim().slice(0, 40),
  tags: tagList(),
  body: body.value.trim(),
  listInMarketplace: marketplaceAllowed.value && (listInMarketplace.value || isPaid.value || !feedSupportsKind.value),
  shareToFeed: canShareToFeed.value && shareToFeed.value,
  feedVisibility: feedVisibility.value,
  priceUsdc: isPaid.value && listInMarketplace.value ? (price.value ?? 0) : 0,
  sellerWallet: isPaid.value && listInMarketplace.value ? walletText.value.trim() : '',
  media: media.value,
  scope: scope.value,
  royaltyBps: showPricing.value ? royaltyBps.value : 0,
  ...(publishDataFeed.value && canPublishDataFeed.value && dataFeedAudience.value
    ? {
        dataFeed: {
          audience: dataFeedAudience.value,
          ttlSeconds: Number(dataFeedTtl.value),
          endpoints: feedEndpoints.value
        }
      }
    : {})
}))

/** The confirm screen's bullet list: the handful of facts that are irreversible. */
const confirmFacts = computed(() => {
  const facts: { icon: string; text: string; warn?: boolean }[] = []
  if (draft.value.listInMarketplace) {
    facts.push({ icon: 'i-lucide-store', text: t('marketplace.publish.confirm.listed') })
  }
  // What of the author's own work is in the box. Said on the confirm screen because
  // both of these are irreversible disclosures: a published version can be unlisted
  // but never unsaid, and a conversation is the author's own words.
  if (canChooseScope.value) {
    facts.push(draft.value.scope.compiled
      ? { icon: 'i-lucide-package', text: t('marketplace.publish.confirm.compiled') }
      : {
          icon: draft.value.scope.versions === 'all' ? 'i-lucide-git-commit-horizontal' : 'i-lucide-file-code',
          text: draft.value.scope.versions === 'all'
            ? t('marketplace.publish.confirm.versionsAll', { n: publishedVersions.value })
            : t('marketplace.publish.confirm.versionsLatest')
        })
    if (draft.value.scope.chat) {
      facts.push({
        icon: 'i-lucide-messages-square',
        text: t('marketplace.publish.confirm.chat', { n: chatTotal.value }),
        warn: true
      })
    }
  }
  // Price is a marketplace fact. A feed-only share (website widget, or the shelf
  // switched off) has nothing to cost, so this bullet stays off with the section.
  if (draft.value.listInMarketplace) {
    facts.push({
      icon: draft.value.priceUsdc > 0 ? 'i-lucide-coins' : 'i-lucide-gift',
      text: draft.value.priceUsdc > 0
        ? t('marketplace.publish.confirm.price', {
            price: formatUsdc(draft.value.priceUsdc),
            address: shortAddress(draft.value.sellerWallet)
          })
        : t('marketplace.publish.confirm.free')
    })
  }
  facts.push({ icon: 'i-lucide-git-branch', text: t('marketplace.publish.confirm.permanent') })
  // Publishing data from the author's own credential is the most consequential
  // thing this dialog can do, so it is stated in full: who can read it, from which
  // venue, and how often it costs them an upstream call.
  if (draft.value.dataFeed) {
    facts.push({
      icon: 'i-lucide-radio',
      text: t('marketplace.publish.confirm.dataFeed', {
        venues: dataFeedVenues.value.join(', '),
        audience: t(`marketplace.publish.dataFeed.audience.${draft.value.dataFeed.audience}`),
        every: ttlItems.value.find((i) => Number(i.value) === draft.value.dataFeed!.ttlSeconds)?.label ?? ''
      }),
      warn: true
    })
  }
  if (draft.value.shareToFeed) {
    facts.push({
      icon: 'i-lucide-megaphone',
      text: t('marketplace.publish.confirm.feed', {
        audience: t(`community.visibility.${draft.value.feedVisibility}`)
      })
    })
  }
  if (props.origin && !props.originIsMine) {
    facts.push({
      icon: 'i-lucide-users',
      text: t('marketplace.publish.confirm.credit', {
        name: props.origin.originAuthorUsername || props.origin.authorUsername
      })
    })
  }
  if (draft.value.royaltyBps > 0) {
    facts.push({
      icon: 'i-lucide-percent',
      // Frozen once published, so it belongs on the list of things that cannot be undone.
      text: t('marketplace.publish.confirm.royalty', { percent: bpsToPercent(draft.value.royaltyBps) })
    })
  }
  if (draft.value.priceUsdc > 0) {
    facts.push({ icon: 'i-lucide-shield-alert', text: t('marketplace.publish.confirm.noEscrow'), warn: true })
  }
  return facts
})

function review() {
  if (!canPublish.value) return
  stage.value = 'confirm'
}

function onPublish() {
  if (!canPublish.value) return
  emit('publish', draft.value)
}
</script>

<template>
  <!-- No `description`: the entity card at the top of the body already names the
       kind and says what is in the box, and a modal header repeating it verbatim
       cost two lines of the tallest, most-scrolled dialog in the app. -->
  <UiModal
    :open="props.open"
    :title="t('marketplace.publish.title', { name: props.title })"
    @update:open="(v: boolean) => emit('update:open', v)"
  >
    <template #body>
      <!-- Stage 2 · what is about to happen. Publishing is append-only and public;
           the dialog says so in plain words before it does it. -->
      <div v-if="stage === 'confirm'" class="flex flex-col gap-3">
        <div class="flex items-center gap-2 rounded-lg border border-default bg-elevated/40 p-2.5">
          <span class="flex size-8 shrink-0 items-center justify-center rounded-lg bg-primary/10">
            <UIcon :name="ASSET_ICONS[props.kind]" class="size-4 text-primary" />
          </span>
          <div class="min-w-0 flex-1">
            <p class="truncate text-[12px] font-semibold text-highlighted">{{ props.title }}</p>
            <p class="truncate text-[11px] text-muted">
              {{ t(`marketplace.kinds.${props.kind}`) }} · {{ summary }}
            </p>
          </div>
          <span
            v-if="draft.priceUsdc > 0"
            class="shrink-0 rounded-full bg-primary/10 px-2 py-0.5 text-[11px] font-semibold tabular-nums text-primary"
          >{{ formatUsdc(draft.priceUsdc) }}</span>
        </div>

        <ul class="flex flex-col gap-1.5">
          <li
            v-for="(fact, i) in confirmFacts"
            :key="i"
            class="flex items-start gap-2 rounded-lg border p-2.5"
            :class="fact.warn ? 'border-warning/30 bg-warning/5' : 'border-default'"
          >
            <UIcon
              :name="fact.icon"
              class="mt-px size-4 shrink-0"
              :class="fact.warn ? 'text-warning' : 'text-muted'"
            />
            <span class="min-w-0 text-[11px] leading-4 text-muted">{{ fact.text }}</span>
          </li>
        </ul>

        <div v-if="draft.media.length" class="flex gap-1.5 overflow-x-auto">
          <span
            v-for="item in draft.media"
            :key="item.url"
            class="flex h-12 w-20 shrink-0 items-center justify-center overflow-hidden rounded-md border border-default bg-elevated/40"
          >
            <img
              v-if="item.type === 'image'"
              :src="item.url"
              alt=""
              class="size-full object-cover"
              loading="lazy"
            >
            <UIcon v-else name="i-lucide-play" class="size-4 text-muted" />
          </span>
        </div>
      </div>

      <div v-else class="flex flex-col gap-3">
        <!-- What is being shared, so the dialog is never ambiguous about its subject. -->
        <div class="flex items-center gap-2 rounded-lg border border-default bg-elevated/40 p-2.5">
          <span class="flex size-8 shrink-0 items-center justify-center rounded-lg bg-primary/10">
            <UIcon :name="ASSET_ICONS[props.kind]" class="size-4 text-primary" />
          </span>
          <div class="min-w-0 flex-1">
            <p class="truncate text-[12px] font-semibold text-highlighted">{{ props.title }}</p>
            <p class="truncate text-[11px] text-muted">
              {{ t(`marketplace.kinds.${props.kind}`) }} · {{ summary }}
            </p>
          </div>
        </div>

        <!-- Lineage: what this publication will descend from. -->
        <div
          v-if="props.origin"
          class="flex items-start gap-2 rounded-lg border border-default bg-elevated/50 p-2.5"
        >
          <UIcon name="i-lucide-git-branch" class="mt-0.5 size-4 shrink-0 text-primary" />
          <div class="min-w-0 text-[11px] leading-4 text-muted">
            <template v-if="props.originIsMine">
              <p class="font-medium text-highlighted">
                {{ t('marketplace.publish.updateOf', { version: props.origin.version }) }}
              </p>
              <p>{{ t('marketplace.publish.updateNote') }}</p>
            </template>
            <template v-else>
              <!-- A feed-post import has no published version to name — say where it
                   came from instead of rendering a dangling "v undefined". -->
              <p class="font-medium text-highlighted">
                {{ props.origin.version
                  ? t('marketplace.publish.remakeOf', {
                    name: props.origin.authorUsername || t('community.post.unnamed'),
                    version: props.origin.version
                  })
                  : t('marketplace.publish.remakeOfShare', {
                    name: props.origin.authorUsername || t('community.post.unnamed')
                  }) }}
              </p>
              <p>
                {{ t('marketplace.publish.remakeNote', {
                  origin: props.origin.originAuthorUsername || props.origin.authorUsername
                }) }}
              </p>
            </template>
          </div>
        </div>

        <!-- 1 · How much of it travels ---------------------------------------- -->
        <section v-if="canChooseScope" class="flex flex-col gap-2">
          <h3 class="text-[11px] font-semibold uppercase tracking-wide text-dimmed">
            {{ t('marketplace.publish.scope.title') }}
          </h3>

          <!-- The shape it is handed over in. One choice rather than a pile of
               switches, because the three answers are genuinely different products:
               a conversation someone can learn from, source they can build on, or a
               finished program they can only run. -->
          <div class="flex flex-col gap-1.5">
            <UiSegmentedControl v-model="visibility" :items="visibilityItems" size="sm" />
            <p class="text-[11px] leading-4 text-muted">{{ visibilityHint }}</p>
          </div>

          <div v-if="canChooseVersions" class="flex flex-col gap-1.5">
            <UiSegmentedControl v-model="versionScope" :items="versionItems" size="sm" />
            <p class="text-[11px] leading-4 text-muted">{{ versionHint }}</p>
          </div>

          <!-- Publishing the conversation publishes the author's own words, so the
               mode that does it says so out loud rather than in a footnote. -->
          <p
            v-if="scope.chat"
            class="flex items-start gap-1.5 rounded-lg border border-default p-2.5 text-[11px] leading-4 text-warning"
          >
            <UIcon name="i-lucide-eye" class="mt-px size-3.5 shrink-0" />
            {{ t('marketplace.publish.scope.chatWarn') }}
          </p>
          <p
            v-else-if="scope.compiled"
            class="flex items-start gap-1.5 rounded-lg border border-default p-2.5 text-[11px] leading-4 text-muted"
          >
            <UIcon name="i-lucide-info" class="mt-px size-3.5 shrink-0" />
            {{ t('marketplace.publish.visibility.compiledCaveat') }}
          </p>
        </section>

        <!-- 1b · Where its data comes from ------------------------------------
             Only for a widget that actually reads a KEYED connection. Without this
             the widget publishes fine and then renders nothing for everyone but its
             author, which is the problem the whole feature exists to fix. -->
        <section v-if="hasDataFeed" class="flex flex-col gap-2">
          <h3 class="text-[11px] font-semibold uppercase tracking-wide text-dimmed">
            {{ t('marketplace.publish.dataFeed.title') }}
          </h3>

          <div
            class="flex items-start gap-2.5 rounded-lg border p-2.5"
            :class="publishDataFeed ? 'border-primary/40 bg-primary/5' : 'border-default'"
          >
            <UIcon
              name="i-lucide-radio"
              class="mt-0.5 size-4 shrink-0"
              :class="publishDataFeed ? 'text-primary' : 'text-muted'"
            />
            <div class="min-w-0 flex-1">
              <p class="text-[12px] font-medium text-highlighted">
                {{ t('marketplace.publish.dataFeed.toggle') }}
              </p>
              <p class="text-[11px] leading-4 text-muted">
                {{ canPublishDataFeed
                  ? t('marketplace.publish.dataFeed.toggleHint', { venues: dataFeedVenues.join(', ') })
                  : dataFeedBlockedReason }}
              </p>
            </div>
            <USwitch
              v-model="publishDataFeed"
              :disabled="!canPublishDataFeed"
              size="sm"
              :aria-label="t('marketplace.publish.dataFeed.toggle')"
            />
          </div>

          <template v-if="publishDataFeed && canPublishDataFeed">
            <!-- Exactly what a viewer will be able to read. An author should never
                 have to guess which of their reads they just handed over. -->
            <ul class="flex flex-col gap-1 rounded-lg border border-default p-2.5">
              <li
                v-for="ep in feedEndpoints"
                :key="ep.slug"
                class="flex items-start gap-1.5 text-[11px] leading-4 text-muted"
              >
                <UIcon name="i-lucide-arrow-right" class="mt-px size-3 shrink-0 text-dimmed" />
                <span class="min-w-0">{{ endpointSummary(ep) }}</span>
              </li>
            </ul>

            <div class="flex flex-col gap-1.5">
              <UiSegmentedControl v-model="dataFeedTtl" :items="ttlItems" size="sm" />
              <p class="text-[11px] leading-4 text-muted">
                {{ t('marketplace.publish.dataFeed.ttlHint') }}
              </p>
            </div>

            <p class="flex items-start gap-1.5 rounded-lg border border-default p-2.5 text-[11px] leading-4 text-warning">
              <UIcon name="i-lucide-eye" class="mt-px size-3.5 shrink-0" />
              {{ t('marketplace.publish.dataFeed.warn', {
                audience: t(`marketplace.publish.dataFeed.audience.${dataFeedAudience}`)
              }) }}
            </p>
            <p class="flex items-start gap-1.5 text-[11px] leading-4 text-muted">
              <UIcon name="i-lucide-shield-check" class="mt-px size-3.5 shrink-0" />
              {{ t('marketplace.publish.dataFeed.neverShared') }}
            </p>
          </template>
        </section>

        <!-- 2 · Where it goes ------------------------------------------------- -->
        <section class="flex flex-col gap-2">
          <h3 class="text-[11px] font-semibold uppercase tracking-wide text-dimmed">
            {{ t('marketplace.publish.whereTitle') }}
          </h3>

          <div
            v-if="marketplaceAllowed"
            class="flex items-start gap-2 rounded-lg border p-2.5"
            :class="listInMarketplace
              ? 'border-primary/30 bg-primary/5'
              : 'border-default'"
          >
            <UIcon
              name="i-lucide-store"
              class="mt-0.5 size-4 shrink-0"
              :class="listInMarketplace ? 'text-primary' : 'text-muted'"
            />
            <div class="min-w-0 flex-1">
              <p class="text-[12px] font-medium text-highlighted">{{ t('marketplace.publish.toMarketplace') }}</p>
              <p class="text-[11px] leading-4 text-muted">
                {{ feedSupportsKind
                  ? t('marketplace.publish.toMarketplaceHint')
                  : t('marketplace.publish.feedUnsupported') }}
              </p>
            </div>
            <USwitch
              v-model="listInMarketplace"
              size="sm"
              class="mt-0.5 shrink-0"
              :disabled="!canToggleMarketplace"
              :aria-label="t('marketplace.publish.toMarketplace')"
            />
          </div>

          <div
            class="flex flex-col gap-2 rounded-lg border p-2.5"
            :class="canShareToFeed && shareToFeed
              ? 'border-primary/30 bg-primary/5'
              : 'border-default'"
          >
            <div class="flex items-start gap-2">
              <UIcon
                name="i-lucide-megaphone"
                class="mt-0.5 size-4 shrink-0"
                :class="canShareToFeed && shareToFeed ? 'text-primary' : 'text-muted'"
              />
              <div class="min-w-0 flex-1">
                <p class="text-[12px] font-medium text-highlighted">{{ t('marketplace.publish.shareToFeed') }}</p>
                <p class="text-[11px] leading-4 text-muted">
                  {{ canShareToFeed ? t('marketplace.publish.shareToFeedHint') : feedBlockedReason }}
                </p>
              </div>
              <USwitch
                v-model="shareToFeed"
                size="sm"
                class="mt-0.5 shrink-0"
                :disabled="!canShareToFeed || !canToggleFeed"
                :aria-label="t('marketplace.publish.shareToFeed')"
              />
            </div>
            <template v-if="canShareToFeed && shareToFeed">
              <UDropdownMenu :items="feedVisibilityItems" :content="{ align: 'start' }">
                <UButton
                  :icon="POST_VISIBILITY_ICONS[feedVisibility]"
                  :label="t(`community.visibility.${feedVisibility}`)"
                  color="neutral"
                  variant="soft"
                  size="xs"
                  trailing-icon="i-lucide-chevron-down"
                  class="self-start"
                  :aria-label="t('community.visibility.pickerLabel')"
                />
              </UDropdownMenu>
              <UTextarea
                v-model="body"
                :rows="2"
                autoresize
                size="sm"
                :placeholder="t('marketplace.publish.bodyPlaceholder')"
              />
            </template>
          </div>
        </section>

        <!-- 3 · What it costs -------------------------------------------------
             Collapses with the shelf: a price with nowhere to list it is a form
             contradicting itself, so the section leaves with the switch. -->
        <div
          class="publish-slot"
          data-slot="pricing"
          :class="{ 'publish-slot--open': showPricing }"
          :inert="!showPricing"
          :aria-hidden="!showPricing"
        >
          <div class="publish-slot-inner">
        <section class="flex flex-col gap-2">
          <h3 class="text-[11px] font-semibold uppercase tracking-wide text-dimmed">
            {{ t('marketplace.publish.priceTitle') }}
          </h3>

          <!-- Deliberately NOT `fill`: with two items the labels always fit, and
               fill's responsive mode collapses them to icons — "Free" and "Paid"
               are the whole point of this control, so they must always read. -->
          <UiSegmentedControl v-model="pricing" :items="pricingItems" size="sm" />

          <p v-if="!isPaid" class="text-[11px] leading-4 text-muted">
            {{ t('marketplace.publish.freeHint') }}
          </p>

          <div v-else class="flex flex-col gap-2.5 rounded-lg border border-default p-2.5">
            <!-- Selling is a signed agreement, once. Until it is, the price
                 controls stay visible but publishing is held. -->
            <div
              v-if="needsSellerSetup"
              class="flex items-start gap-2 rounded-lg border border-primary/30 bg-primary/5 p-2.5"
            >
              <UIcon name="i-lucide-pen-line" class="mt-0.5 size-4 shrink-0 text-primary" />
              <div class="min-w-0 flex-1">
                <p class="text-[12px] font-medium text-highlighted">{{ t('marketplace.seller.needed') }}</p>
                <p class="text-[11px] leading-4 text-muted">{{ t('marketplace.seller.neededHint') }}</p>
              </div>
              <UButton
                :label="t('marketplace.seller.setUp')"
                color="primary"
                variant="soft"
                size="3xs"
                class="shrink-0"
                @click="seller.openSetup()"
              />
            </div>

            <!-- Which money, on which chain. Named in words everywhere else in this
                 dialog; the mark is what makes it register before it is read. -->
            <div class="flex items-center gap-1.5 text-[11px] font-medium text-dimmed">
              <UiSolanaMark :size="13" />
              <span>{{ t('marketplace.wallet.network') }}</span>
            </div>

            <div class="flex items-center gap-1.5">
              <UInput
                v-model="priceText"
                size="sm"
                type="text"
                inputmode="decimal"
                class="w-28 shrink-0"
                :placeholder="'20'"
                :color="priceText && !priceValid ? 'error' : undefined"
                :aria-label="t('marketplace.publish.priceLabel')"
              >
                <template #trailing>
                  <span class="text-[11px] font-medium text-dimmed">USDC</span>
                </template>
              </UInput>
              <button
                v-for="preset in PRICE_PRESETS"
                :key="preset"
                type="button"
                class="h-7 rounded-full px-2.5 text-[11px] font-medium tabular-nums transition-colors"
                :class="price === preset
                  ? 'bg-elevated text-highlighted ring-1 ring-inset ring-accented'
                  : 'bg-elevated/50 text-muted ring-1 ring-inset ring-default hover:bg-elevated hover:text-highlighted'"
                @click="priceText = String(preset)"
              >{{ preset }}</button>
            </div>
            <p class="text-[11px] leading-4 text-muted">{{ priceHint }}</p>

            <!-- Where the money lands. A price without this is refused server-side,
                 so it is part of setting a price rather than a separate errand —
                 and it is one click, because an address nobody has to retype is an
                 address nobody can mistype. -->
            <div class="flex flex-col gap-1.5 border-t border-default pt-2.5">
              <MarketplaceWalletRow
                :label="t('marketplace.publish.payoutLabel')"
                :address="payoutValid ? walletText : ''"
                @connected="onWalletConnected"
              />

              <!-- The escape hatch, folded away: a wallet that should be paid but
                   can't be connected from this browser (a hardware wallet, someone
                   else's, a treasury). -->
              <button
                type="button"
                class="flex items-center gap-1 self-start text-[11px] font-medium text-muted transition-colors hover:text-highlighted"
                @click="manualWallet = !manualWallet"
              >
                <UIcon
                  :name="manualWallet ? 'i-lucide-chevron-down' : 'i-lucide-chevron-right'"
                  class="size-3"
                />
                {{ t('marketplace.wallet.manual') }}
              </button>
              <template v-if="manualWallet">
                <UInput
                  v-model="walletText"
                  size="sm"
                  class="font-mono"
                  :placeholder="t('marketplace.publish.payoutPlaceholder')"
                  :color="walletText && !walletValid ? 'error' : undefined"
                  :aria-label="t('marketplace.publish.payoutLabel')"
                />
                <p class="text-[11px] leading-4 text-dimmed">{{ t('marketplace.wallet.manualHint') }}</p>
              </template>

              <p
                v-if="walletText && !walletValid"
                class="text-[11px] leading-4 text-error"
              >{{ t('marketplace.publish.payoutInvalid') }}</p>
              <p v-else-if="walletValid && walletText" class="text-[11px] leading-4 text-dimmed">
                {{ t('marketplace.publish.payoutReady', { address: shortAddress(walletText) }) }}
              </p>
            </div>
          </div>

          <!-- The cut you take when someone SELLS a remake of this. Sits under the
               price because it is the other half of "what it costs", but it is NOT
               conditional on charging for this one: giving something away and asking
               for a share of what is built on and sold is a coherent position, and
               tying it to your own price would make it unstateable. -->
          <div class="flex flex-col gap-2 rounded-lg border border-default p-2.5">
            <div class="flex items-center justify-between gap-2">
              <p class="text-[12px] font-medium text-highlighted">{{ t('marketplace.publish.royalty.title') }}</p>
              <span class="text-[12px] font-semibold tabular-nums text-highlighted">{{ royaltyPercent }}%</span>
            </div>
            <div class="flex items-center gap-1.5">
              <button
                v-for="preset in ROYALTY_PRESETS"
                :key="preset"
                type="button"
                class="h-7 flex-1 rounded-full px-2 text-[11px] font-medium tabular-nums transition-colors"
                :class="royaltyPercent === preset
                  ? 'bg-elevated text-highlighted ring-1 ring-inset ring-accented'
                  : 'bg-elevated/50 text-muted ring-1 ring-inset ring-default hover:bg-elevated hover:text-highlighted'"
                :aria-label="t('marketplace.publish.royalty.preset', { percent: preset })"
                @click="royaltyPercent = preset"
              >{{ preset }}%</button>
            </div>
            <p class="text-[11px] leading-4 text-muted">
              {{ royaltyPercent > 0
                ? t('marketplace.publish.royalty.hint', { percent: royaltyPercent })
                : t('marketplace.publish.royalty.noneHint') }}
            </p>
            <p v-if="royaltyPercent > 0" class="flex items-start gap-1.5 text-[11px] leading-4 text-dimmed">
              <UIcon name="i-lucide-lock" class="mt-px size-3.5 shrink-0" />
              {{ t('marketplace.publish.royalty.frozen') }}
            </p>
          </div>
        </section>
          </div>
        </div>

        <!-- 4 · How it is found -----------------------------------------------
             Folded by default: catalogue metadata, not the thing being shared.
             The header chip reads back whatever is already filled. -->
        <section class="flex flex-col">
          <button
            type="button"
            class="flex w-full items-center gap-2 text-left"
            :aria-expanded="detailsOpen"
            :aria-controls="'publish-details'"
            @click="detailsOpen = !detailsOpen"
          >
            <h3 class="text-[11px] font-semibold uppercase tracking-wide text-dimmed">
              {{ t('marketplace.publish.detailsTitle') }}
            </h3>
            <span class="ml-auto min-w-0 truncate text-[11px] text-muted">{{ detailsChip }}</span>
            <UIcon
              name="i-lucide-chevron-down"
              class="size-3.5 shrink-0 text-dimmed transition-transform"
              :class="detailsOpen ? 'rotate-180' : ''"
            />
          </button>
          <div
            id="publish-details"
            class="publish-slot publish-slot--flush"
            data-slot="details"
            :class="{ 'publish-slot--open': detailsOpen }"
            :inert="!detailsOpen"
            :aria-hidden="!detailsOpen"
          >
            <div class="publish-slot-inner">
              <div class="flex flex-col gap-2">
          <UTextarea
            v-model="description"
            :rows="2"
            autoresize
            size="sm"
            :placeholder="t('marketplace.publish.descriptionPlaceholder')"
            :aria-label="t('marketplace.publish.descriptionLabel')"
          />
          <div class="flex items-center gap-2">
            <USelect
              v-model="category"
              :items="categoryItems"
              value-key="value"
              size="sm"
              class="w-40 shrink-0"
              :aria-label="t('marketplace.publish.categoryLabel')"
            />
            <!-- The shelf is a closed set; this says what it is ON that shelf. -->
            <UInput
              v-model="subcategory"
              size="sm"
              class="min-w-0 flex-1"
              maxlength="40"
              :placeholder="t('marketplace.publish.subcategoryPlaceholder')"
              :aria-label="t('marketplace.publish.subcategoryLabel')"
            />
          </div>
          <UInput
            v-model="tagsText"
            size="sm"
            :placeholder="t('marketplace.publish.tagsPlaceholder')"
            :aria-label="t('marketplace.publish.tagsLabel')"
          />
              </div>
            </div>
          </div>
        </section>

        <!-- 5 · How it looks --------------------------------------------------- -->
        <section class="flex flex-col gap-2">
          <h3 class="text-[11px] font-semibold uppercase tracking-wide text-dimmed">
            {{ t('marketplace.publish.mediaTitle') }}
          </h3>
          <p class="text-[11px] leading-4 text-muted">{{ t('marketplace.publish.mediaHint') }}</p>

          <div v-if="media.length" class="flex flex-wrap gap-1.5">
            <div
              v-for="item in media"
              :key="item.url"
              class="group/media relative h-16 w-24 overflow-hidden rounded-md border border-default bg-elevated/40"
            >
              <img
                v-if="item.type === 'image'"
                :src="item.url"
                alt=""
                class="size-full object-cover"
                loading="lazy"
              >
              <span v-else class="flex size-full items-center justify-center">
                <UIcon name="i-lucide-clapperboard" class="size-5 text-muted" />
              </span>
              <button
                type="button"
                class="absolute right-0.5 top-0.5 flex size-5 items-center justify-center rounded-full bg-default/90 opacity-0 shadow-sm backdrop-blur transition-opacity group-hover/media:opacity-100 focus-visible:opacity-100"
                :aria-label="t('marketplace.publish.mediaRemove')"
                @click="removeMedia(item.url)"
              >
                <UIcon name="i-lucide-x" class="size-3 text-muted" />
              </button>
            </div>
          </div>

          <div v-if="media.length < MAX_ASSET_MEDIA" class="flex items-center gap-1.5">
            <UInput
              v-model="mediaUrl"
              size="sm"
              class="min-w-0 flex-1"
              type="url"
              inputmode="url"
              :placeholder="t('marketplace.publish.mediaPlaceholder')"
              :color="mediaUrl && !mediaUrlValid ? 'error' : undefined"
              :aria-label="t('marketplace.publish.mediaLabel')"
              @keydown.enter.prevent="addMedia"
            />
            <UButton
              icon="i-lucide-plus"
              color="neutral"
              variant="soft"
              size="xs"
              square
              :disabled="!canAddMedia"
              :aria-label="t('marketplace.publish.mediaAdd')"
              @click="addMedia"
            />
          </div>
          <p v-if="mediaUrl && !mediaUrlValid" class="text-[11px] leading-4 text-error">
            {{ t('marketplace.publish.mediaInvalid') }}
          </p>
        </section>

        <p class="text-[11px] leading-4 text-dimmed">
          {{ t(`marketplace.publish.privacy.${props.kind}`, t('marketplace.publish.privacyNote')) }}
        </p>
      </div>
    </template>

    <template #footer>
      <div class="flex w-full items-center gap-2">
        <p v-if="isPaid && priceValid" class="min-w-0 flex-1 truncate text-[11px] text-muted">
          {{ t('marketplace.publish.payoutSummary', {
            price: formatUsdc(price ?? 0),
            address: walletValid ? shortAddress(walletText) : '—'
          }) }}
        </p>
        <div class="ml-auto flex shrink-0 gap-2">
          <!-- Back rather than Cancel on the confirm screen: the way out of a
               review is the form you came from, not a lost draft. -->
          <UButton
            v-if="stage === 'confirm'"
            :label="t('common.back')"
            icon="i-lucide-arrow-left"
            color="neutral"
            variant="soft"
            :disabled="props.publishing"
            @click="stage = 'form'"
          />
          <UButton
            v-else
            :label="t('common.cancel')"
            color="neutral"
            variant="soft"
            :disabled="props.publishing"
            @click="emit('update:open', false)"
          />
          <UButton
            v-if="stage === 'form'"
            :label="t('marketplace.publish.review')"
            icon="i-lucide-arrow-right"
            trailing
            color="primary"
            :disabled="!canPublish"
            @click="review"
          />
          <UButton
            v-else
            :label="props.origin ? t('marketplace.publish.publishUpdate') : t('marketplace.publish.publish')"
            icon="i-lucide-share-2"
            color="primary"
            :loading="props.publishing"
            :disabled="!canPublish"
            @click="onPublish"
          />
        </div>
      </div>
    </template>
  </UiModal>
</template>

<style scoped>
/* Jump-free disclosure: 0fr → 1fr animates row height (same recipe as
   MarketplacePanel / AccountSwitcher / AgentsHarnessDrawer). Closed margin
   cancels the parent gap-3 so a hidden price section occupies no space. */
.publish-slot {
  display: grid;
  grid-template-rows: 0fr;
  opacity: 0;
  pointer-events: none;
  margin-top: -0.75rem;
  transition:
    grid-template-rows 0.34s cubic-bezier(0.22, 1, 0.36, 1),
    opacity 0.22s ease,
    margin-top 0.34s cubic-bezier(0.22, 1, 0.36, 1);
}
.publish-slot--open {
  grid-template-rows: 1fr;
  opacity: 1;
  pointer-events: auto;
  margin-top: 0;
}
.publish-slot--flush {
  margin-top: 0;
}
.publish-slot--flush.publish-slot--open {
  margin-top: 0.5rem;
}
.publish-slot-inner {
  min-height: 0;
  overflow: hidden;
}
@media (prefers-reduced-motion: reduce) {
  .publish-slot {
    transition: none;
  }
}
</style>

<script setup lang="ts">
// THE post card — every surface renders posts through this one component so
// features can't drift between them:
//   - Community panel + public /community feed: variant="row", relative time,
//     follow button, interactions.
//   - Profile pages (/<username>, in-app profile tab): variant="card", absolute
//     time, owner controls (pin/delete) behind `editable`.
//   - Post permalink /p/<id>: variant="card", read-only (no `interactive`).
//   - Explore / inbox asset modal: variant="focus" — chrome stays compact and
//     the widget/media block fills a square stage (same idea as Explore tiles).
//   - Post permalink /p/<id>: variant="panel" — the PAGE renders the asset full
//     screen, so the card is everything around it (author, caption, connector
//     chips, reactions, comments open) and none of the asset itself. The page's
//     top bar drives Save / Fork through the exposed actions below, so there is
//     still exactly one install path and one purchase gate per post.
// Self-edit (1-hour window) follows the signed-in viewer, likes/reactions/
// comments come from the injected interactions store, and widget artifacts
// carry library/canvas imports with a jump back to the dashboard.
import { notify } from '~/utils/notify'
import { textTileBackground } from '~/utils/community/postVisual'
import { PROFILE_POST_INTERACTIONS_KEY } from '~/composables/account/useProfilePostInteractions'
import { scopedThemeVarsFromSnapshot } from '~/utils/appearance/scopedTheme'
import { saveToLibrary } from '~/widgets/db'
import { artifactVersionCount, libraryInputFromArtifact, parseWidgetArtifact, resolveActiveWidgetVersion } from '~/utils/community/widgetArtifact'
import { scannableCode } from '~/widgets/files'
import { useWidgetConnectionRows, type VenueRow } from '~/composables/widgets/useWidgetConnectionRows'
import { useVenueConnectorLink } from '~/composables/connections/useVenueConnectorLink'
import { useConnections } from '~/composables/connections/useConnections'
import { publicPostUrl } from '~/utils/community/postUrl'
import { parsePostLinkArtifact } from '~/utils/community/postLink'
import { originFromFeedPost, type AssetOrigin } from '~/marketplace/assetTypes'
import { formatUsdc } from '~/marketplace/usdc'
import { POST_VISIBILITIES, POST_VISIBILITY_ICONS, asPostVisibility, type PostVisibility } from '~/utils/community/postVisibility'
import { useCommunityLive } from '~/composables/community/useCommunityLive'
import type { ReportReason } from '~/composables/community/useCommunityReport'
import type { PostCardPost, ProfileFeedMedia, WidgetArtifact } from '~/types/profileFeed'
import type { Database } from '~/types/database.types'
import { useRelativeTime } from '~/composables/ui-chrome/useRelativeTime'
import { firstFrameSrc, mediaPosterUrl } from '~/utils/community/postVideoPoster'

const props = withDefaults(defineProps<{
  post: PostCardPost
  authorName: string
  authorUsername?: string | null
  authorAvatar?: string | null
  authorCountryCode?: string | null
  authorAccentColor?: string | null
  /** Author's profile-theme snapshot (untrusted jsonb) — themes this card only. */
  authorProfileTheme?: unknown
  /**
   * card = standalone rounded card (profile surfaces);
   * row = feed row;
   * focus = asset-first modal layout — chrome stays compact, widget/media fills
   * a square stage so Explore/inbox popups match the tile (no hollow min-height).
   */
  variant?: 'card' | 'row' | 'focus' | 'panel'
  /** Panel only: the host already shows the caption as the asset (a text post on
   *  the permalink stage), so the card doesn't print it a second time. */
  hideBody?: boolean
  timeFormat?: 'absolute' | 'relative'
  /** Show likes/comments/reactions (needs the injected interactions store). */
  interactive?: boolean
  /** Owner feed management (pin/delete) — the parent owns the feed store. */
  editable?: boolean
  /** Community context: follow button for other authors. */
  showFollow?: boolean
  following?: boolean
  /** Just revealed from the "new posts" pill — glows in. */
  fresh?: boolean
  /** The host shows this post's thread itself (the asset modal's comments column),
   *  so the card renders none inline; its comment button emits `comments` instead. */
  externalComments?: boolean
}>(), {
  authorUsername: null,
  authorAvatar: null,
  authorCountryCode: null,
  authorAccentColor: null,
  variant: 'card',
  hideBody: false,
  timeFormat: 'absolute',
  interactive: false,
  editable: false,
  showFollow: false,
  following: false,
  fresh: false,
  externalComments: false
})

const emit = defineEmits<{
  delete: []
  pin: [pinned: boolean]
  follow: []
  /** externalComments: the comment button was pressed — the host's thread takes it. */
  comments: []
}>()

const { t } = useI18n({ useScope: 'global' })
const { relativeTime } = useRelativeTime(() => t('community.time.now'))
const route = useRoute()
const auth = useAuth()
const { openCommunityProfile } = useCommunity()
const { updatePostBody } = usePostEdit()
const interactions = inject(PROFILE_POST_INTERACTIONS_KEY, null)

const editing = ref(false)
// The permalink panel is the post's home: its thread is the point, not a toggle.
const showComments = ref(props.variant === 'panel')
/** Focus modal live stage — same expand/collapse as MarketplaceAssetPage. */
const previewExpanded = ref(true)

const showInteractions = computed(() => props.interactive && !!interactions)
const draft = ref('')
const saving = ref(false)

const isSelf = computed(() => !!auth.userId.value && auth.userId.value === props.post.profile_id)
/** The viewer's own widget post with no picture yet: its first live render repairs it
 *  for every reader (see CommunityWidgetPreview / useThumbnailBackfill). */
const ownWidgetBackfillId = computed(() =>
  isSelf.value && widgetArtifact.value && !widgetArtifact.value.thumbnail ? props.post.id : null
)
const isPinned = computed(() => !!props.post.pinned_at)
const wasEdited = computed(() => !!props.post.updated_at && props.post.updated_at !== props.post.created_at)

// Contact chrome (icon + private tags) sits under the Follow control. Friends
// are mutual follows; the singleton store is hydrated once for the viewer so a
// feed of cards doesn't fan out one request each.
const friendsStore = useCommunityFriends()
const isContact = computed(() =>
  !isSelf.value && friendsStore.friends.value.some((p) => p.id === props.post.profile_id)
)
onMounted(() => {
  if (!isSelf.value && auth.userId.value) void friendsStore.ensureFriendsLoaded()
})

// Per-post audience. Older snapshots may lack the column → treated as public.
const postVisibility = computed(() => asPostVisibility(props.post.visibility))

async function changeVisibility(tier: PostVisibility) {
  if (tier === postVisibility.value) return
  const { error } = await supabase
    .from('profile_posts')
    .update({ visibility: tier })
    .eq('id', props.post.id)
  if (error) {
    notify({ level: 'error', title: t('community.visibility.changeFailed') })
    return
  }
  // Same in-place mutation pattern as the reaction bar's like_count.
  props.post.visibility = tier
  notify({ level: 'success', title: t('community.visibility.changed', { tier: t(`community.visibility.${tier}`) }) })
}

// Widget posts carry a (sanitized) artifact: live preview + import buttons.
// Import bumps the install counter and re-resolves the sanitized payload
// server-side; off-dashboard surfaces get a toast action to jump to the canvas.
const supabase = useSupabaseClient<Database>()
const { deployWidgetArtifact } = useDashboards()
const widgetArtifact = computed(() => props.post.kind === 'widget' ? parseWidgetArtifact(props.post.artifact) : null)
// Link posts: the artifact is a preview snapshot of a shared URL (unfurled once
// at compose time). The card opens the original in a new tab — out of the app.
const linkArtifact = computed(() => props.post.kind === 'link' ? parsePostLinkArtifact(props.post.artifact) : null)
// Screens and workspaces are the marketplace's larger units; their attachment card
// owns its own preview + install actions (MarketplaceAssetPostAttachment).
const assetPostKind = computed<'screen' | 'workspace' | null>(() =>
  props.post.kind === 'screen' || props.post.kind === 'workspace' ? props.post.kind : null
)
const widgetVersionCount = computed(() => widgetArtifact.value ? artifactVersionCount(widgetArtifact.value) : 0)
const installCount = computed(() => props.post.install_count ?? 0)
const adding = ref(false)
const added = ref(false)
const deploying = ref(false)

// Data sources the widget references: static scan of the published code merged
// with whatever the live preview's runtime actually resolved (both keyed by the
// preview's `community:<postId>` widget id). Rendered as chips on the artifact
// header; venues the viewer hasn't connected are flagged so "why is this widget
// empty for me" is answered before (and after) importing it.
const { buildRows } = useWidgetConnectionRows()
const { openVenueConnector } = useVenueConnectorLink()
const { ensureLoaded: ensureConnectionsLoaded } = useConnections()
const connectorRows = computed(() =>
  widgetArtifact.value
    ? buildRows(
        `community:${props.post.id}`,
        // Every file: a venue referenced only in a helper module is still a venue the
        // installed widget will reach, and the chips are the reader's only warning.
        scannableCode(resolveActiveWidgetVersion(widgetArtifact.value)),
        widgetArtifact.value.connectors
      )
    : null
)
const connectorVenues = computed(() => connectorRows.value?.venues ?? [])
const customSource = computed(() => connectorRows.value?.custom ?? null)

/** Requires an account the viewer hasn't connected (keyless venues never do). */
function isMissingConnection(row: VenueRow): boolean {
  return !row.keyless && row.connections.length === 0
}
const missingVenues = computed(() => connectorVenues.value.filter(isMissingConnection))

// Connections live in IndexedDB — load them so the chips reflect this browser's
// real state even on surfaces (public feed) that never opened the dashboard.
onMounted(() => {
  if (widgetArtifact.value) void ensureConnectionsLoaded()
})

/** Away from the dashboard the imported widget is invisible — give the success
 *  toast a jump so "added" never feels like nothing happened. */
function openDashboardActions() {
  if (route.path === '/') return undefined
  return [{ label: t('community.artifact.openDashboard'), onClick: () => { void navigateTo('/') } }]
}

/** Success toast for an import. When the widget needs connections the viewer
 *  doesn't have, say so and lead with a "Connect" action — the widget still
 *  installs and renders, it just won't have live data until they connect. */
function notifyInstalled(title: string) {
  const missing = missingVenues.value
  const actions = [...(openDashboardActions() ?? [])]
  if (missing.length) {
    actions.unshift({
      label: t('community.artifact.connect'),
      onClick: () => openVenueConnector(missing[0]!.venueId)
    })
  }
  notify({
    level: 'success',
    title,
    description: missing.length
      ? t('community.artifact.missingConnections', { names: missing.map((v) => v.name).join(', ') })
      : undefined,
    // Give a notice that asks the user to act time to be read.
    duration: missing.length ? 8000 : undefined,
    actions: actions.length ? actions : undefined
  })
}

async function importArtifact(): Promise<WidgetArtifact | null> {
  try {
    const { data, error } = await supabase.rpc('community_widget_import', { p_post_id: props.post.id })
    if (!error) {
      props.post.install_count = installCount.value + 1
      const parsed = parseWidgetArtifact(data)
      if (parsed) return parsed
    }
  } catch {
    // Counter RPC unavailable — import the artifact already on screen.
  }
  return widgetArtifact.value
}

// Widget posts published since the marketplace-lineage migration carry the id of the
// asset version they announce. Installing through it is what stamps the local copy
// with its provenance, so editing and resharing continues the chain instead of
// forking a new one. Legacy posts have no asset and keep the original import path.
const { installOrPrice } = useAssetInstall()
const widgetAssetId = computed<string | null>(() => {
  const id = (props.post.artifact as { assetId?: unknown } | null)?.assetId
  return typeof id === 'string' && id ? id : null
})

// ---- Paid listings in the feed ------------------------------------------------
//
// A priced listing gets a post like any other, so it can be liked, commented on and
// reacted to — that is the whole point of 0103. What it does NOT get is its product:
// the post carries the server's locked preview (0104), so there is no code here to
// run and no code here to import. The card advertises, and the paywall is where it
// has always been, on the install RPC.
//
// `locked` is the server's word, echoed. Entitlement can also land LIVE while the
// card is on screen (another tab settles a purchase), which is what the entitlement
// stream is for.
const entitlements = useEntitlements()
const listingStamps = computed(() => {
  const artifact = props.post.artifact as
    | { locked?: unknown; priceUsdc?: unknown; rootId?: unknown }
    | null
  return {
    locked: artifact?.locked === true,
    priceUsdc: typeof artifact?.priceUsdc === 'number' ? artifact.priceUsdc : 0,
    rootId: typeof artifact?.rootId === 'string' ? artifact.rootId : null
  }
})

/** Bought since this card rendered — the stamps are a snapshot of publish time. */
const unlockedHere = ref(false)
watch(entitlements.rev, () => {
  if (listingStamps.value.rootId && entitlements.owns(listingStamps.value.rootId)) {
    unlockedHere.value = true
  }
})

const priced = computed(() => listingStamps.value.priceUsdc > 0)
const locked = computed(() => listingStamps.value.locked && !unlockedHere.value)

onMounted(() => entitlements.bind())

const gateOpen = ref(false)
const checkoutOpen = ref(false)
const pendingTarget = ref<'canvas' | 'library'>('library')

function openPurchaseGate(target: 'canvas' | 'library' = 'library') {
  if (!auth.userId.value) {
    notify({ level: 'info', title: t('marketplace.buy.errors.notSignedIn') })
    return
  }
  pendingTarget.value = target
  gateOpen.value = true
}

function continueToCheckout() {
  gateOpen.value = false
  checkoutOpen.value = true
}

/** Settled: land it where they asked. The card may still show the locked preview
 *  until refresh, so the toast says what happened. */
async function onPurchased(assetId: string) {
  unlockedHere.value = true
  if (listingStamps.value.rootId) entitlements.markPaid(listingStamps.value.rootId)
  const target = pendingTarget.value
  try {
    const { kind } = await installOrPrice(assetId, target)
    if (!kind) throw new Error('unavailable')
    props.post.install_count = installCount.value + 1
    if (target === 'library') added.value = true
    notifyInstalled(
      target === 'canvas' ? t('community.artifact.deployed') : t('community.artifact.added')
    )
  } catch {
    notify({
      level: 'error',
      title: target === 'canvas' ? t('community.artifact.deployFailed') : t('community.artifact.addFailed')
    })
  }
}

// Self-delete from surfaces without an owner toolbar (post modal, permalink,
// community feed). Same row-then-storage order as useProfileFeed.deletePost;
// realtime DELETE purges the loaded feeds, the emit lets the host surface close.
const selfDeleteOpen = ref(false)
async function confirmSelfDelete() {
  const paths = props.post.media
    .map((item) => item.storage_path)
    .filter((path): path is string => !!path)
  const { error } = await supabase.from('profile_posts').delete().eq('id', props.post.id)
  if (error) {
    notify({ level: 'error', title: t('community.post.deleteFailed') })
    return
  }
  if (paths.length) void supabase.storage.from('profile-posts').remove(paths)
  notify({ level: 'success', title: t('community.post.deleted') })
  emit('delete')
}

/** Provenance for a copy imported from THIS post (the no-asset feed path): the post
 *  author, verified server-side again at publish time via sourcePostId. Importing
 *  your own post stays unstamped — provenance to yourself is noise. */
function feedOrigin(): AssetOrigin | undefined {
  if (auth.userId.value && auth.userId.value === props.post.profile_id) return undefined
  return originFromFeedPost(props.post, props.authorUsername, Date.now())
}

async function addToLibrary() {
  if (!widgetArtifact.value || added.value || adding.value) return
  adding.value = true
  try {
    if (widgetAssetId.value) {
      // A price the card didn't know about (the author repriced while this was on
      // screen) comes back as the checkout, not as a failure.
      const { kind, payment } = await installOrPrice(widgetAssetId.value, 'library')
      if (payment) {
        openPurchaseGate('library')
        return
      }
      if (!kind) throw new Error('unavailable')
      props.post.install_count = installCount.value + 1
    } else {
      const art = await importArtifact()
      if (!art) throw new Error('no artifact')
      await saveToLibrary({ ...libraryInputFromArtifact(art), origin: feedOrigin() })
    }
    added.value = true
    notifyInstalled(t('community.artifact.added'))
  } catch {
    notify({ level: 'error', title: t('community.artifact.addFailed') })
  } finally {
    adding.value = false
  }
}

async function addToCanvas() {
  if (!widgetArtifact.value || deploying.value) return
  deploying.value = true
  try {
    if (widgetAssetId.value) {
      const { kind, payment } = await installOrPrice(widgetAssetId.value, 'canvas')
      if (payment) {
        openPurchaseGate('canvas')
        return
      }
      if (!kind) throw new Error('unavailable')
      props.post.install_count = installCount.value + 1
    } else {
      const art = await importArtifact()
      if (!art) throw new Error('no artifact')
      // Stamped with where it came from and who published it, so the copy can say
      // how it got here without pretending it started here.
      await deployWidgetArtifact(
        libraryInputFromArtifact(art),
        undefined,
        {
          source: 'community',
          at: Date.now(),
          ...(props.post.profile_id ? { authorId: props.post.profile_id } : {}),
          ...(props.authorUsername ? { authorUsername: props.authorUsername } : {})
        },
        feedOrigin()
      )
    }
    notifyInstalled(t('community.artifact.deployed'))
  } catch {
    notify({ level: 'error', title: t('community.artifact.deployFailed') })
  } finally {
    deploying.value = false
  }
}

// The card renders in its author's theme (viewer's light/dark half): scoped
// --ui-* vars on the root restyle every token utility inside. In a FEED (row) the
// theme is an accent only — a hairline and the avatar ring — because a timeline
// where every card is painted differently reads as a patchwork, not a feed. The
// author's full theme stays on their own surfaces (profile cards, permalink).
const { activeKey } = useAppearance()
const cardThemeVars = computed(() => props.variant === 'row'
  ? null
  : scopedThemeVarsFromSnapshot(props.authorProfileTheme, activeKey.value, { surface: 'profile' }))
const accentHairline = computed(() => props.variant === 'row' && props.authorAccentColor
  ? { background: `linear-gradient(90deg, transparent, ${props.authorAccentColor}, transparent)` }
  : null)

async function openAuthorProfile() {
  await openCommunityProfile(props.authorUsername)
}

const isFocus = computed(() => props.variant === 'focus')
/** The asset lives on the host's stage — render only what surrounds it. */
const isPanel = computed(() => props.variant === 'panel')

// ---- Open the widget big ------------------------------------------------------
//
// A widget in a card (a profile's Posts/Widgets tab, a feed row) renders at a
// fixed, smallish height, and there was no way to make it bigger — you could see
// that a widget was there without being able to actually USE it. The Explore
// mosaic already had the answer: clicking a tile opens the asset-first modal
// where the widget fills a square stage. This is that same gesture, on the card.
//
// Deliberately NOT routed to the marketplace the way an Explore tile is. A card
// renders on surfaces the catalogue panel does not exist on — a public profile
// page above all — where openMarketItem() is a click that does nothing at all
// (which is what it did when this first shipped). The button's promise is only
// "show me this bigger", and the asset modal keeps that promise everywhere; the
// commerce path already has its own controls on the card (Save / Add to canvas,
// and the purchase gate for a priced listing).
const expanded = ref(false)
/** Focus IS the expanded view — offering to expand it again would loop. */
const canExpand = computed(() => !isFocus.value && !isPanel.value && !!widgetArtifact.value)

function openExpanded() {
  expanded.value = true
}

const rootClass = computed(() => {
  const fresh = props.fresh ? 'post-card--fresh' : ''
  if (props.variant === 'row') {
    return [
      'post-card relative rounded-2xl border border-default bg-elevated/25 p-3.5 transition-[border-color,box-shadow,background-color] duration-200 hover:border-accented hover:bg-elevated/40',
      fresh
    ]
  }
  if (isPanel.value) {
    return ['relative flex flex-col gap-3 rounded-none border-0 bg-transparent p-4']
  }
  if (isFocus.value) {
    // Marketplace shell already pads the body; keep chrome flush and let the
    // widget stage size itself (expandable square — see below).
    return [
      'relative flex flex-col gap-3 rounded-none border-0 bg-transparent p-0',
      isPinned.value ? 'bg-primary/5' : ''
    ]
  }
  return [
    'post-card relative rounded-xl border border-default bg-elevated/25 p-3',
    isPinned.value ? 'border-primary/40 bg-primary/5' : '',
    fresh
  ]
})

const rootStyle = computed(() => ({ ...(cardThemeVars.value ?? {}) }))

// ---- Reading: long posts fold ------------------------------------------------
const BODY_FOLD_CHARS = 360
const BODY_FOLD_LINES = 7
const bodyExpanded = ref(false)
const bodyFoldable = computed(() => {
  if (isFocus.value || isPanel.value) return false
  const body = props.post.body ?? ''
  return body.length > BODY_FOLD_CHARS || body.split('\n').length > BODY_FOLD_LINES
})

// ---- Double-tap the media to like --------------------------------------------
const reactionBar = ref<{ likeOnce: () => Promise<void> } | null>(null)
const live = useCommunityLive()

function onMediaDoubleTap() {
  if (reactionBar.value) void reactionBar.value.likeOnce()
  else live.burst(props.post.id, 'like', '❤️', 'center')
}

// Compact relative time ("5m", "2h", "3d"), falling back to a date past a week.

function formatTime(value: string): string {
  // Short date + short time, never seconds: the full toLocaleString ("20/07/2026,
  // 14:34:29") is wider than the whole header in a 240px panel, and the second a
  // post landed on has never been the point.
  return props.timeFormat === 'relative'
    ? relativeTime(value)
    : new Date(value).toLocaleString(undefined, { dateStyle: 'short', timeStyle: 'short' })
}

// Overflow menu: copy the public /p/<id> permalink; report (non-owners) goes to
// the community_reports triage queue (signed-out viewers get the auth modal).
const { openAuth } = useAuthModal()
const { submitReport } = useCommunityReport()
const REPORT_REASONS: ReportReason[] = ['spam', 'harassment', 'illegal', 'sexual', 'other']

async function copyPostLink() {
  if (!navigator?.clipboard) return
  await navigator.clipboard.writeText(publicPostUrl(props.post.id))
  notify({ level: 'success', title: t('community.post.linkCopied') })
}

async function reportPost(reason: ReportReason) {
  if (!auth.userId.value) {
    // Claims can lag the live session by a beat — only prompt when truly signed out.
    if (!auth.isAuthenticated.value) openAuth('email')
    return
  }
  const { error } = await submitReport({ kind: 'post', postId: props.post.id }, reason)
  if (!error || error === 'duplicate') {
    notify({ level: 'success', title: t('community.report.sent') })
    return
  }
  if (error === 'notSignedIn') return openAuth('email')
  notify({ level: 'error', title: t('community.report.failed') })
}

const { requestSaveToBoard } = useBoardPicker()

// Cross-platform share: OS sheet + WhatsApp/Telegram/X/… as a submenu. The
// text is the post body (trimmed for messenger previews) or a generic byline.
const { shareMenuItems } = useShareMenu()

function postSharePayload() {
  const title = t('community.share.postTitle', { name: props.authorName })
  const body = props.post.body?.trim()
  return {
    url: publicPostUrl(props.post.id),
    text: body ? (body.length > 140 ? `${body.slice(0, 137)}…` : body) : title,
    title
  }
}

// Forward into Messages (a friend or a group): only for a signed-in reader, and only
// for a post others can open — a private post's link would unfurl to nothing for them.
const { openForward } = useForwardPost()
const forwardItems = computed(() => (auth.isAuthenticated.value && postVisibility.value !== 'private')
  ? [{
      label: t('community.forward.menuLabel'),
      icon: 'i-lucide-send',
      onSelect: () => {
        const payload = postSharePayload()
        openForward({ url: payload.url, preview: payload.text })
      }
    }]
  : [])

const overflowMenu = computed(() => {
  const share = [
    // Save to board is the bookmark on the action bar; keep it here only where
    // that bar isn't rendered.
    ...(showInteractions.value
      ? []
      : [{ label: t('community.post.saveToBoard'), icon: 'i-lucide-bookmark-plus', onSelect: () => requestSaveToBoard(props.post.id) }]),
    { label: t('community.post.copyLink'), icon: 'i-lucide-link', onSelect: copyPostLink },
    ...forwardItems.value,
    { label: t('community.share.share'), icon: 'i-lucide-share-2', children: shareMenuItems(postSharePayload, { copyLink: false }) }
  ]
  if (isSelf.value) {
    const visibilityChildren = POST_VISIBILITIES.map((tier) => ({
      label: t(`community.visibility.${tier}`),
      icon: POST_VISIBILITY_ICONS[tier],
      type: 'checkbox' as const,
      checked: postVisibility.value === tier,
      onSelect: () => { void changeVisibility(tier) }
    }))
    return [share, [{
      label: t('community.visibility.menuLabel'),
      icon: POST_VISIBILITY_ICONS[postVisibility.value],
      children: visibilityChildren
    }], [{
      // Own post: delete from anywhere the card renders — the modal/permalink
      // surfaces have no owner toolbar. `editable` parents own their feed store,
      // so the emit routes through them; elsewhere the card deletes itself
      // behind its own confirm.
      label: t('account.profile.feed.delete'),
      icon: 'i-lucide-trash-2',
      color: 'error' as const,
      onSelect: () => {
        if (props.editable) emit('delete')
        else selfDeleteOpen.value = true
      }
    }]]
  }
  const report = [{
    label: t('community.report.post'),
    icon: 'i-lucide-flag',
    children: REPORT_REASONS.map((reason) => ({
      label: t(`community.report.reasons.${reason}`),
      onSelect: () => reportPost(reason)
    }))
  }]
  return [share, report]
})

function startEdit() {
  editing.value = true
  draft.value = props.post.body ?? ''
}

function cancelEdit() {
  editing.value = false
  draft.value = ''
}

async function saveEdit() {
  saving.value = true
  const { error, kind, artifact } = await updatePostBody({
    id: props.post.id,
    createdAt: props.post.created_at,
    body: draft.value,
    kind: props.post.kind,
    artifact: props.post.artifact
  })
  saving.value = false
  if (error) {
    notify({ level: 'error', title: t(`community.post.editErrors.${error}`) })
    if (error === 'expired') editing.value = false
    return
  }
  props.post.body = draft.value.trim() || null
  // The edit may have re-unfurled a new link card (or dropped it) — same
  // in-place mutation pattern as like_count/visibility.
  if (kind !== undefined) props.post.kind = kind
  if (artifact !== undefined) props.post.artifact = artifact
  editing.value = false
}

function mediaAlt(item: ProfileFeedMedia, index: number): string {
  return `${props.authorName} media ${index + 1}: ${item.media_type}`
}

// Fullscreen viewer for the clicked image (null = closed). The carousel shows
// object-cover crops; the lightbox is where the photo appears whole.
const lightboxIndex = ref<number | null>(null)

// Route horizontal mouse/trackpad scrolling to the media carousel explicitly —
// sideways gestures (trackpad swipe, tilt wheel, shift+wheel) must slide the
// carousel on every surface instead of bubbling to an ancestor scroller or the
// browser's back/forward swipe. Deltas are accumulated into one-figure steps:
// scroll-snap re-snaps programmatic scrolls immediately, so pixel-wise
// `scrollLeft +=` from a snap point always springs back (a 120px tick can
// never escape a ~590px-wide figure). Stepping a full figure per gesture works
// with the snap instead of fighting it. Vertical wheel keeps scrolling the feed.
let wheelAccum = 0
let wheelCooldownUntil = 0

function onMediaWheel(event: WheelEvent) {
  const el = event.currentTarget as HTMLElement
  if (el.scrollWidth <= el.clientWidth) return
  const horizontal = Math.abs(event.deltaX) > Math.abs(event.deltaY)
  const delta = horizontal ? event.deltaX : event.shiftKey ? event.deltaY : 0
  if (!delta) return
  const atStart = el.scrollLeft <= 0 && delta < 0
  const atEnd = el.scrollLeft + el.clientWidth >= el.scrollWidth - 1 && delta > 0
  if (atStart || atEnd) {
    wheelAccum = 0
    return
  }
  event.preventDefault()
  event.stopPropagation()
  const now = Date.now()
  if (now < wheelCooldownUntil) return
  wheelAccum += delta
  if (Math.abs(wheelAccum) < 50) return
  stepCarousel(el, wheelAccum > 0 ? 1 : -1)
  wheelAccum = 0
  wheelCooldownUntil = now + 350
}

/** Scroll to the exact offset of the previous/next figure — a snap position,
 *  so the snap engine agrees with the target instead of springing back. */
function stepCarousel(el: HTMLElement, dir: 1 | -1) {
  const children = [...el.children] as HTMLElement[]
  if (!children.length) return
  const base = children[0]!.offsetLeft
  const offsets = children.map((child) => child.offsetLeft - base)
  let index = 0
  for (let i = 1; i < offsets.length; i++) {
    if (Math.abs(offsets[i]! - el.scrollLeft) < Math.abs(offsets[index]! - el.scrollLeft)) index = i
  }
  const target = offsets[Math.min(offsets.length - 1, Math.max(0, index + dir))]!
  el.scrollTo({ left: target, behavior: 'smooth' })
}

function beforeCommentsEnter(el: Element) {
  const node = el as HTMLElement
  node.style.height = '0'
  node.style.opacity = '0'
}

function commentsEnter(el: Element) {
  const node = el as HTMLElement
  node.style.height = `${node.scrollHeight}px`
  node.style.opacity = '1'
}

function afterCommentsEnter(el: Element) {
  const node = el as HTMLElement
  node.style.height = ''
}

function beforeCommentsLeave(el: Element) {
  const node = el as HTMLElement
  node.style.height = `${node.scrollHeight}px`
}

function commentsLeave(el: Element) {
  const node = el as HTMLElement
  node.style.height = '0'
  node.style.opacity = '0'
}

/** Save / Fork for a host that renders the widget itself (the permalink stage and
 *  its top bar). Same functions, same purchase gate, same toast — the card stays
 *  the one place a post's widget is installed from. */
function saveWidget() {
  if (locked.value) openPurchaseGate('library')
  else void addToLibrary()
}

function forkWidget() {
  if (locked.value) openPurchaseGate('canvas')
  else void addToCanvas()
}

const priceUsdc = computed(() => listingStamps.value.priceUsdc)

const shareItems = computed(() => [
  [{ label: t('community.post.copyLink'), icon: 'i-lucide-link', onSelect: copyPostLink }, ...forwardItems.value],
  shareMenuItems(postSharePayload, { copyLink: false })
])

defineExpose({
  saveWidget,
  forkWidget,
  locked,
  priced,
  priceUsdc,
  adding,
  added,
  deploying
})
</script>

<template>
  <article :class="rootClass" :style="rootStyle">
    <div
      v-if="isPinned && variant !== 'row'"
      class="mb-2 flex shrink-0 items-center gap-1 text-[11px] font-medium text-primary"
    >
      <UIcon name="i-lucide-pin" class="size-3" />
      <span>{{ $t('account.profile.feed.pinned') }}</span>
    </div>

    <span
      v-if="accentHairline"
      class="pointer-events-none absolute inset-x-6 top-0 h-px opacity-70"
      :style="accentHairline"
      aria-hidden="true"
    />

    <CommunityPostCardHeader
      class="mb-2.5"
      :post-id="post.id"
      :profile-id="post.profile_id"
      :created-at="post.created_at"
      :author-name="authorName"
      :author-username="authorUsername"
      :author-avatar="authorAvatar"
      :author-country-code="authorCountryCode"
      :author-accent-color="authorAccentColor"
      :time-label="formatTime(post.created_at)"
      :edited="wasEdited"
      :visibility="postVisibility"
      :view-count="variant === 'row' && showInteractions ? post.view_count : null"
      :show-follow="showFollow"
      :following="following"
      :hide-following="variant === 'row'"
      :is-self="isSelf"
      :editable="editable"
      :is-pinned="isPinned"
      :is-contact="isContact"
      :menu="overflowMenu"
      :size="variant === 'row' ? 'md' : 'sm'"
      @follow="emit('follow')"
      @pin="(pinned: boolean) => emit('pin', pinned)"
      @delete="emit('delete')"
      @edit="startEdit"
      @open-profile="openAuthorProfile"
    />

    <CommunityPostEditForm
      v-if="editing"
      v-model="draft"
      :saving="saving"
      class="shrink-0"
      @save="saveEdit"
      @cancel="cancelEdit"
    />
    <template v-else-if="post.body && !hideBody">
      <p
        class="shrink-0 whitespace-pre-wrap text-default"
        :class="[
          isFocus ? 'line-clamp-4 text-sm leading-6' : 'text-[15px] leading-relaxed',
          bodyFoldable && !bodyExpanded ? 'line-clamp-6' : ''
        ]"
      ><CommunityRichText :body="post.body" /></p>
      <button
        v-if="bodyFoldable"
        type="button"
        class="mt-1 self-start text-xs font-medium text-primary hover:underline"
        @click="bodyExpanded = !bodyExpanded"
      >{{ bodyExpanded ? t('community.post.showLess') : t('community.post.showMore') }}</button>
    </template>

    <!-- Link post: the shared URL's card — its source's logo, and its video
         playing in place when it has one (CommunityPostLinkCard). -->
    <CommunityPostLinkCard
      v-if="linkArtifact && !isPanel"
      :artifact="linkArtifact"
      :class="isFocus ? '' : 'mt-3'"
    />

    <CommunityPostMediaGrid
      v-if="post.media.length && !isPanel && !isFocus"
      class="mt-3"
      :media="post.media"
      :author-name="authorName"
      @open="(index: number) => { lightboxIndex = index }"
      @doubletap="onMediaDoubleTap"
    />

    <div
      v-if="post.media.length && isFocus"
      class="flex snap-x gap-2 overflow-x-auto"
      :class="[
        isFocus ? 'pb-0' : 'mt-3 pb-1',
        post.media.length === 1 ? '' : 'scroll-px-1'
      ]"
      @wheel="onMediaWheel"
    >
      <figure
        v-for="(item, index) in post.media"
        :key="item.id"
        class="min-w-full snap-start overflow-hidden bg-default"
        :class="[
          isFocus ? 'rounded-md' : 'rounded-lg border border-[color-mix(in_oklch,gray_40%,transparent)]',
          post.media.length === 1 ? '' : 'sm:min-w-[82%]'
        ]"
      >
        <button
          v-if="item.media_type === 'image'"
          type="button"
          class="block w-full cursor-zoom-in"
          :aria-label="t('community.mediaViewer.open')"
          @click.stop="lightboxIndex = index"
        >
          <img
            :src="item.url"
            :alt="mediaAlt(item, index)"
            class="w-full object-cover"
            :class="isFocus ? 'max-h-[min(28rem,70vw)]' : 'max-h-[520px]'"
            loading="lazy"
          >
        </button>
        <video
          v-else
          :src="mediaPosterUrl(item) ? item.url : firstFrameSrc(item.url)"
          :poster="mediaPosterUrl(item)"
          preload="metadata"
          class="w-full bg-black"
          :class="isFocus ? 'max-h-[min(28rem,70vw)]' : 'max-h-[520px]'"
          controls
          playsinline
        />
      </figure>
    </div>

    <!-- Click-to-zoom: the carousel crops (object-cover); the lightbox shows the
         photo whole. -->
    <CommunityMediaLightbox
      v-if="lightboxIndex !== null"
      :media="post.media"
      :model-value="lightboxIndex"
      @update:model-value="lightboxIndex = $event"
      @close="lightboxIndex = null"
    />

    <UiConfirmModal
      :open="selfDeleteOpen"
      :title="$t('account.profile.feed.deleteConfirmTitle')"
      :description="$t('account.profile.feed.deleteConfirmDesc')"
      :confirm-label="$t('account.profile.feed.delete')"
      @update:open="(v: boolean) => { if (!v) selfDeleteOpen = false }"
      @confirm="confirmSelfDelete"
    />

    <!-- Screen / workspace posts: the layout wireframe + install actions. Their
         artifact is a preview (no code), so there is nothing to sandbox here. -->
    <MarketplaceAssetPostAttachment
      v-if="assetPostKind && !isPanel"
      :kind="assetPostKind"
      :artifact="post.artifact"
      :install-count="installCount"
      :seller="authorName"
    />

    <!-- Focus (marketplace shell): gallery frame + expandable phone-shaped (9:16)
         stage, same as MarketplaceAssetPage. Feed/profile keep the artifact chrome card. -->
    <div
      v-if="widgetArtifact && isFocus"
      class="relative overflow-hidden rounded-lg border border-[color-mix(in_oklch,gray_40%,transparent)] bg-elevated/40"
    >
      <div
        v-if="locked"
        class="flex aspect-square flex-col items-center justify-center gap-2 bg-primary/5 px-6 py-8 text-center"
      >
        <span class="flex size-10 items-center justify-center rounded-full bg-primary/10">
          <UIcon name="i-lucide-lock" class="size-5 text-primary" />
        </span>
        <p class="flex items-center gap-1.5 text-sm font-semibold text-highlighted">
          <UiSolanaMark :size="13" />
          {{ formatUsdc(listingStamps.priceUsdc) }}
        </p>
        <p class="max-w-xs text-[11px] leading-4 text-muted">{{ t('marketplace.lockedPostHint') }}</p>
        <div class="flex items-center gap-1.5">
          <UButton
            :label="t('community.artifact.add')"
            icon="i-lucide-bookmark"
            color="neutral"
            variant="soft"
            size="xs"
            @click="openPurchaseGate('library')"
          />
          <UButton
            :label="t('community.artifact.addToCanvas')"
            icon="i-lucide-git-fork"
            color="primary"
            variant="soft"
            size="xs"
            @click="openPurchaseGate('canvas')"
          />
        </div>
      </div>
      <template v-else>
        <div
          class="relative mx-auto w-full transition-[max-width] duration-300 ease-out motion-reduce:transition-none"
          :class="previewExpanded ? 'max-w-[min(100%,45vh)]' : 'max-w-[min(100%,25vh)]'"
        >
          <div class="aspect-[9/16] w-full overflow-hidden rounded-2xl">
            <CommunityWidgetPreview
              :post-id="post.id"
              :artifact="widgetArtifact"
              compact
              eager
              :paused="!previewExpanded"
              class="size-full"
            />
          </div>
          <UTooltip
            :text="previewExpanded
              ? t('marketplace.item.minimizePreview')
              : t('marketplace.item.expandPreview')"
          >
            <UButton
              :icon="previewExpanded ? 'i-lucide-minimize-2' : 'i-lucide-maximize-2'"
              color="neutral"
              variant="soft"
              size="xs"
              square
              class="absolute right-2 top-2 z-10 shadow-sm"
              :aria-label="previewExpanded
                ? t('marketplace.item.minimizePreview')
                : t('marketplace.item.expandPreview')"
              @click="previewExpanded = !previewExpanded"
            />
          </UTooltip>
        </div>
      </template>
      <div
        v-if="locked"
        class="pointer-events-none absolute left-2 top-2 flex items-center gap-1 rounded-full bg-default/90 px-2 py-1 text-[10px] font-semibold text-primary shadow-sm backdrop-blur"
      >
        <UIcon name="i-lucide-lock" class="size-3" />
        {{ t('marketplace.item.lockedBadge') }}
      </div>
    </div>

    <!-- Focus: Save / Fork + connector chips under the gallery (marketplace
         puts install beside the title; here they sit with the post chrome).
         Panel: the same chips + counts, but Save / Fork live in the page's top
         bar (it calls the exposed actions), so they aren't offered twice. -->
    <div
      v-if="widgetArtifact && (isFocus || isPanel)"
      class="flex flex-wrap items-center gap-2"
    >
      <div
        v-if="connectorVenues.length || customSource"
        class="flex min-w-0 flex-1 flex-wrap items-center gap-1"
        :aria-label="t('widget.connections.title')"
      >
        <UTooltip
          v-for="row in connectorVenues"
          :key="row.venueId"
          :text="isMissingConnection(row)
            ? t('community.artifact.connectorMissing', { name: row.name })
            : row.name"
        >
          <button
            type="button"
            class="inline-flex max-w-full items-center gap-1 rounded-full border px-1.5 py-0.5 text-[11px] transition-colors"
            :class="isMissingConnection(row)
              ? 'border-warning/40 bg-warning/10 text-warning hover:bg-warning/15'
              : 'border-default bg-elevated/40 text-muted hover:bg-elevated'"
            @click="openVenueConnector(row.venueId)"
          >
            <span
              class="flex size-3.5 shrink-0 items-center justify-center overflow-hidden rounded-sm"
              :class="row.venue?.logoUrl
                ? row.venue.logoFit === 'contain' ? 'bg-white' : 'bg-default'
                : 'bg-elevated'"
            >
              <img
                v-if="row.venue?.logoUrl"
                :src="row.venue.logoUrl"
                :alt="row.name"
                class="size-full"
                :class="row.venue.logoFit === 'cover' ? 'object-cover' : 'object-contain p-px'"
              >
              <span v-else class="text-[8px] font-semibold text-muted">{{ row.name.charAt(0) }}</span>
            </span>
            <span class="truncate">{{ row.name }}</span>
            <UIcon
              v-if="isMissingConnection(row)"
              name="i-lucide-triangle-alert"
              class="size-3 shrink-0"
            />
          </button>
        </UTooltip>
        <UTooltip
          v-if="customSource"
          :text="customSource.hosts.length ? customSource.hosts.join(', ') : t('widget.connections.customHint')"
        >
          <span
            class="inline-flex max-w-full items-center gap-1 rounded-full border border-default bg-elevated/40 px-1.5 py-0.5 text-[11px] text-muted"
          >
            <UIcon name="i-lucide-globe" class="size-3 shrink-0" />
            <span class="truncate">{{ t('widget.connections.custom') }}</span>
          </span>
        </UTooltip>
      </div>
      <div class="flex shrink-0 items-center gap-1" :class="isPanel ? '' : 'ml-auto'">
        <p class="mr-1 text-[11px] text-dimmed">
          {{ t('community.artifact.versions', { n: widgetVersionCount }) }}<template v-if="installCount"> · {{ t('community.artifact.installs', { n: installCount }) }}</template><template v-if="priced"> · <span class="font-medium text-primary">{{ locked ? formatUsdc(listingStamps.priceUsdc) : t('marketplace.owned') }}</span></template>
        </p>
        <template v-if="!isPanel">
          <UTooltip :text="t('community.artifact.addToCanvas')">
            <UButton
              icon="i-lucide-git-fork"
              color="neutral"
              variant="ghost"
              size="3xs"
              :loading="deploying"
              :aria-label="t('community.artifact.addToCanvas')"
              @click="locked ? openPurchaseGate('canvas') : addToCanvas()"
            />
          </UTooltip>
          <UButton
            :icon="added ? 'i-lucide-check' : 'i-lucide-bookmark'"
            :label="added ? t('community.artifact.addedShort') : t('community.artifact.add')"
            :color="added ? 'neutral' : 'primary'"
            :variant="added ? 'subtle' : locked ? 'solid' : 'soft'"
            size="3xs"
            :loading="adding"
            :disabled="added"
            @click="locked ? openPurchaseGate('library') : addToLibrary()"
          />
        </template>
      </div>
    </div>

    <div
      v-else-if="widgetArtifact"
      class="post-widget mt-3 overflow-hidden rounded-2xl"
    >
      <!-- The widget is the post: a PHONE-SHAPED (9:16) stage as tall as the viewport
           allows, on a blurred wash of its own picture (generated art without one), with
           only a thin caption under it — no frame, no box around the box. -->
      <div
        class="post-widget-stage relative flex justify-center overflow-hidden px-2 py-3 sm:py-4"
        :style="widgetArtifact.thumbnail ? undefined : { background: textTileBackground(post.id, authorAccentColor) }"
        data-testid="post-widget-stage"
      >
        <img
          v-if="widgetArtifact.thumbnail"
          :src="widgetArtifact.thumbnail"
          alt=""
          aria-hidden="true"
          class="phone-backdrop pointer-events-none absolute inset-0 size-full object-cover"
        >
        <div class="post-widget-phone relative aspect-[9/16] h-[min(600px,72vh)] max-w-full overflow-hidden rounded-2xl bg-default">
          <!-- Locked: the pitch, and nothing that could be reassembled into the widget.
               There is no sandbox here because there is no code here — the preview the
               server sent for an unpaid viewer carries none. -->
          <div
            v-if="locked"
            class="flex size-full flex-col items-center justify-center gap-2 bg-gradient-to-b from-primary/10 to-transparent px-4 text-center"
          >
            <span class="flex size-11 items-center justify-center rounded-2xl bg-primary/15 shadow-inner">
              <UIcon name="i-lucide-lock" class="size-5 text-primary" />
            </span>
            <p class="flex items-center gap-1.5 text-base font-semibold text-highlighted">
              <UiSolanaMark :size="14" />
              {{ formatUsdc(listingStamps.priceUsdc) }}
            </p>
            <p class="max-w-xs text-[11px] leading-4 text-muted">{{ t('marketplace.lockedPostHint') }}</p>
          </div>
          <!-- The live widget. Expand fades in on hover so it doesn't sit on top of
               the widget's own UI; always reachable by keyboard. -->
          <div v-else class="group/widget relative size-full">
            <CommunityWidgetPreview
              :post-id="post.id"
              :artifact="widgetArtifact"
              :backfill-post-id="ownWidgetBackfillId"
              class="size-full"
            />
            <UTooltip v-if="canExpand" :text="t('community.artifact.openBigger')">
              <UButton
                icon="i-lucide-expand"
                color="neutral"
                variant="solid"
                size="xs"
                :aria-label="t('community.artifact.openBigger')"
                class="absolute right-2 top-2 z-10 rounded-full opacity-0 shadow-lg backdrop-blur transition-opacity group-hover/widget:opacity-100 focus-visible:opacity-100"
                @click.stop.prevent="openExpanded"
              />
            </UTooltip>
          </div>
        </div>
      </div>
      <!-- One quiet caption: what it is, what it talks to, and Save / Fork. The post's
           header already names the author, so the widget's own name stays small. -->
      <div class="flex items-center gap-2 px-1 pb-0.5 pt-2">
        <div class="min-w-0 flex-1">
          <p class="truncate text-xs font-medium text-default">{{ widgetArtifact.title }}</p>
          <p class="flex min-w-0 items-center gap-1 truncate text-[11px] text-dimmed">
            <span>{{ t('community.artifact.versions', { n: widgetVersionCount }) }}</span>
            <template v-if="installCount"><span aria-hidden="true">·</span><span>{{ t('community.artifact.installs', { n: installCount }) }}</span></template>
            <template v-if="priced"><span aria-hidden="true">·</span><span class="font-medium text-primary">{{ locked ? formatUsdc(listingStamps.priceUsdc) : t('marketplace.owned') }}</span></template>
          </p>
        </div>
        <!-- Data sources as a logo stack; a missing connection gets a warning dot. -->
        <div
          v-if="connectorVenues.length || customSource"
          class="flex shrink-0 items-center -space-x-1.5"
          :aria-label="t('widget.connections.title')"
        >
          <UTooltip
            v-for="row in connectorVenues.slice(0, 4)"
            :key="row.venueId"
            :text="isMissingConnection(row)
              ? t('community.artifact.connectorMissing', { name: row.name })
              : row.name"
          >
            <button
              type="button"
              class="relative flex size-6 items-center justify-center overflow-hidden rounded-full ring-2 ring-[var(--ui-bg)] transition-transform hover:z-10 hover:scale-110"
              :class="row.venue?.logoUrl
                ? row.venue.logoFit === 'contain' ? 'bg-white' : 'bg-default'
                : 'bg-elevated'"
              :aria-label="row.name"
              @click="openVenueConnector(row.venueId)"
            >
              <img
                v-if="row.venue?.logoUrl"
                :src="row.venue.logoUrl"
                :alt="row.name"
                class="size-full"
                :class="row.venue.logoFit === 'cover' ? 'object-cover' : 'object-contain p-0.5'"
              >
              <span v-else class="text-[9px] font-semibold text-muted">{{ row.name.charAt(0) }}</span>
              <span
                v-if="isMissingConnection(row)"
                class="absolute right-0 top-0 size-2 rounded-full bg-warning ring-1 ring-[var(--ui-bg)]"
              />
            </button>
          </UTooltip>
          <UTooltip
            v-if="customSource"
            :text="customSource.hosts.length ? customSource.hosts.join(', ') : t('widget.connections.customHint')"
          >
            <span class="flex size-6 items-center justify-center rounded-full bg-elevated text-muted ring-2 ring-[var(--ui-bg)]">
              <UIcon name="i-lucide-globe" class="size-3.5" />
            </span>
          </UTooltip>
        </div>
        <!-- Save / Fork always. Locked listings open the purchase gate first. -->
        <div class="flex shrink-0 items-center gap-1">
          <UTooltip :text="t('community.artifact.addToCanvas')">
            <UButton
              icon="i-lucide-git-fork"
              color="neutral"
              variant="ghost"
              size="xs"
              class="rounded-full"
              :loading="deploying"
              :aria-label="t('community.artifact.addToCanvas')"
              @click="locked ? openPurchaseGate('canvas') : addToCanvas()"
            />
          </UTooltip>
          <UButton
            :icon="added ? 'i-lucide-check' : 'i-lucide-bookmark'"
            :label="added ? t('community.artifact.addedShort') : t('community.artifact.add')"
            :color="added ? 'neutral' : 'primary'"
            :variant="added ? 'subtle' : locked ? 'solid' : 'soft'"
            size="xs"
            class="rounded-full"
            :loading="adding"
            :disabled="added"
            @click="locked ? openPurchaseGate('library') : addToLibrary()"
          />
        </div>
      </div>
    </div>

    <!-- The widget, big enough to use — the same asset-first shell an Explore
         tile opens. Mounted with the card (and driven by `open`) rather than
         created on click: a modal that first appears with open already true
         never runs its open transition, so the click did nothing at all. It
         costs nothing while shut — a closed UiModal renders no DOM. -->
    <CommunityPostAssetModal
      v-if="canExpand"
      v-model:open="expanded"
      :post="post"
      :author-name="authorName"
      :author-username="authorUsername"
      :author-avatar="authorAvatar"
      :author-country-code="authorCountryCode"
      :author-accent-color="authorAccentColor"
      :author-profile-theme="authorProfileTheme"
    />

    <!-- Paid listing: warning gate, then checkout. Mounted only for priced posts. -->
    <MarketplacePurchaseGateModal
      v-if="priced && widgetAssetId"
      v-model:open="gateOpen"
      kind="widget"
      :title="widgetArtifact?.title ?? ''"
      :seller="authorName"
      :price-usdc="listingStamps.priceUsdc"
      :intent="pendingTarget"
      @continue="continueToCheckout"
    />
    <MarketplaceCheckoutModal
      v-if="priced && widgetAssetId"
      v-model:open="checkoutOpen"
      :asset-id="widgetAssetId"
      kind="widget"
      :title="widgetArtifact?.title ?? ''"
      :seller="authorName"
      :price-usdc="listingStamps.priceUsdc"
      @purchased="onPurchased"
    />

    <CommunityReactionBar
      v-if="showInteractions"
      ref="reactionBar"
      :post="post"
      :comment-count="post.comment_count"
      :view-count="variant === 'row' ? null : post.view_count"
      :comments-active="showComments || externalComments"
      class="shrink-0 text-dimmed"
      :class="isFocus ? '' : variant === 'row' ? '-mx-1.5 mt-2.5' : 'mt-2'"
      @comments="externalComments ? emit('comments') : (showComments = !showComments)"
    >
      <template #after-like>
        <CommunityLikers kind="post" :id="post.id" :count="post.like_count" />
      </template>
      <template #trailing>
        <div class="ml-auto flex items-center gap-0.5">
          <UDropdownMenu :items="shareItems" :content="{ align: 'end' }">
            <UButton
              icon="i-lucide-send"
              color="neutral"
              variant="ghost"
              size="xs"
              square
              class="rounded-full"
              :aria-label="t('community.share.share')"
            />
          </UDropdownMenu>
          <!-- Save-to-board as a first-class action: the flagship pin flow
               shouldn't hide in the overflow menu (which also can't fire inside
               the Explore post modal — nested Reka menu/dialog dismissal race). -->
          <UButton
            icon="i-lucide-bookmark-plus"
            color="neutral"
            variant="ghost"
            size="xs"
            square
            class="rounded-full"
            :aria-label="t('community.post.saveToBoard')"
            @click="requestSaveToBoard(post.id)"
          />
        </div>
      </template>
    </CommunityReactionBar>

    <Transition
      v-if="showInteractions && !externalComments"
      name="comments-panel"
      @before-enter="beforeCommentsEnter"
      @enter="commentsEnter"
      @after-enter="afterCommentsEnter"
      @before-leave="beforeCommentsLeave"
      @leave="commentsLeave"
    >
      <CommunityComments
        v-if="showComments"
        :post-id="post.id"
        class="comments-panel shrink-0"
        :class="isFocus ? 'max-h-[min(40vh,320px)] overflow-y-auto' : ''"
      />
    </Transition>

    <!-- Everyone's reactions, live, over the post (and the viewer's own taps). -->
    <!-- With the thread open (under the card or in the modal's column) a new comment
         is announced in the composer instead of floating a 💬 over the post. -->
    <CommunityReactionBurst
      v-if="showInteractions"
      :post-id="post.id"
      :origin="isFocus ? 'center' : 'bar'"
      :show-comments="!(showComments || externalComments)"
    />
  </article>
</template>

<style scoped>
/* The feed's widget stage: a phone (9:16) lifted off the blurred wash behind it. */
.post-widget-phone {
  box-shadow:
    0 0 0 1px rgb(255 255 255 / 0.14),
    0 18px 40px -18px rgb(0 0 0 / 0.55);
}

/* Clips the height transition. `clip`, not `hidden`: hidden makes the panel a
   scroll container, which pins the thread's sticky "new comments" pill to the
   panel (where it never sticks) instead of to whatever really scrolls the post. */
.comments-panel {
  overflow: hidden;
  overflow: clip;
}

/* Revealed from the "new posts" pill: a short accent glow that settles. */
.post-card--fresh {
  animation: post-fresh 1.6s cubic-bezier(0.22, 1, 0.36, 1);
}

@keyframes post-fresh {
  0% {
    box-shadow: 0 0 0 0 color-mix(in oklch, var(--ui-primary) 0%, transparent);
    transform: translateY(-6px);
    opacity: 0.4;
  }
  25% {
    box-shadow: 0 0 0 3px color-mix(in oklch, var(--ui-primary) 35%, transparent);
    transform: translateY(0);
    opacity: 1;
  }
  100% {
    box-shadow: 0 0 0 0 color-mix(in oklch, var(--ui-primary) 0%, transparent);
  }
}

@media (prefers-reduced-motion: reduce) {
  .post-card--fresh {
    animation: none;
  }
}

.comments-panel-enter-active,
.comments-panel-leave-active {
  transition: height 240ms cubic-bezier(0.22, 1, 0.36, 1), opacity 180ms ease, transform 240ms cubic-bezier(0.22, 1, 0.36, 1);
}
</style>

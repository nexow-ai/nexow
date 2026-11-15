<script setup lang="ts">
// A profile, rendered the same way wherever it is opened.
//
// Three hosts share this component:
//   · /<username>            — the public page (SSR snapshot + live room around it)
//   · Account → Profile      — your own profile inside the app panel
//   · Community profile peek — someone else's profile, slid over the panel
//
// The public page is the reference: hero (banner, identity, social stats, the
// Connect/Follow/Message row) then the tab set — Posts, Widgets, Activity,
// Dashboards, Boards. Activity carries marketplace events plus this profile's
// comments and likes. The panel gets exactly that at panel scale, plus, on
// your own profile, in-place editing and board creation. Owner-only surfaces
// with no public equivalent — the answer Inbox, connection Requests, Saved
// links — live in Account → Inbox instead.
//
// Data comes from the same snapshot endpoint the page SSRs (`managed` hosts
// hand theirs down; the panel fetches its own). Posts are seeded from the
// snapshot for an instant paint, then refreshed through the RLS-filtered client
// so a signed-in follower — or the owner — sees the posts the anonymous
// snapshot cannot carry.
import { notify } from '~/utils/notify'
import { parseBoardLinkMeta } from '~/utils/community/boardLink'
import { parseWidgetArtifact } from '~/utils/community/widgetArtifact'
import { parsePostArtifact } from '~/utils/community/postArtifact'
import { scopedThemeVarsFromSnapshot } from '~/utils/appearance/scopedTheme'
import { useAppearance } from '~/composables/settings/useAppearance'
import {
  PROFILE_POST_INTERACTIONS_KEY,
  useProfilePostInteractions
} from '~/composables/account/useProfilePostInteractions'
import type { ProfileTab } from '~/utils/profile/tabs'
import type { ReportReason } from '~/composables/community/useCommunityReport'
import type { Database } from '~/types/database.types'
import type { BoardWithItems } from '~/types/boards'
import type { CommunityFeedItem, ProfileFeedPost, PublicProfile, PublicProfileSnapshot } from '~/types/profileFeed'

const props = withDefaults(defineProps<{
  /** Handle to show. Empty is tolerated on your own profile before you pick one. */
  username?: string | null
  /** Resolved profile row when the host already owns it (the page's live row,
   *  the You tab's auth profile). Authoritative when `managed` or `own`. */
  profile?: PublicProfile | null
  /** Snapshot the host already fetched (the page SSRs it). */
  snapshot?: PublicProfileSnapshot | null
  /** The host owns the snapshot — never self-fetch. */
  managed?: boolean
  loading?: boolean
  /** 'page' = the centered public column · 'panel' = the side panel, same
   *  layout one size down. */
  variant?: 'page' | 'panel'
  /** The viewer's own profile inside the app: composer, private boards and the
   *  owner tabs (Inbox / Requests / Saved). */
  own?: boolean
  /** Controlled tab + board (the page mirrors both in the URL). */
  tab?: ProfileTab | null
  boardId?: string | null
}>(), {
  username: '',
  profile: null,
  snapshot: null,
  managed: false,
  loading: false,
  variant: 'page',
  own: false,
  tab: null,
  boardId: null
})

const emit = defineEmits<{
  'update:tab': [tab: ProfileTab]
  'update:boardId': [id: string | null]
  /** Own profile: open the in-place profile editor (the host renders it). */
  edit: []
}>()

const { t } = useI18n({ useScope: 'global' })
const auth = useAuth()
const { openAuth } = useAuthModal()
const supabase = useSupabaseClient<Database>()
const { openMarketItem } = useMarketplacePanel()
const { openMessagesWith } = useMessagesPopup()
const { submitReport } = useCommunityReport()

const panel = computed(() => props.variant === 'panel')
const contentClass = computed(() => (panel.value ? 'px-2 py-2' : 'px-4 py-4 sm:px-6'))

// Someone else's profile inside a panel wears their theme through SCOPED vars —
// the page retints the whole document (useProfilePageTheme), which a panel over
// your dashboard must never do. Your own profile keeps your theme.
const { activeKey } = useAppearance()
const themeVars = computed(() =>
  panel.value && !props.own
    ? scopedThemeVarsFromSnapshot(profile.value?.profile_theme, activeKey.value, { surface: 'profile' })
    : undefined
)
const handle = computed(() => (props.username ?? '').replace(/^@/, '').trim().toLowerCase())

// --- snapshot ---------------------------------------------------------------
// shallowRef, not ref: the snapshot is replaced wholesale, and deep-unwrapping
// a payload that reaches the recursive Json type blows TS's instantiation depth.
const fetched = shallowRef<PublicProfileSnapshot | null>(null)
const fetching = ref(false)
/** The handle the last fetch settled on — an unknown profile resolves to a null
 *  snapshot, which must read as "answered", not as "still loading". */
const resolvedHandle = ref<string | null>(null)
let fetchSeq = 0

async function loadSnapshot(target: string) {
  const seq = ++fetchSeq
  fetching.value = true
  try {
    const data = await $fetch<PublicProfileSnapshot>(`/api/public-profile/${encodeURIComponent(target)}`)
    if (seq !== fetchSeq) return
    fetched.value = data
  } catch {
    if (seq !== fetchSeq) return
    fetched.value = null
  } finally {
    if (seq === fetchSeq) {
      fetching.value = false
      resolvedHandle.value = target
    }
  }
}

watch(handle, (target) => {
  if (props.managed || !import.meta.client) return
  fetchSeq++
  fetched.value = null
  fetching.value = false
  resolvedHandle.value = target ? null : target
  if (target) void loadSnapshot(target)
}, { immediate: true })

const snapshot = computed<PublicProfileSnapshot | null>(() =>
  (props.managed ? props.snapshot : fetched.value) ?? null
)

// The host owns the profile row on the page (SSR + its own realtime) and on the
// You tab (the auth store) — only the peek subscribes from here.
const ownsProfileRow = computed(() => props.managed || props.own)
const { profile: liveProfile } = useProfileRealtime(
  () => (ownsProfileRow.value ? null : snapshot.value?.profile ?? null)
)
const profile = computed<PublicProfile | null>(() =>
  ownsProfileRow.value
    ? props.profile
    : liveProfile.value ?? snapshot.value?.profile ?? null
)
const profileId = computed(() => profile.value?.id ?? null)
const loading = computed(() => {
  if (props.loading) return true
  if (profile.value) return false
  if (props.managed) return false
  return fetching.value || (!!handle.value && resolvedHandle.value !== handle.value)
})

// --- social state -----------------------------------------------------------
const postsCount = ref(0)
const followersCount = ref(0)
const followingCount = ref(0)

/** Profile whose exact (RLS-aware) counts already landed — the snapshot's own
 *  numbers are the signed-out tier, and it can resolve AFTER loadCounts on the
 *  You tab / the lazy client fetch. Without this guard it clobbers them. */
const exactCountsFor = ref<string | null>(null)

watch(() => snapshot.value?.counts, (counts) => {
  if (!counts) return
  if (exactCountsFor.value && exactCountsFor.value === profileId.value) return
  postsCount.value = counts.posts
  followersCount.value = counts.followers
  followingCount.value = counts.following
}, { immediate: true })

const social = useProfileFollow(profileId, followersCount)
const mutual = useMutualConnections()
watch([profileId, () => auth.userId.value], ([id]) => { void mutual.load(id ? [id] : []) }, { immediate: true })
const isSelf = computed(() => social.isSelf.value || props.own)

let countsSeq = 0
async function loadCounts(id: string) {
  const seq = ++countsSeq
  const [posts, followers, following] = await Promise.all([
    supabase.from('profile_posts').select('id', { count: 'exact', head: true }).eq('profile_id', id),
    supabase.from('profile_follows').select('follower_id', { count: 'exact', head: true }).eq('following_id', id),
    supabase.from('profile_follows').select('follower_id', { count: 'exact', head: true }).eq('follower_id', id)
  ])
  if (seq !== countsSeq) return
  postsCount.value = posts.count ?? feed.posts.value.length
  followersCount.value = followers.count ?? 0
  followingCount.value = following.count ?? 0
  exactCountsFor.value = id
}

watch(profileId, (id) => {
  if (!id) {
    countsSeq++
    exactCountsFor.value = null
    postsCount.value = 0
    followersCount.value = 0
    followingCount.value = 0
    return
  }
  if (import.meta.client) void loadCounts(id).catch(() => {})
}, { immediate: true })

async function onFollow() {
  const { error } = await social.toggleFollow()
  if (error === 'notSignedIn') return openAuth('email')
  if (error) notify({ level: 'error', title: t('community.actions.followFailed') })
}

// --- connection request -----------------------------------------------------
const connectionRequests = useConnectionRequests()
const connectModalOpen = ref(false)
const connectPending = ref(false)
useConnectionRequestsLive()

const outgoingRequest = computed(() => connectionRequests.outgoingTo(profileId.value))
const incomingRequest = computed(() => connectionRequests.incomingFrom(profileId.value))

watch(outgoingRequest, (next, prev) => {
  if (prev && !next && profileId.value) void social.reload()
})

// Mutual follow IS the connected state: canDm means they follow the viewer,
// `following` means the viewer follows them.
const connectState = computed<'none' | 'pendingOut' | 'pendingIn' | 'connected'>(() => {
  if (social.following.value && social.canDm.value) return 'connected'
  if (outgoingRequest.value) return 'pendingOut'
  if (incomingRequest.value) return 'pendingIn'
  return 'none'
})

function onConnect() {
  if (!auth.isAuthenticated.value) return openAuth('email')
  connectModalOpen.value = true
}

async function onWithdrawConnect() {
  const request = outgoingRequest.value
  if (!request || connectPending.value) return
  connectPending.value = true
  const { error } = await connectionRequests.cancel(request)
  connectPending.value = false
  if (error === 'notSignedIn') return
  if (error) notify({ level: 'error', title: t(`community.connect.errors.${error}`) })
}

async function onAcceptConnect() {
  const request = incomingRequest.value
  if (!request || connectPending.value) return
  connectPending.value = true
  const { error } = await connectionRequests.respond(request, true)
  connectPending.value = false
  if (error === 'notSignedIn') return
  if (error) {
    notify({ level: 'error', title: t(`community.connect.errors.${error}`) })
    return
  }
  // Both follows just landed server-side.
  followersCount.value += 1
  followingCount.value += 1
  await social.reload()
  notify({
    level: 'success',
    title: t('community.connect.accepted', { name: profile.value?.display_name || profile.value?.username || '' })
  })
}

function onMessage() {
  const target = profile.value
  if (!target) return
  openMessagesWith({
    id: target.id,
    username: target.username,
    display_name: target.display_name,
    avatar_url: target.avatar_url
  })
}

async function onReport(reason: ReportReason) {
  if (!auth.userId.value) {
    // Claims can lag the live session by a beat — only prompt when truly signed out.
    if (!auth.isAuthenticated.value) openAuth('email')
    return
  }
  const target = profileId.value
  if (!target) return
  const { error } = await submitReport({ kind: 'profile', profileId: target }, reason)
  if (!error || error === 'duplicate') {
    notify({ level: 'success', title: t('community.report.sent') })
    return
  }
  notify({ level: 'error', title: t('community.report.failed') })
}

const blockConfirmOpen = ref(false)

async function onBlockConfirmed() {
  blockConfirmOpen.value = false
  const { error } = await social.blockProfile()
  if (error === 'notSignedIn') return openAuth('email')
  if (error) notify({ level: 'error', title: t('account.profile.hero.blockFailed') })
  else notify({ level: 'success', title: t('account.profile.hero.blocked') })
}

// Followers / Following lists behind the hero counts.
type RelationsKind = 'followers' | 'following'
const relationsOpen = ref(false)
const relationsKind = ref<RelationsKind>('followers')

function openRelations(kind: RelationsKind) {
  relationsKind.value = kind
  relationsOpen.value = true
}

function onRelationFollowChanged({ following }: { personId: string, following: boolean }) {
  if (!isSelf.value) return
  followingCount.value = Math.max(0, followingCount.value + (following ? 1 : -1))
}

// --- posts ------------------------------------------------------------------
const feed = useProfileFeed()
const postSearch = useProfilePostSearch(() => profileId.value)

// Seed from the snapshot for the first paint, then re-read through the client so
// visibility tiers the anonymous snapshot cannot ship (followers/friends/own
// private posts) appear for the viewers allowed to see them.
watch(profileId, async (id) => {
  postSearch.clear()
  if (!id || !profile.value) return
  const seed = snapshot.value?.posts
  if (seed) feed.setInitialProfile(profile.value, seed)
  if (!import.meta.client) return
  if (!seed || auth.isAuthenticated.value) await feed.loadProfile(profile.value)
}, { immediate: true })

// A snapshot that lands after the profile (the panel fetches both, the owner
// starts from the auth row) still seeds an empty feed.
watch(() => snapshot.value?.posts, (posts) => {
  if (!posts || !profile.value || feed.posts.value.length) return
  feed.setInitialProfile(profile.value, posts)
})

const pinnedPosts = computed(() => feed.posts.value.filter((post) => post.pinned_at))
const regularPosts = computed(() => feed.posts.value.filter((post) => !post.pinned_at))

const pendingDeletePost = ref<ProfileFeedPost | null>(null)

async function confirmDeletePost() {
  const target = pendingDeletePost.value
  if (!target) return
  const { error } = await feed.deletePost(target)
  if (error) {
    notify({ level: 'error', title: t('account.profile.feed.deleteFailed'), description: error })
    return
  }
  postSearch.results.value = postSearch.results.value.filter((post) => post.id !== target.id)
}

async function onPinPost(post: ProfileFeedPost, pinned: boolean) {
  const { error } = await feed.setPinned(post, pinned)
  if (error) notify({ level: 'error', title: t('account.profile.feed.pinFailed'), description: error })
}

function onPosted() {
  const target = profile.value
  if (target) void feed.loadProfile(target)
}

const authorProps = computed(() => ({
  authorName: profile.value?.display_name || profile.value?.username || t('community.post.unnamed'),
  authorUsername: profile.value?.username ?? null,
  authorAvatar: profile.value?.avatar_url ?? null,
  authorCountryCode: profile.value?.show_country_on_posts ? profile.value?.country_code ?? null : null,
  authorAccentColor: profile.value?.show_accent_on_posts ? profile.value?.accent_color ?? null : null,
  authorProfileTheme: profile.value?.profile_theme
}))

// The Posts and Widgets tabs are the Discover mosaic: the profile's posts as
// phone-shaped cards. A card reads a feed row (author fields, parsed artifact), so
// each post is dressed in the profile's own identity. The counters stay on the post
// itself — getters, not copies — so a like on a card (the interactions store writes
// `like_count` on what it is handed) moves the number on every card showing it.
function toCard(post: ProfileFeedPost): CommunityFeedItem {
  const owner = profile.value
  const author = authorProps.value
  return {
    id: post.id,
    profile_id: post.profile_id,
    body: post.body,
    kind: post.kind,
    artifact: parsePostArtifact(post.kind, post.artifact),
    visibility: post.visibility ?? 'public',
    created_at: post.created_at,
    updated_at: post.updated_at,
    pinned_at: post.pinned_at ?? null,
    get like_count() { return post.like_count },
    set like_count(value: number) { post.like_count = value },
    get comment_count() { return post.comment_count },
    set comment_count(value: number) { post.comment_count = value },
    get install_count() { return post.install_count },
    get view_count() { return post.view_count },
    author_username: owner?.username ?? null,
    author_display_name: owner?.display_name ?? null,
    author_avatar_url: owner?.avatar_url ?? null,
    author_country_code: author.authorCountryCode,
    author_accent_color: author.authorAccentColor,
    author_profile_theme: owner?.profile_theme ?? null,
    liked_by_viewer: false,
    following_author: false,
    media: post.media,
    reaction_counts: post.reaction_counts
  }
}

/** Pinned first, then newest — or, while searching, the hits. */
const postCards = computed<CommunityFeedItem[]>(() =>
  postSearch.active.value
    ? postSearch.results.value.map(toCard)
    : [...pinnedPosts.value, ...regularPosts.value].map(toCard)
)

const postsEmptyText = computed(() => {
  if (postSearch.active.value) return t('community.search.empty')
  return props.own ? t('account.profile.feed.emptyOwner') : t('account.profile.hero.emptyPosts')
})

/** A card hands back its feed row; pin / delete act on the post it came from. */
function sourcePost(card: CommunityFeedItem): ProfileFeedPost | null {
  return feed.posts.value.find((post) => post.id === card.id)
    ?? postSearch.results.value.find((post) => post.id === card.id)
    ?? null
}

function onPinCard(card: CommunityFeedItem, pinned: boolean) {
  const post = sourcePost(card)
  if (post) void onPinPost(post, pinned)
}

function onDeleteCard(card: CommunityFeedItem) {
  pendingDeletePost.value = sourcePost(card)
}

// --- activity (comments + likes; marketplace feed is separate below) --------
const activity = useProfileActivity()

// One interactions store for everything on screen: the feed, search hits and
// the activity tiles.
const interactionIds = computed(() => {
  const ids: string[] = []
  const seen = new Set<string>()
  const add = (id: string) => {
    if (seen.has(id)) return
    seen.add(id)
    ids.push(id)
  }
  for (const post of feed.posts.value) add(post.id)
  for (const post of postSearch.results.value) add(post.id)
  for (const item of activity.items.value) add(item.post_id)
  return ids
})
provide(PROFILE_POST_INTERACTIONS_KEY, useProfilePostInteractions(interactionIds))

// --- boards -----------------------------------------------------------------
const boardsStore = useProfileBoards()

const snapshotBoards = computed<BoardWithItems[]>(() =>
  (snapshot.value?.boards ?? []).map((entry) => ({
    board: entry.board,
    items: entry.items.map((item) => ({
      ...item,
      artifact: item.kind === 'widget' ? parseWidgetArtifact(item.artifact) : null,
      meta: item.kind === 'link' ? parseBoardLinkMeta(item.meta) : null
    }))
  }))
)

// Your own boards come from the store, not the public snapshot: private boards
// are yours to see, and the board editor writes through it.
const ownBoards = computed<BoardWithItems[]>(() =>
  boardsStore.boards.value.map((board) => ({ board, items: boardsStore.itemsFor(board.id) }))
)

const boards = computed<BoardWithItems[]>(() => (props.own ? ownBoards.value : snapshotBoards.value))

watch(() => [props.own, auth.userId.value] as const, ([own, uid]) => {
  if (!import.meta.client || !own || !uid) return
  void boardsStore.loadOwnBoards()
  // Boards are the one surface whose writes usually happen on the OTHER device
  // (the phone's share sheet → /share), so keep them live while this is up.
  boardsStore.startBoardsFeed(uid)
}, { immediate: true })

onBeforeUnmount(() => {
  if (props.own) boardsStore.stopBoardsFeed()
})

const localBoardId = ref<string | null>(null)
const activeBoardId = computed(() => props.boardId ?? localBoardId.value)
const activeBoard = computed(() =>
  boards.value.find((entry) => entry.board.id === activeBoardId.value)
  ?? boards.value.find((entry) => entry.board.is_featured)
  ?? boards.value[0]
  ?? null
)

function selectBoard(id: string | null) {
  localBoardId.value = id
  emit('update:boardId', id)
}

// Keep the selection on a board that still exists.
watch([boards, activeBoardId], ([list, current]) => {
  if (!list.length) return
  const resolved = activeBoard.value?.board.id ?? null
  if (current !== resolved) selectBoard(resolved)
}, { immediate: true })

// Load the owner's items when the SELECTED BOARD changes — the public snapshot
// ships items already. Keyed on the id, never on the boards array: loadItems
// rewrites the items map, which would re-trigger a watcher that reads it.
watch(
  () => (props.own ? activeBoard.value?.board.id ?? null : null),
  (id) => {
    if (id) void boardsStore.loadItems(id)
  },
  { immediate: true }
)

// Inline board creation (owner).
const createOpen = ref(false)
const newBoardTitle = ref('')
const creatingBoard = ref(false)

async function createBoard() {
  if (creatingBoard.value || !newBoardTitle.value.trim()) return
  creatingBoard.value = true
  const { board, error } = await boardsStore.createBoard(newBoardTitle.value)
  creatingBoard.value = false
  if (error === 'notSignedIn') return
  if (error || !board) {
    notify({ level: 'error', title: t('community.boards.createFailed') })
    return
  }
  newBoardTitle.value = ''
  createOpen.value = false
  selectTab('boards')
  selectBoard(board.id)
}

// --- shared dashboards ------------------------------------------------------
const sharedScreens = computed(() => snapshot.value?.sharedScreens ?? [])

// --- tabs -------------------------------------------------------------------
const innerTab = ref<ProfileTab>('posts')
const surfaceEl = ref<HTMLElement | null>(null)
const tabRail = ref<HTMLElement | null>(null)
function revealActiveTab() {
  const rail = tabRail.value
  const label = tabItems.value.find(item => item.value === innerTab.value)?.label
  const selected = [...(rail?.querySelectorAll<HTMLButtonElement>('button') ?? [])].find(button => button.getAttribute('aria-label') === label)
  if (!rail || !selected) return
  const bounds = rail.getBoundingClientRect(), item = selected.getBoundingClientRect()
  if (item.left < bounds.left) rail.scrollLeft += item.left - bounds.left - 2
  else if (item.right > bounds.right) rail.scrollLeft += item.right - bounds.right + 2
}
let tabRailObserver: ResizeObserver | undefined
onMounted(() => {
  if (typeof ResizeObserver !== 'undefined') {
    tabRailObserver = new ResizeObserver(revealActiveTab)
    watch(tabRail, (rail, previous) => {
      if (previous) tabRailObserver?.unobserve(previous)
      if (rail) { tabRailObserver?.observe(rail); void nextTick(revealActiveTab) }
    }, { immediate: true })
  }
})
onBeforeUnmount(() => tabRailObserver?.disconnect())
const navigation = useState<Record<string, { tab: ProfileTab; scroll: Partial<Record<ProfileTab, number>> }>>('profile-surface-navigation', () => ({}))
const navigationKey = computed(() => `${auth.userId.value ?? 'anonymous'}:${profileId.value ?? ''}`)
function scrollHost(): HTMLElement | null {
  let el = surfaceEl.value?.parentElement
  while (el && el !== document.body) {
    if (/(auto|scroll)/.test(getComputedStyle(el).overflowY)) return el
    el = el.parentElement
  }
  return document.scrollingElement as HTMLElement | null
}
function savePosition(tab = innerTab.value, key = navigationKey.value) {
  if (!import.meta.client || !profileId.value) return
  const state = navigation.value[key] ?? { tab, scroll: {} }
  navigation.value[key] = { tab, scroll: { ...state.scroll, [tab]: scrollHost()?.scrollTop ?? 0 } }
}
function restorePosition() {
  if (!import.meta.client) return
  void nextTick(() => { const host = scrollHost(); if (host) host.scrollTop = navigation.value[navigationKey.value]?.scroll[innerTab.value] ?? 0; revealActiveTab() })
}
watch(navigationKey, () => {
  innerTab.value = props.tab ?? navigation.value[navigationKey.value]?.tab ?? 'posts'
  restorePosition()
}, { immediate: true })
watch(innerTab, (next, previous) => {
  savePosition(previous)
  const state = navigation.value[navigationKey.value] ?? { tab: next, scroll: {} }
  navigation.value[navigationKey.value] = { ...state, tab: next }
  restorePosition()
})
onMounted(restorePosition)
onBeforeUnmount(() => savePosition())

watch(() => props.tab, (next) => {
  if (next && next !== innerTab.value) innerTab.value = next
}, { immediate: true })

function selectTab(next: ProfileTab) {
  if (innerTab.value !== next) innerTab.value = next
  emit('update:tab', next)
}

const tabItems = computed(() => [
  { value: 'posts' as const, label: t('account.profile.hero.tabs.posts'), icon: 'i-lucide-square-pen' },
  { value: 'photos' as const, label: t('community.profileContent.photos'), icon: 'i-lucide-image' },
  { value: 'videos' as const, label: t('community.profileContent.videos'), icon: 'i-lucide-video' },
  { value: 'widgets' as const, label: t('account.profile.hero.tabs.widgets'), icon: 'i-lucide-box' },
  // Marketplace publications / installs / forks, plus comments and likes.
  { value: 'activity' as const, label: t('account.profile.hero.tabs.activity'), icon: 'i-lucide-activity' },
  ...(sharedScreens.value.length
    ? [{ value: 'dashboards' as const, label: t('account.profile.hero.tabs.dashboards'), icon: 'i-lucide-monitor' }]
    : []),
  ...(boards.value.length || props.own
    ? [{ value: 'boards' as const, label: t('account.profile.hero.tabs.boards'), icon: 'i-lucide-layout-dashboard' }]
    : [])
])

// A tab that stops existing (the last public board went private, the owner
// signed out) hands the surface back to Posts.
watch(tabItems, (items) => {
  if (!items.some((item) => item.value === innerTab.value)) selectTab('posts')
})

// Social comments + likes load with the Activity tab (unfiltered stream).
watch([innerTab, profileId], ([current, id]) => {
  if (!import.meta.client || !id) return
  if (current === 'activity') void activity.loadInitial(id, null)
})

const activitySentinel = ref<HTMLElement | null>(null)
let observer: IntersectionObserver | null = null
onMounted(() => {
  if (typeof IntersectionObserver === 'undefined') return
  observer = new IntersectionObserver((entries) => {
    if (entries.some((entry) => entry.isIntersecting)) void activity.loadMore()
  }, { rootMargin: '300px' })
  watch(activitySentinel, (el, prev) => {
    if (prev) observer?.unobserve(prev)
    if (el) observer?.observe(el)
  }, { immediate: true })
})
onBeforeUnmount(() => observer?.disconnect())
</script>

<template>
  <div ref="surfaceEl" class="flex flex-col" :style="themeVars">
    <div v-if="loading" class="flex flex-col items-center gap-3 py-24 text-center">
      <div class="flex size-11 items-center justify-center rounded-full border border-default bg-muted/40">
        <UIcon name="i-lucide-loader-circle" class="size-5 animate-spin text-primary" />
      </div>
      <p class="text-sm font-medium text-muted">{{ t('community.navigation.openingProfile') }}</p>
    </div>

    <div v-else-if="!profile" class="flex flex-col items-center gap-3 py-24 text-center">
      <UIcon name="i-lucide-user-x" class="size-8 text-dimmed" />
      <p class="text-sm text-muted">{{ t('account.profile.hero.notFound') }}</p>
    </div>

    <template v-else>
      <AccountPublicProfileHero
        :profile="profile"
        :posts-count="postsCount"
        :followers-count="followersCount"
        :following-count="followingCount"
        :is-self="isSelf"
        :authed="auth.isAuthenticated.value"
        :following="social.following.value"
        :follow-pending="social.pending.value"
        :can-dm="social.canDm.value"
        :connect-state="connectState"
        :connect-pending="connectPending"
        :dense="panel"
        :can-edit="own"
        @follow="onFollow"
        @connect="onConnect"
        @withdraw-connect="onWithdrawConnect"
        @accept-connect="onAcceptConnect"
        @message="onMessage"
        @report="onReport"
        @block="blockConfirmOpen = true"
        @edit="emit('edit')"
        @show-relations="openRelations"
      />

      <CommunityMutualConnections v-if="profileId && !isSelf" :connections="mutual.connections.value[profileId]" class="px-4 py-2" />
      <!-- Whatever the host wants between the hero and the tabs. -->
      <slot name="under-hero" />

      <div
        class="sticky top-0 z-10 flex items-center gap-1 border-b border-default bg-default/85 backdrop-blur"
        :class="panel ? 'px-2 py-1.5' : 'mt-4 px-4 py-1.5 sm:px-6'"
      >
        <div ref="tabRail" data-profile-tab-rail class="min-w-0 flex-1 overflow-x-auto">
          <UiSegmentedControl
            class="min-w-max"
            :size="panel ? 'xs' : 'sm'"
            :model-value="innerTab"
            :items="tabItems"
            @update:model-value="selectTab(($event ?? 'posts') as ProfileTab)"
          />
        </div>
        <UPopover v-if="own" v-model:open="createOpen" :content="{ side: 'bottom', align: 'end', sideOffset: 6 }">
          <UButton
            icon="i-lucide-plus"
            size="xs"
            color="neutral"
            variant="ghost"
            square
            :aria-label="t('community.boards.newBoard')"
          />
          <template #content>
            <div class="flex w-64 items-center gap-1.5 p-1.5">
              <UInput
                v-model="newBoardTitle"
                size="xs"
                class="flex-1"
                :placeholder="t('community.boards.newBoardPlaceholder')"
                :maxlength="80"
                autofocus
                @keydown.enter.prevent="createBoard"
              />
              <UButton
                size="xs"
                color="primary"
                icon="i-lucide-plus"
                :loading="creatingBoard"
                :disabled="!newBoardTitle.trim()"
                :aria-label="t('community.boards.newBoard')"
                @click="createBoard"
              />
            </div>
          </template>
        </UPopover>
      </div>

      <!-- Posts: the Discover mosaic, every kind of post as a phone-shaped card.
           Opening one shows the full post; on your own profile its menu pins and
           deletes. -->
      <div v-if="innerTab === 'posts'" data-testid="profile-posts-mosaic">
        <div class="flex flex-col gap-3" :class="panel ? 'px-2 pt-2' : 'px-4 pt-4 sm:px-6'">
          <CommunityComposer v-if="own" class="-mx-2 -mt-2" @posted="onPosted" />
          <CommunityPublicSearchInput
            v-model="postSearch.query.value"
            input-class="flex-1"
            :placeholder="t('community.search.postsPlaceholder')"
            :clear-label="t('community.search.clear')"
            @clear="postSearch.clear()"
          />
        </div>
        <div :class="panel ? 'py-2' : 'px-2 py-3 sm:px-4'">
          <CommunityExploreGrid
            :items="postCards"
            :loading="postSearch.active.value ? postSearch.loading.value : feed.loading.value"
            :loading-more="false"
            done
            :from="null"
            :editable="isSelf"
            :empty-text="postsEmptyText"
            @pin="onPinCard"
            @delete="onDeleteCard"
          />
        </div>
      </div>

      <AccountProfileContentGrid v-else-if="profileId && (innerTab === 'photos' || innerTab === 'videos' || innerTab === 'widgets')" :key="innerTab" :profile-id="profileId" :kind="innerTab" :data-testid="'profile-' + innerTab + '-mosaic'" />

      <!-- Activity: marketplace events + comments / likes -->
      <div v-else-if="innerTab === 'activity'" class="flex flex-col gap-3" :class="contentClass">
        <MarketplaceActivityFeed
          :actor-id="profileId ?? undefined"
          :limit="40"
          :dense="panel"
          @open="openMarketItem"
        />
        <div v-if="activity.loading.value && !activity.items.value.length" class="flex justify-center py-6">
          <UIcon name="i-lucide-loader-circle" class="size-5 animate-spin text-dimmed" />
        </div>
        <template v-else-if="activity.items.value.length">
          <AccountProfileActivityTile
            v-for="item in activity.items.value"
            :key="item.activity_id"
            :item="item"
            :owner-name="authorProps.authorName"
            :owner-username="authorProps.authorUsername"
            :owner-avatar="authorProps.authorAvatar"
            :owner-accent-color="authorProps.authorAccentColor"
            :interactive="own"
          />
        </template>
        <div ref="activitySentinel" class="h-px" />
        <div v-if="activity.loadingMore.value" class="flex justify-center py-3">
          <UIcon name="i-lucide-loader-circle" class="size-4 animate-spin text-dimmed" />
        </div>
      </div>

      <!-- Shared dashboards -->
      <div
        v-else-if="innerTab === 'dashboards'"
        class="grid grid-cols-1 gap-3"
        :class="[contentClass, panel ? '' : 'sm:grid-cols-2']"
      >
        <NuxtLink
          v-for="screen in sharedScreens"
          :key="screen.id"
          :to="`/${handle}/d/${screen.slug}`"
          :target="panel ? '_blank' : undefined"
          class="group flex flex-col gap-2 rounded-lg border border-default bg-default p-3 transition-colors hover:border-primary/50 hover:bg-elevated/40"
        >
          <MarketplaceLayoutPreview :boxes="screen.boxes" dense />
          <div class="flex items-center justify-between gap-2">
            <span class="min-w-0 truncate text-sm font-medium text-default group-hover:text-primary">{{ screen.title }}</span>
            <span class="shrink-0 text-xs text-muted">{{ t('screens.share.card.widgets', { count: screen.widgetCount }) }}</span>
          </div>
        </NuxtLink>
      </div>

      <!-- Moodboards -->
      <div v-else-if="innerTab === 'boards'" class="flex flex-col gap-3" :class="contentClass">
        <div v-if="boards.length > 1" class="flex flex-wrap items-center gap-1.5">
          <UButton
            v-for="entry in boards"
            :key="entry.board.id"
            size="xs"
            :color="activeBoard?.board.id === entry.board.id ? 'primary' : 'neutral'"
            :variant="activeBoard?.board.id === entry.board.id ? 'soft' : 'ghost'"
            :label="entry.board.title"
            :icon="entry.board.is_featured
              ? 'i-lucide-star'
              : entry.board.visibility === 'private' ? 'i-lucide-lock' : undefined"
            @click="selectBoard(entry.board.id)"
          />
        </div>
        <CommunityBoardView
          v-if="activeBoard"
          :key="activeBoard.board.id"
          :board="activeBoard.board"
          :items="activeBoard.items"
          :owner="own"
          class="overflow-hidden rounded-lg border border-default"
          @deleted="selectBoard(null)"
        />
        <p v-else class="py-12 text-center text-sm text-muted">
          {{ t('community.boards.emptyList') }}
        </p>
      </div>
    </template>

    <AccountProfileRelationsModal
      v-model:open="relationsOpen"
      :kind="relationsKind"
      :profile-id="profileId"
      @follow-changed="onRelationFollowChanged"
    />

    <CommunityConnectionRequestModal
      v-if="profile && !isSelf"
      v-model:open="connectModalOpen"
      :profile-id="profile.id"
      :name="profile.display_name || profile.username || t('community.post.unnamed')"
      :username="profile.username"
      :avatar-url="profile.avatar_url"
    />

    <UiConfirmModal
      :open="!!pendingDeletePost"
      :title="t('account.profile.feed.deleteConfirmTitle')"
      :description="t('account.profile.feed.deleteConfirmDesc')"
      :confirm-label="t('account.profile.feed.delete')"
      @update:open="(v: boolean) => { if (!v) pendingDeletePost = null }"
      @confirm="confirmDeletePost"
    />

    <UiConfirmModal
      v-model:open="blockConfirmOpen"
      :title="t('account.profile.hero.blockConfirmTitle')"
      :description="t('account.profile.hero.blockConfirmBody')"
      :confirm-label="t('account.profile.hero.block')"
      confirm-icon="i-lucide-shield-ban"
      @confirm="onBlockConfirmed"
    />
  </div>
</template>

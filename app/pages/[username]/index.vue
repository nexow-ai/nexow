<script setup lang="ts">
// Public profile page: a single centered column — hero (banner, identity,
// social stats, Follow/Message/report actions), then tabs:
//   Posts   — the profile's feed, pinned first (live via useProfileFeed)
//   Widgets — the marketplace portfolio (kind='widget' posts, live preview)
//   Boards  — public moodboards (SSR'd; shown only when the profile has any)
//   Replies — comments written by the profile (profile_activity)
//   Likes   — posts the profile liked (profile_activity)
// The live room (floating reactions, cursors, presence) overlays the page.
import { notify } from '~/utils/notify'
import { COMMUNITY_ICON } from '~/composables/ui-chrome/useCommunity'
import { publicProfileBoardsUrl, publicProfileUrl } from '~/utils/profile/publicUrl'
import { parseBoardLinkMeta } from '~/utils/community/boardLink'
import { parseWidgetArtifact } from '~/utils/community/widgetArtifact'
import { PROFILE_POST_INTERACTIONS_KEY } from '~/composables/account/useProfilePostInteractions'
import type { ReportReason } from '~/composables/community/useCommunityReport'
import type { Database } from '~/types/database.types'
import type { BoardWithItems } from '~/types/boards'
import type { ProfileFeedPost, PublicProfileSnapshot } from '~/types/profileFeed'

const route = useRoute()
const { t } = useI18n({ useScope: 'global' })
const auth = useAuth()
const { openAuth } = useAuthModal()
const supabase = useSupabaseClient<Database>()
// A listing opened from someone's activity opens the marketplace overlay, exactly as
// it would from the catalogue — a link out of a profile should land somewhere real.
const { openMarketItem } = useMarketplacePanel()
const username = computed(() => String(route.params.username ?? '').replace(/^@/, '').toLowerCase())
const profileSnapshot = import.meta.server
  ? await useAsyncData(
      () => `public-profile:${username.value}`,
      () => $fetch<PublicProfileSnapshot>(`/api/public-profile/${username.value}`),
      { watch: [username] }
    )
  : useAsyncData(
      () => `public-profile:${username.value}`,
      () => $fetch<PublicProfileSnapshot>(`/api/public-profile/${username.value}`),
      { lazy: true, watch: [username] }
    )
const { data, pending } = profileSnapshot

const ssrProfile = computed(() => data.value?.profile ?? null)
const profileLoading = computed(() => pending.value && !data.value)

// Live profile row: seeds from SSR, then patches on `profiles` UPDATE so metadata
// + theme changes stream in without a reload.
const { profile: liveProfile } = useProfileRealtime(ssrProfile)
const profile = computed(() => liveProfile.value ?? ssrProfile.value)
const profileId = computed(() => profile.value?.id ?? null)

useProfilePageTheme(() => profile.value
  ? { profile_theme: profile.value.profile_theme, profile_theme_preset: profile.value.profile_theme_preset }
  : null)

// --- social state ----------------------------------------------------------
// Follower/following counts are refs so follow toggles (hero button, relations
// modal) can adjust them optimistically.
const followersCount = ref(0)
const followingCount = ref(0)
const postsCount = ref(0)
watch(() => data.value?.counts, (counts) => {
  postsCount.value = counts?.posts ?? 0
  followersCount.value = counts?.followers ?? 0
  followingCount.value = counts?.following ?? 0
}, { immediate: true })

const social = useProfileFollow(profileId, followersCount)
const { submitReport } = useCommunityReport()

async function onFollow() {
  const { error } = await social.toggleFollow()
  if (error === 'notSignedIn') return openAuth('email')
  if (error) notify({ level: 'error', title: t('community.actions.followFailed') })
}

// --- connection request -----------------------------------------------------
// The hero's Connect button is a view onto the shared requests store, so the
// state is already right when the page opens (and stays right if the ask is
// answered on another device — the store is live over Realtime).
const connectionRequests = useConnectionRequests()
const connectModalOpen = ref(false)
const connectPending = ref(false)
useConnectionRequestsLive()

const outgoingRequest = computed(() => connectionRequests.outgoingTo(profileId.value))
const incomingRequest = computed(() => connectionRequests.incomingFrom(profileId.value))

// When a pending ask for this profile disappears (they accepted, or we
// withdrew), re-read follow/canDm so Message unlocks without a reload.
watch(outgoingRequest, (next, prev) => {
  if (prev && !next && profileId.value) void social.reload()
})

// Mutual follow IS the connected state: canDm means they follow the viewer,
// `following` means the viewer follows them. Both ⇒ contacts, DMs open, and
// there is nothing left to request.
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
  // Both follows just landed server-side: the viewer now follows this profile
  // (its followers +1) and this profile now follows the viewer (its following
  // +1). Re-read so Follow says "Following" and Message stops being disabled.
  followersCount.value += 1
  followingCount.value += 1
  await social.reload()
  notify({
    level: 'success',
    title: t('community.connect.accepted', { name: profile.value?.display_name || profile.value?.username || '' })
  })
}

// Opens the floating Messages popup on this profile's chat, in place — no
// detour through the dashboard.
const { openMessagesWith } = useMessagesPopup()
function onMessage() {
  const p = profile.value
  if (!p) return
  openMessagesWith({
    id: p.id,
    username: p.username,
    display_name: p.display_name,
    avatar_url: p.avatar_url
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

// --- owner image editing ----------------------------------------------------
// The hero shows camera buttons when the viewer owns the profile; picking a
// file uploads straight away and patches the live row so the change is instant
// (realtime confirms it right after).
const avatarInput = useTemplateRef<HTMLInputElement>('avatarInput')
const bannerInput = useTemplateRef<HTMLInputElement>('bannerInput')
const avatarUploading = ref(false)
const bannerUploading = ref(false)

async function onProfileImagePicked(e: Event, bucket: 'avatars' | 'banners') {
  const input = e.target as HTMLInputElement
  const file = input.files?.[0]
  input.value = ''
  if (!file) return
  const uploading = bucket === 'avatars' ? avatarUploading : bannerUploading
  uploading.value = true
  const { url, error } = await auth.uploadImage(file, bucket)
  uploading.value = false
  if (error || !url) {
    notify({ level: 'error', title: t('account.profile.uploadFailed'), description: error })
    return
  }
  if (liveProfile.value) {
    const field = bucket === 'avatars' ? 'avatar_url' : 'banner_url'
    liveProfile.value = { ...liveProfile.value, [field]: url }
  }
  notify({ level: 'success', title: t('account.profile.saved') })
}

// Followers / Following lists behind the hero counts.
type RelationsKind = 'followers' | 'following'
const relationsOpen = ref(false)
const relationsKind = ref<RelationsKind>('followers')

function openRelations(kind: RelationsKind) {
  relationsKind.value = kind
  relationsOpen.value = true
}

// On the viewer's own profile the page shows their counts, so a follow they
// toggle inside the modal shifts their following count.
function onRelationFollowChanged({ following }: { personId: string, following: boolean }) {
  if (!social.isSelf.value) return
  followingCount.value = Math.max(0, followingCount.value + (following ? 1 : -1))
}

const blockConfirmOpen = ref(false)

async function onBlockConfirmed() {
  blockConfirmOpen.value = false
  const { error } = await social.blockProfile()
  if (error === 'notSignedIn') return openAuth('email')
  if (error) notify({ level: 'error', title: t('account.profile.hero.blockFailed') })
  else notify({ level: 'success', title: t('account.profile.hero.blocked') })
}

// --- posts (Posts + Widgets tabs) ------------------------------------------
const feed = useProfileFeed()

let countsRequestSeq = 0
async function loadPublicCounts(id: string) {
  const seq = ++countsRequestSeq
  try {
    const [posts, followers, following] = await Promise.all([
      supabase.from('profile_posts').select('id', { count: 'exact', head: true }).eq('profile_id', id),
      supabase.from('profile_follows').select('follower_id', { count: 'exact', head: true }).eq('following_id', id),
      supabase.from('profile_follows').select('follower_id', { count: 'exact', head: true }).eq('follower_id', id)
    ])
    if (seq !== countsRequestSeq) return
    postsCount.value = posts.count ?? feed.posts.value.length
    followersCount.value = followers.count ?? 0
    followingCount.value = following.count ?? 0
  } catch {
    // Counts are secondary; keep the SSR seed if an exact refresh fails.
  }
}

watch(profileId, (id) => {
  if (!id) {
    countsRequestSeq++
    postsCount.value = 0
    followersCount.value = 0
    followingCount.value = 0
    return
  }
  if (import.meta.client) void loadPublicCounts(id)
}, { immediate: true })

// Post search (same UX as the Community panel): debounced, server-side, scoped
// to this profile. Active search replaces the Posts list with matches.
const postSearch = useProfilePostSearch(() => profileId.value)
watch(profileId, () => postSearch.clear())

const postIds = computed(() => {
  const ids = feed.posts.value.map((post) => post.id)
  const seen = new Set(ids)
  for (const post of postSearch.results.value) {
    if (!seen.has(post.id)) ids.push(post.id)
  }
  return ids
})
const postInteractions = useProfilePostInteractions(postIds)
provide(PROFILE_POST_INTERACTIONS_KEY, postInteractions)

watch([ssrProfile, () => data.value?.posts], ([target]) => {
  if (!target) return
  feed.setInitialProfile(target, data.value?.posts ?? [])
}, { immediate: true })

onMounted(() => {
  if (ssrProfile.value) feed.startRealtime(ssrProfile.value.id)
})
watch(profileId, (id, prev) => {
  if (id && id !== prev && import.meta.client) feed.startRealtime(id)
})

// Owner post management: on their own profile the viewer can pin/unpin,
// edit (inline, 1-hour window) and delete their posts — same wiring as the
// in-app profile tab (AccountPublicProfile).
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

const pinnedPosts = computed(() => feed.posts.value.filter((post) => post.pinned_at))
const regularPosts = computed(() => feed.posts.value.filter((post) => !post.pinned_at))
const widgetPosts = computed(() => feed.posts.value.filter((post) => post.kind === 'widget'))

const authorProps = computed(() => ({
  authorName: profile.value?.display_name || profile.value?.username || t('community.post.unnamed'),
  authorUsername: profile.value?.username ?? null,
  authorAvatar: profile.value?.avatar_url ?? null,
  authorCountryCode: profile.value?.show_country_on_posts ? profile.value?.country_code ?? null : null,
  authorAccentColor: profile.value?.show_accent_on_posts ? profile.value?.accent_color ?? null : null,
  authorProfileTheme: profile.value?.profile_theme
}))

// --- tabs ------------------------------------------------------------------
type ProfileTab = 'posts' | 'widgets' | 'activity' | 'dashboards' | 'boards' | 'replies' | 'likes'
const VALID_TABS = new Set<ProfileTab>(['posts', 'widgets', 'activity', 'dashboards', 'boards', 'replies', 'likes'])

function tabFromQuery(raw: unknown): ProfileTab | null {
  const value = Array.isArray(raw) ? raw[0] : raw
  if (typeof value !== 'string') return null
  return VALID_TABS.has(value as ProfileTab) ? (value as ProfileTab) : null
}

function boardIdFromQuery(query: Record<string, unknown>): string | null {
  const raw = query.board ?? query.boardId
  const value = Array.isArray(raw) ? raw[0] : raw
  return typeof value === 'string' && value.length ? value : null
}

const tab = ref<ProfileTab>('posts')

// Explicitly shared dashboards (wireframe summaries from the SSR snapshot;
// the full payload loads on the /<username>/d/<slug> page). The tab only
// exists when the profile shares at least one screen — default is none.
const sharedScreens = computed(() => data.value?.sharedScreens ?? [])
watch(sharedScreens, (screens) => {
  if (tab.value === 'dashboards' && !screens.length) tab.value = 'posts'
})

// Public moodboards from the SSR snapshot; widget artifacts parse client-side
// (the raw jsonb travels like post artifacts). The tab only exists when the
// profile has at least one public board.
const publicBoards = computed<BoardWithItems[]>(() =>
  (data.value?.boards ?? []).map((entry) => ({
    board: entry.board,
    items: entry.items.map((item) => ({
      ...item,
      artifact: item.kind === 'widget' ? parseWidgetArtifact(item.artifact) : null,
      meta: item.kind === 'link' ? parseBoardLinkMeta(item.meta) : null
    }))
  }))
)

const featuredBoardId = computed(() =>
  publicBoards.value.find((entry) => entry.board.is_featured)?.board.id ?? null
)

const activeBoardId = ref<string | null>(null)
const activeBoard = computed(() =>
  publicBoards.value.find((entry) => entry.board.id === activeBoardId.value)
  ?? publicBoards.value.find((entry) => entry.board.is_featured)
  ?? publicBoards.value[0]
  ?? null
)

function resolveActiveBoardId(preferred: string | null): string | null {
  if (!publicBoards.value.length) return null
  if (preferred && publicBoards.value.some((entry) => entry.board.id === preferred)) return preferred
  return featuredBoardId.value ?? publicBoards.value[0]?.board.id ?? null
}

const router = useRouter()
let queryBootstrapped = false
let applyingQuery = false
let syncingQuery = false

function syncProfileQuery() {
  if (!import.meta.client || syncingQuery) return
  const next: Record<string, string> = {}
  for (const [key, value] of Object.entries(route.query)) {
    if (key === 'tab' || key === 'board' || key === 'boardId') continue
    if (typeof value === 'string') next[key] = value
  }
  // Default tab is posts — omit it from the URL. Boards always carry the board id
  // when known so shared links stay accurate.
  if (tab.value !== 'posts') next.tab = tab.value
  if (tab.value === 'boards' && activeBoardId.value) next.board = activeBoardId.value

  const prevTab = typeof route.query.tab === 'string' ? route.query.tab : undefined
  const prevBoard = typeof route.query.board === 'string'
    ? route.query.board
    : typeof route.query.boardId === 'string' ? route.query.boardId : undefined
  if (prevTab === next.tab && prevBoard === next.board) return

  syncingQuery = true
  void router.replace({ query: next }).finally(() => { syncingQuery = false })
}

// Apply ?tab= / ?board= once boards+profile are known. Unknown board ids fall
// back to featured (or first). When ?tab is absent and a featured board exists,
// open Boards so the featured board is discoverable from a bare profile URL.
function applyProfileQuery(opts?: { force?: boolean }) {
  applyingQuery = true
  try {
    const boards = publicBoards.value
    const queryTab = tabFromQuery(route.query.tab)
    const queryBoard = boardIdFromQuery(route.query as Record<string, unknown>)

    if (queryTab === 'boards' && !boards.length) {
      tab.value = 'posts'
      activeBoardId.value = null
    } else if (queryTab && (queryTab !== 'boards' || boards.length)) {
      tab.value = queryTab
    } else if (!queryBootstrapped && !queryTab && featuredBoardId.value && boards.length) {
      tab.value = 'boards'
    }

    if (boards.length) {
      activeBoardId.value = resolveActiveBoardId(
        queryBoard ?? (opts?.force ? null : activeBoardId.value)
      )
    } else {
      activeBoardId.value = null
    }
  } finally {
    applyingQuery = false
    // Wait for the snapshot to resolve so a featured board that arrives with
    // the async payload still becomes the default tab (not the empty first tick).
    if (data.value != null) queryBootstrapped = true
  }
  if (queryBootstrapped) syncProfileQuery()
}

watch(username, () => {
  queryBootstrapped = false
  tab.value = 'posts'
  activeBoardId.value = null
})

watch(publicBoards, (boards) => {
  if (tab.value === 'boards' && !boards.length) tab.value = 'posts'
  applyProfileQuery()
}, { immediate: true })

watch(() => [route.query.tab, route.query.board, route.query.boardId] as const, () => {
  if (syncingQuery) return
  applyProfileQuery({ force: true })
})

watch([tab, activeBoardId], () => {
  if (!queryBootstrapped || applyingQuery) return
  syncProfileQuery()
})

function selectTab(next: ProfileTab) {
  tab.value = next
}

function selectBoard(id: string) {
  activeBoardId.value = id
  if (tab.value !== 'boards') tab.value = 'boards'
}

const tabItems = computed(() => [
  { value: 'posts' as const, label: t('account.profile.hero.tabs.posts'), icon: 'i-lucide-square-pen' },
  { value: 'widgets' as const, label: t('account.profile.hero.tabs.widgets'), icon: 'i-lucide-box' },
  // What they have been DOING in the marketplace, as opposed to what they own: their
  // publications, the widgets they installed, and what they forked from whom.
  { value: 'activity' as const, label: t('account.profile.hero.tabs.activity'), icon: 'i-lucide-activity' },
  ...(sharedScreens.value.length
    ? [{ value: 'dashboards' as const, label: t('account.profile.hero.tabs.dashboards'), icon: 'i-lucide-monitor' }]
    : []),
  ...(publicBoards.value.length
    ? [{ value: 'boards' as const, label: t('account.profile.hero.tabs.boards'), icon: 'i-lucide-layout-dashboard' }]
    : []),
  { value: 'replies' as const, label: t('account.profile.hero.tabs.replies'), icon: 'i-lucide-message-circle' },
  { value: 'likes' as const, label: t('account.profile.hero.tabs.likes'), icon: 'i-lucide-heart' }
])

// Replies/Likes share one activity instance, loaded lazily per tab.
const activity = useProfileActivity()
watch([tab, profileId], ([current, id]) => {
  if (!import.meta.client || !id) return
  if (current === 'replies') void activity.loadInitial(id, 'comment')
  else if (current === 'likes') void activity.loadInitial(id, 'like')
})

const activitySentinel = ref<HTMLElement | null>(null)
let observer: IntersectionObserver | null = null
onMounted(() => {
  observer = new IntersectionObserver((entries) => {
    if (entries.some((entry) => entry.isIntersecting)) void activity.loadMore()
  }, { rootMargin: '300px' })
  watch(activitySentinel, (el, prev) => {
    if (prev) observer?.unobserve(prev)
    if (el) observer?.observe(el)
  }, { immediate: true })
})
onBeforeUnmount(() => observer?.disconnect())

// --- live room --------------------------------------------------------------
const liveRoom = useProfileLiveRoom(() => profile.value?.id ?? null)
const {
  floatingEvents,
  remoteCursors,
  viewerCount,
  sendReaction,
  sendSticker,
  broadcastCursor
} = liveRoom

function onPagePointerMove(event: PointerEvent) {
  if (!profile.value?.id) return
  const target = event.currentTarget as HTMLElement
  const rect = target.getBoundingClientRect()
  if (!rect.width || !rect.height) return
  broadcastCursor(
    (event.clientX - rect.left) / rect.width,
    (event.clientY - rect.top) / rect.height
  )
}

function onLiveReaction(emoji: string) {
  sendReaction(emoji, Math.random() * 0.8 + 0.1, Math.random() * 0.5 + 0.2)
}

function onLiveSticker(stickerId: string) {
  sendSticker(stickerId, Math.random() * 0.8 + 0.1, Math.random() * 0.5 + 0.2)
}

// Right-click context menu: react / drop a sticker exactly where the visitor
// clicked. Drop coords are normalized against the page rect.
const menuOpen = ref(false)
const menuX = ref(0)
const menuY = ref(0)
const dropX = ref(0.5)
const dropY = ref(0.5)

function onPageContextMenu(event: MouseEvent) {
  if (!profile.value?.id) return
  const target = event.currentTarget as HTMLElement
  const rect = target.getBoundingClientRect()
  if (!rect.width || !rect.height) return
  event.preventDefault()
  dropX.value = Math.min(1, Math.max(0, (event.clientX - rect.left) / rect.width))
  dropY.value = Math.min(1, Math.max(0, (event.clientY - rect.top) / rect.height))
  menuX.value = event.clientX
  menuY.value = event.clientY
  menuOpen.value = true
}

function onMenuReaction(emoji: string) {
  sendReaction(emoji, dropX.value, dropY.value)
}

function onMenuSticker(stickerId: string) {
  sendSticker(stickerId, dropX.value, dropY.value)
}

// --- share / SEO ------------------------------------------------------------
const publicUrl = computed(() => {
  const handle = profile.value?.username
  if (!handle) return ''
  if (tab.value === 'boards' && activeBoardId.value) {
    return publicProfileBoardsUrl(handle, activeBoardId.value)
  }
  return publicProfileUrl(handle)
})

async function copyProfileLink() {
  if (!publicUrl.value || !navigator?.clipboard) return
  await navigator.clipboard.writeText(publicUrl.value)
  notify({ level: 'success', title: t('account.profile.publicLinkCopied') })
}

// Message accompanying the link when sharing to WhatsApp/Telegram/… (context
// menu + hero share; the hero builds its own identical copy).
const shareText = computed(() => {
  const p = profile.value
  if (!p) return ''
  const name = p.display_name || p.username || ''
  return t('community.share.profileTitle', { name: p.username ? `${name} (@${p.username})` : name })
})

const title = computed(() => {
  if (!profile.value) return username.value ? `@${username.value}` : 'Profile'
  const name = profile.value.display_name || profile.value.username
  return `${name} (@${profile.value.username})`
})
const headerTitle = computed(() => {
  if (!profile.value) return username.value ? `@${username.value}` : 'Profile'
  return profile.value.display_name || `@${profile.value.username}`
})
const description = computed(() =>
  profile.value?.description || 'Follow this Nexow user public feed.'
)

useHead(() => ({
  title: title.value,
  meta: [
    { name: 'description', content: description.value },
    { property: 'og:title', content: title.value },
    { property: 'og:description', content: description.value },
    ...(publicUrl.value ? [{ property: 'og:url', content: publicUrl.value }] : []),
    ...(profile.value?.avatar_url ? [{ property: 'og:image', content: profile.value.avatar_url }] : [])
  ]
}))
</script>

<template>
  <main
    id="public-profile-page"
    class="relative flex h-dvh flex-col bg-default text-default"
    @pointermove="onPagePointerMove"
    @contextmenu="onPageContextMenu"
  >
    <header class="grid h-14 shrink-0 grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-3 border-b border-default bg-default/95 px-3 sm:px-6">
      <div class="flex min-w-0 items-center gap-3">
        <UButton
          to="/"
          icon="i-lucide-layout-dashboard"
          color="neutral"
          variant="soft"
          size="xs"
          class="shrink-0 font-medium"
          :aria-label="t('community.publicPage.dashboard')"
        >
          <span class="hidden sm:inline">{{ t('community.publicPage.dashboard') }}</span>
        </UButton>
        <div class="hidden h-5 w-px shrink-0 bg-border sm:block" />
        <div class="flex min-w-0 items-center gap-2">
          <UiNexowMarkIcon size="sm" class="shrink-0 text-highlighted" />
          <h1 class="truncate text-sm font-semibold text-highlighted">{{ headerTitle }}</h1>
        </div>
      </div>

      <div class="hidden min-w-0 justify-center md:flex">
        <div class="w-full max-w-2xl">
          <CommunityPeopleQuickSearch />
        </div>
      </div>

      <div class="ml-auto flex shrink-0 items-center gap-2">
        <UButton
          to="/community"
          :icon="COMMUNITY_ICON"
          color="neutral"
          variant="soft"
          size="xs"
        >
          <span class="hidden sm:inline">{{ t('community.publicPage.title') }}</span>
        </UButton>
        <AccountProfileHeaderMenu v-if="auth.isAuthenticated.value" />
        <UButton
          v-else
          icon="i-lucide-user-plus"
          color="primary"
          variant="solid"
          size="xs"
          @click="openAuth('email')"
        >
          {{ t('account.profile.signUp') }}
        </UButton>
      </div>
    </header>

    <div class="min-h-0 flex-1 overflow-y-auto">
      <div v-if="profileLoading" class="flex flex-col items-center gap-3 py-24 text-center">
        <div class="flex size-11 items-center justify-center rounded-full border border-default bg-muted/40">
          <UIcon name="i-lucide-loader-circle" class="size-5 animate-spin text-primary" />
        </div>
        <p class="text-sm font-medium text-muted">{{ t('community.navigation.openingProfile') }}</p>
      </div>

      <div v-else-if="profile" class="mx-auto w-full max-w-2xl pb-24">
        <AccountPublicProfileHero
          :profile="profile"
          :posts-count="postsCount"
          :followers-count="followersCount"
          :following-count="followingCount"
          :is-self="social.isSelf.value"
          :authed="auth.isAuthenticated.value"
          :following="social.following.value"
          :follow-pending="social.pending.value"
          :can-dm="social.canDm.value"
          :connect-state="connectState"
          :connect-pending="connectPending"
          :avatar-uploading="avatarUploading"
          :banner-uploading="bannerUploading"
          @follow="onFollow"
          @connect="onConnect"
          @withdraw-connect="onWithdrawConnect"
          @accept-connect="onAcceptConnect"
          @message="onMessage"
          @report="onReport"
          @block="blockConfirmOpen = true"
          @edit-avatar="avatarInput?.click()"
          @edit-banner="bannerInput?.click()"
          @show-relations="openRelations"
        />

        <template v-if="social.isSelf.value">
          <input ref="avatarInput" type="file" accept="image/*" class="hidden" @change="onProfileImagePicked($event, 'avatars')">
          <input ref="bannerInput" type="file" accept="image/*" class="hidden" @change="onProfileImagePicked($event, 'banners')">
        </template>

        <div class="sticky top-0 z-10 mt-4 border-b border-default bg-default/85 px-4 py-1.5 backdrop-blur sm:px-6">
          <UiSegmentedControl
            fill
            size="sm"
            :model-value="tab"
            :items="tabItems"
            @update:model-value="selectTab($event as ProfileTab)"
          />
        </div>

        <!-- Posts -->
        <div v-if="tab === 'posts'" class="flex flex-col gap-3 px-4 py-4 sm:px-6">
          <CommunityPublicSearchInput
            v-model="postSearch.query.value"
            input-class="flex-1"
            :placeholder="t('community.search.postsPlaceholder')"
            :clear-label="t('community.search.clear')"
            @clear="postSearch.clear()"
          />
          <template v-if="postSearch.active.value">
            <template v-if="postSearch.results.value.length">
              <CommunityPostCard
                v-for="post in postSearch.results.value"
                :key="post.id"
                :post="post"
                v-bind="authorProps"
                interactive
                :editable="social.isSelf.value"
                @pin="onPinPost(post, $event)"
                @delete="pendingDeletePost = post"
              />
            </template>
            <div v-else-if="postSearch.loading.value" class="flex justify-center py-10">
              <UIcon name="i-lucide-loader-circle" class="size-5 animate-spin text-dimmed" />
            </div>
            <p v-else class="py-12 text-center text-sm text-muted">
              {{ t('community.search.empty') }}
            </p>
          </template>
          <template v-else-if="feed.posts.value.length">
            <CommunityPostCard
              v-for="post in [...pinnedPosts, ...regularPosts]"
              :key="post.id"
              :post="post"
              v-bind="authorProps"
              interactive
              :editable="social.isSelf.value"
              @pin="onPinPost(post, $event)"
              @delete="pendingDeletePost = post"
            />
          </template>
          <p v-else class="py-12 text-center text-sm text-muted">
            {{ t('account.profile.hero.emptyPosts') }}
          </p>
        </div>

        <!-- Marketplace activity -->
        <div v-else-if="tab === 'activity'" class="flex flex-col gap-3 px-4 py-4 sm:px-6">
          <MarketplaceActivityFeed :actor-id="profileId ?? undefined" :limit="40" @open="openMarketItem" />
        </div>

        <!-- Widgets portfolio -->
        <div v-else-if="tab === 'widgets'" class="flex flex-col gap-3 px-4 py-4 sm:px-6">
          <template v-if="widgetPosts.length">
            <CommunityPostCard
              v-for="post in widgetPosts"
              :key="post.id"
              :post="post"
              v-bind="authorProps"
              interactive
              :editable="social.isSelf.value"
              @pin="onPinPost(post, $event)"
              @delete="pendingDeletePost = post"
            />
          </template>
          <p v-else class="py-12 text-center text-sm text-muted">
            {{ t('account.profile.hero.emptyWidgets') }}
          </p>
        </div>

        <!-- Shared dashboards -->
        <div v-else-if="tab === 'dashboards'" class="grid grid-cols-1 gap-3 px-4 py-4 sm:grid-cols-2 sm:px-6">
          <NuxtLink
            v-for="screen in sharedScreens"
            :key="screen.id"
            :to="`/${username}/d/${screen.slug}`"
            class="group flex flex-col gap-2 rounded-lg border border-default bg-default p-3 transition-colors hover:border-primary/50 hover:bg-elevated/40"
          >
            <MarketplaceLayoutPreview :boxes="screen.boxes" dense />
            <div class="flex items-center justify-between gap-2">
              <span class="min-w-0 truncate text-sm font-medium text-default group-hover:text-primary">{{ screen.title }}</span>
              <span class="shrink-0 text-xs text-muted">{{ t('screens.share.card.widgets', { count: screen.widgetCount }) }}</span>
            </div>
          </NuxtLink>
        </div>

        <!-- Public moodboards -->
        <div v-else-if="tab === 'boards'" class="flex flex-col gap-3 px-4 py-4 sm:px-6">
          <div v-if="publicBoards.length > 1" class="flex flex-wrap items-center gap-1.5">
            <UButton
              v-for="entry in publicBoards"
              :key="entry.board.id"
              size="xs"
              :color="activeBoard?.board.id === entry.board.id ? 'primary' : 'neutral'"
              :variant="activeBoard?.board.id === entry.board.id ? 'soft' : 'ghost'"
              :label="entry.board.title"
              :icon="entry.board.is_featured ? 'i-lucide-star' : undefined"
              @click="selectBoard(entry.board.id)"
            />
          </div>
          <CommunityBoardView
            v-if="activeBoard"
            :key="activeBoard.board.id"
            :board="activeBoard.board"
            :items="activeBoard.items"
            class="overflow-hidden rounded-lg border border-default"
          />
        </div>

        <!-- Replies / Likes (profile activity) -->
        <div v-else class="flex flex-col gap-3 px-4 py-4 sm:px-6">
          <div v-if="activity.loading.value && !activity.items.value.length" class="flex justify-center py-10">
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
              :interactive="false"
            />
          </template>
          <p v-else class="py-12 text-center text-sm text-muted">
            {{ tab === 'replies' ? t('account.profile.hero.emptyReplies') : t('account.profile.hero.emptyLikes') }}
          </p>
          <div ref="activitySentinel" class="h-px" />
          <div v-if="activity.loadingMore.value" class="flex justify-center py-3">
            <UIcon name="i-lucide-loader-circle" class="size-4 animate-spin text-dimmed" />
          </div>
        </div>
      </div>

      <div v-else class="flex flex-col items-center gap-3 py-24 text-center">
        <UIcon name="i-lucide-user-x" class="size-8 text-dimmed" />
        <p class="text-sm text-muted">{{ t('account.profile.hero.notFound') }}</p>
      </div>
    </div>

    <AccountProfileLiveReactions :events="floatingEvents" />
    <AccountProfileLiveCursors :cursors="remoteCursors" />
    <AccountProfileLiveBar
      :viewer-count="viewerCount"
      @reaction="onLiveReaction"
      @sticker="onLiveSticker"
    />
    <AccountProfileContextMenu
      :open="menuOpen"
      :x="menuX"
      :y="menuY"
      :viewer-count="viewerCount"
      :share-url="publicUrl"
      :share-text="shareText"
      @close="menuOpen = false"
      @reaction="onMenuReaction"
      @sticker="onMenuSticker"
      @copy-link="copyProfileLink"
    />

    <AccountProfileRelationsModal
      v-model:open="relationsOpen"
      :kind="relationsKind"
      :profile-id="profileId"
      @follow-changed="onRelationFollowChanged"
    />

    <CommunityConnectionRequestModal
      v-if="profile"
      v-model:open="connectModalOpen"
      :profile-id="profileId"
      :name="profile.display_name || profile.username || t('community.post.unnamed')"
      :username="profile.username"
      :avatar-url="profile.avatar_url"
    />

    <UiConfirmModal
      :open="!!pendingDeletePost"
      :title="t('account.profile.feed.deleteConfirmTitle')"
      :description="t('account.profile.feed.deleteConfirmDesc')"
      :confirm-label="t('account.profile.feed.delete')"
      @update:open="(v) => { if (!v) pendingDeletePost = null }"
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

    <!-- Save-to-board picker: PostCard requests via useBoardPicker; must be
         mounted on this surface the same way Community / feed pages do. -->
    <CommunityBoardPickerModal />

    <AccountAuthModal />
  </main>
</template>

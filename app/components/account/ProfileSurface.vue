<script setup lang="ts">
// A profile, rendered the same way wherever it is opened.
//
// Three hosts share this component:
//   · /<username>            — the public page (SSR snapshot + live room around it)
//   · Community → You        — your own profile inside the app panel
//   · Community profile peek — someone else's profile, slid over the panel
//
// The public page is the reference: hero (banner, identity, social stats, the
// Connect/Follow/Message row) then the tab set — Posts, Widgets, Activity,
// Dashboards, Boards, Replies, Likes. The panel gets exactly that at panel
// scale, plus, on your own profile, three surfaces that have no public
// equivalent: the answer Inbox, connection Requests and Saved links.
//
// Data comes from the same snapshot endpoint the page SSRs (`managed` hosts
// hand theirs down; the panel fetches its own). Posts are seeded from the
// snapshot for an instant paint, then refreshed through the RLS-filtered client
// so a signed-in follower — or the owner — sees the posts the anonymous
// snapshot cannot carry.
import { notify } from '~/utils/notify'
import { parseBoardLinkMeta } from '~/utils/community/boardLink'
import { parseWidgetArtifact } from '~/utils/community/widgetArtifact'
import { scopedThemeVarsFromSnapshot } from '~/utils/appearance/scopedTheme'
import { useAppearance } from '~/composables/settings/useAppearance'
import { ANSWERABLE_NOTIFICATION_TYPES } from '~/composables/community/useCommunityNotifications'
import {
  PROFILE_POST_INTERACTIONS_KEY,
  useProfilePostInteractions
} from '~/composables/account/useProfilePostInteractions'
import type { ProfileTab } from '~/utils/profile/tabs'
import type { ReportReason } from '~/composables/community/useCommunityReport'
import type { Database } from '~/types/database.types'
import type { BoardWithItems } from '~/types/boards'
import type { ProfileFeedPost, PublicProfile, PublicProfileSnapshot } from '~/types/profileFeed'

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

// --- owner image editing ----------------------------------------------------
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
  const { error } = await auth.uploadImage(file, bucket)
  uploading.value = false
  if (error) {
    notify({ level: 'error', title: t('account.profile.uploadFailed'), description: error })
    return
  }
  // uploadImage patches the auth profile; the page/peek pick the change up over
  // the `profiles` realtime row.
  notify({ level: 'success', title: t('account.profile.saved') })
}

// --- posts ------------------------------------------------------------------
const feed = useProfileFeed()
const postSearch = useProfilePostSearch(() => profileId.value)

// Seed from the snapshot for the first paint, then re-read through the client so
// visibility tiers the anonymous snapshot cannot ship (followers/contacts/own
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
const widgetPosts = computed(() => feed.posts.value.filter((post) => post.kind === 'widget'))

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

// --- activity (Replies / Likes) ---------------------------------------------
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

// --- owner-only surfaces ----------------------------------------------------
// Chips on the owner tabs: answerable notifications, and connection asks still
// waiting. Both read the shared live stores the dock already loads.
const notifications = useCommunityNotifications()
const inboxUnread = computed(() =>
  props.own
    ? notifications.items.value.filter(
        (n) => !n.read && (ANSWERABLE_NOTIFICATION_TYPES as readonly string[]).includes(n.type)
      ).length
    : 0
)

// --- tabs -------------------------------------------------------------------
const innerTab = ref<ProfileTab>('posts')

watch(() => props.tab, (next) => {
  if (next && next !== innerTab.value) innerTab.value = next
}, { immediate: true })

function selectTab(next: ProfileTab) {
  if (innerTab.value !== next) innerTab.value = next
  emit('update:tab', next)
}

const tabItems = computed(() => [
  { value: 'posts' as const, label: t('account.profile.hero.tabs.posts'), icon: 'i-lucide-square-pen' },
  { value: 'widgets' as const, label: t('account.profile.hero.tabs.widgets'), icon: 'i-lucide-box' },
  // What they have been DOING in the marketplace, as opposed to what they own:
  // their publications, the widgets they installed, and what they forked.
  { value: 'activity' as const, label: t('account.profile.hero.tabs.activity'), icon: 'i-lucide-activity' },
  ...(sharedScreens.value.length
    ? [{ value: 'dashboards' as const, label: t('account.profile.hero.tabs.dashboards'), icon: 'i-lucide-monitor' }]
    : []),
  ...(boards.value.length || props.own
    ? [{ value: 'boards' as const, label: t('account.profile.hero.tabs.boards'), icon: 'i-lucide-layout-dashboard' }]
    : []),
  { value: 'replies' as const, label: t('account.profile.hero.tabs.replies'), icon: 'i-lucide-message-circle' },
  { value: 'likes' as const, label: t('account.profile.hero.tabs.likes'), icon: 'i-lucide-heart' },
  ...(props.own
    ? [
        {
          value: 'inbox' as const,
          label: t('community.you.inboxTab'),
          icon: 'i-lucide-at-sign',
          chip: { show: inboxUnread.value > 0 }
        },
        {
          value: 'requests' as const,
          label: t('community.connect.requests.tab'),
          icon: 'i-lucide-user-round-plus',
          chip: { show: connectionRequests.incomingCount.value > 0 }
        },
        { value: 'saved' as const, label: t('community.saveLink.savedTab'), icon: 'i-lucide-bookmark' },
        { value: 'badges' as const, label: t('community.you.badgesTab'), icon: 'i-lucide-award' }
      ]
    : [])
])

// A tab that stops existing (the last public board went private, the owner
// signed out) hands the surface back to Posts.
watch(tabItems, (items) => {
  if (!items.some((item) => item.value === innerTab.value)) selectTab('posts')
})

// Replies/Likes share one activity instance, loaded lazily per tab.
watch([innerTab, profileId], ([current, id]) => {
  if (!import.meta.client || !id) return
  if (current === 'replies') void activity.loadInitial(id, 'comment')
  else if (current === 'likes') void activity.loadInitial(id, 'like')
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
  <div class="flex flex-col" :style="themeVars">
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
        :avatar-uploading="avatarUploading"
        :banner-uploading="bannerUploading"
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
        @edit-avatar="avatarInput?.click()"
        @edit-banner="bannerInput?.click()"
        @show-relations="openRelations"
      />

      <template v-if="isSelf">
        <input ref="avatarInput" type="file" accept="image/*" class="hidden" @change="onProfileImagePicked($event, 'avatars')">
        <input ref="bannerInput" type="file" accept="image/*" class="hidden" @change="onProfileImagePicked($event, 'banners')">
      </template>

      <!-- Whatever the host wants between the hero and the tabs (the You tab's
           reputation strip). -->
      <slot name="under-hero" />

      <div
        class="sticky top-0 z-10 flex items-center gap-1 border-b border-default bg-default/85 backdrop-blur"
        :class="panel ? 'px-2 py-1.5' : 'mt-4 px-4 py-1.5 sm:px-6'"
      >
        <div class="min-w-0 flex-1">
          <UiSegmentedControl
            fill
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

      <!-- Posts -->
      <div v-if="innerTab === 'posts'" class="flex flex-col gap-3" :class="contentClass">
        <CommunityComposer v-if="own" class="-mx-2 -mt-2" @posted="onPosted" />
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
              :editable="isSelf"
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
            :editable="isSelf"
            @pin="onPinPost(post, $event)"
            @delete="pendingDeletePost = post"
          />
        </template>
        <p v-else class="py-12 text-center text-sm text-muted">
          {{ own ? t('account.profile.feed.emptyOwner') : t('account.profile.hero.emptyPosts') }}
        </p>
      </div>

      <!-- Widgets portfolio -->
      <div v-else-if="innerTab === 'widgets'" class="flex flex-col gap-3" :class="contentClass">
        <template v-if="widgetPosts.length">
          <CommunityPostCard
            v-for="post in widgetPosts"
            :key="post.id"
            :post="post"
            v-bind="authorProps"
            interactive
            :editable="isSelf"
            @pin="onPinPost(post, $event)"
            @delete="pendingDeletePost = post"
          />
        </template>
        <p v-else class="py-12 text-center text-sm text-muted">
          {{ t('account.profile.hero.emptyWidgets') }}
        </p>
      </div>

      <!-- Marketplace activity -->
      <div v-else-if="innerTab === 'activity'" class="flex flex-col gap-3" :class="contentClass">
        <MarketplaceActivityFeed
          :actor-id="profileId ?? undefined"
          :limit="40"
          :dense="panel"
          @open="openMarketItem"
        />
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

      <!-- The three owner surfaces. Each is wrapped in a plain block: they were
           written as `flex-1` panes of a full-height panel, and a flex item with
           `min-h-0 flex-1` inside this auto-height column collapses to nothing. -->
      <!-- Answer inbox -->
      <div v-else-if="innerTab === 'inbox'" class="min-h-48">
        <CommunityYouInbox />
      </div>

      <!-- Connection requests -->
      <div v-else-if="innerTab === 'requests'" class="min-h-48">
        <CommunityConnectionRequests />
      </div>

      <!-- Everything saved in from other platforms, across every board -->
      <div v-else-if="innerTab === 'saved'" class="min-h-48">
        <CommunitySavedLinksGrid />
      </div>

      <!-- The trophy case: every badge, what it means, and since when -->
      <div v-else-if="innerTab === 'badges'" class="min-h-48">
        <CommunityYouBadges />
      </div>

      <!-- Replies / Likes -->
      <div v-else class="flex flex-col gap-3" :class="contentClass">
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
            :interactive="own"
          />
        </template>
        <p v-else class="py-12 text-center text-sm text-muted">
          {{ innerTab === 'replies' ? t('account.profile.hero.emptyReplies') : t('account.profile.hero.emptyLikes') }}
        </p>
        <div ref="activitySentinel" class="h-px" />
        <div v-if="activity.loadingMore.value" class="flex justify-center py-3">
          <UIcon name="i-lucide-loader-circle" class="size-4 animate-spin text-dimmed" />
        </div>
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

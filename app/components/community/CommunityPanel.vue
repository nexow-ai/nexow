<script setup lang="ts">
// The Community side panel: the social side of Nexow, in five named places.
//
//  - Home:          the timeline (everyone / friends / following), with what is
//                   happening around it — live rooms, trending posts, people to
//                   follow, your own progress and the way into governance. Every
//                   like/reaction/comment lands live (useCommunityLive).
//  - Explore:       the same feed as a Mosaic of phone-shaped cards or TikTok-style
//                   reels, narrowed by widget category or hashtag.
//  - Rooms:         community rooms — a global Main room, public rooms anyone can
//                   browse/join and invite-only private rooms.
//  - Messages:      1:1 and group conversations, and the people you can write to.
//  - Notifications: everything else that reaches you — activity, requests, notices,
//                   saved links.
//
// Two things are NOT tabs. Search is a field in the title bar (`/`) whose results
// lie over whatever tab is showing. The DAO is reached from Home's Governance card,
// from Account → Reputation and from its own links (`?community=dao&proposal=<id>`),
// and opens over the panel with its way back.
//
// One Create action, in the title bar, starts a post or a room.
//
// Narrow, the five places are a labelled tab row. Wide — maximized, or dragged wide
// (usePanelWide) — they are a list down the left, the content takes the middle and
// Home's context moves to a column on the right. The viewer's own profile lives in
// Account → Profile. Per-action auth: reads are public, actions call openAuth.
import { notify } from '~/utils/notify'
import { friendTagLabel } from '~/utils/community/friendTags'
import { publicPostPath } from '~/utils/community/postUrl'
import { COMMUNITY_ICON } from '~/composables/ui-chrome/useCommunity'
import { usePanelSettled } from '~/composables/ui-chrome/usePanelLife'
import { PROFILE_POST_INTERACTIONS_KEY } from '~/composables/account/useProfilePostInteractions'
import type { FeedMode, FeedScope, FeedView } from '~/composables/community/useCommunityFeed'
import type { CommunityFeedItem } from '~/types/profileFeed'
import { NO_FEED_FILTER, feedFilterFromQuery, isFeedFilterActive, type FeedFilter } from '~/utils/community/feedFilter'
import { categoryLabelKey } from '~/widgets/categoryStyle'
import type { WidgetCategory } from '~/codegen/metaContract'
import { useCommunityTrending } from '~/composables/community/useCommunityTrending'
import { unreadBadge, useCommunityUnread } from '~/composables/community/useCommunityUnread'

type CommunityTab = 'home' | 'explore' | 'chat' | 'messages' | 'notifications'
/** What lies over the active tab: the search, or the DAO. */
type CommunityOverlay = 'search' | 'dao'

const { communityOpen, communityActiveTab, communityUrlTab, composeRequested, targetTabRequest, closeCommunity, profilePeekHandle, closeProfilePeek, openCommunityProfile } = useCommunity()
// Unread DMs: loaded when the panel opens; realtime only runs while a DM surface is mounted.
const dmFriends = useCommunityFriends()
onMounted(() => { void dmFriends.loadUnread() })
watch(communityOpen, (open) => { if (open) void dmFriends.loadUnread() })
// Pending connection requests feed the Notifications count (useCommunityUnread).
const connectionRequests = useConnectionRequests()
onMounted(() => { void connectionRequests.ensureLoaded() })
const unread = useCommunityUnread()
const { widthFor, overlayActive, panelResizable, isResizing } = usePanelBehavior()
const { isPanelExpanded, togglePanelExpanded } = usePanelExpand()
const panelInfo = usePanelInfoMenu('community')
// The column is "wide" once it can hold the places as a side list (maximized, or a
// side panel dragged wide): one flag for both, measured on the column itself.
const { el: panelColumn, wide } = usePanelWide()
const auth = useAuth()
const { openAuth } = useAuthModal()
const feed = useCommunityFeed()
const chatRooms = useChatRooms()
const { t } = useI18n({ useScope: 'global' })

// Open AND done sliding in. The chat rooms and the feed below load on this rather
// than on the open click, so their fetch and first re-render land on a panel at rest
// instead of on the frames of its slide-in. Closing flips it back at once.
const panelSettled = usePanelSettled(communityOpen)

// Loaded/kept live here (not by ChatTab itself) so the Chat tab's unread chip
// stays fresh even while another tab is open — same reason useCommunityFriends
// is owned by AccountPanel rather than the Messages tab it feeds.
watch(
  () => [panelSettled.value, auth.isAuthenticated.value] as const,
  ([open, authed]) => {
    if (!import.meta.client) return
    if (open && authed) {
      void chatRooms.load()
      chatRooms.startRealtime()
    } else {
      chatRooms.stopRealtime()
    }
  },
  { immediate: true }
)

// Likes/reactions/comments run through the shared interactions store the post
// cards inject — writes are auth-gated there (signed-out taps open the modal).
// It holds the live stream only while the panel is open and settled (a closed
// panel stays mounted).
const panelPostIds = computed(() => feed.items.value.map(item => item.id))
provide(PROFILE_POST_INTERACTIONS_KEY, useProfilePostInteractions(panelPostIds, { active: panelSettled }))

const trending = useCommunityTrending()
// A post opened from somewhere other than its own card — a trending card, the
// live line — opens in the post modal (it fetches the post itself).
const openedPostId = ref<string | null>(null)

// Follow stays feed-level: it fans out across every post by the author.
async function onFollow(post: CommunityFeedItem) {
  const uid = auth.userId.value
  if (!uid) {
    // Claims can lag the live session by a beat — only prompt when truly signed out.
    if (!auth.isAuthenticated.value) openAuth('email')
    return
  }
  const { error } = await feed.toggleFollow(post.profile_id, uid, post.following_author)
  if (error) {
    notify({ level: 'error', title: t('community.actions.followFailed') })
  }
}

const tab = ref<CommunityTab>('home')
const overlay = ref<CommunityOverlay | null>(null)
/** Both feed tabs read one feed (useCommunityFeed), each in its own shape. */
const feedTab = computed(() => tab.value === 'home' || tab.value === 'explore')
// Everyone / friends / following, a toggle inside the feed (following used to
// be a separate tab). Sticky while the panel lives; signed-out users only get
// 'discover'.
const scope = ref<FeedScope>('discover')
watch(tab, (next) => {
  communityActiveTab.value = next
  // Picking a tab exits an open profile peek, the search and the DAO — the tab
  // body takes over.
  closeProfilePeek()
  overlay.value = null
}, { immediate: true })

// Maximized (the shared title-bar control every panel now carries): this panel's
// column is lifted into a fullscreen sheet — `.chrome-panel-expanded` plus
// `--full` so Discover's mosaic can use the width instead of a reading column.
const expanded = computed(() => communityOpen.value && isPanelExpanded('community'))

// Mosaic or reels — two views over the same feed. Declared before the deep-link
// reader below so a shared/returned URL can restore them.
const view = ref<FeedView>('explore')
/** Only widgets / one widget category — applied by the server (useCommunityFeed). */
const feedFilter = ref<FeedFilter>({ ...NO_FEED_FILTER })
// Post open in the Explore big modal (null = closed).
const exploreFocus = ref<string | null>(null)
/** The New post dialog. */
const composeOpen = ref(false)

// Deep-link: /?community=<tab>[&view=<filter>][&post=<id>] mirrors the open
// panel, active tab, content view and Explore anchor so a refresh, a shared link,
// or coming BACK from a full profile/post page lands on the same view — without
// this, leaving the feed for a profile page loses your place.
//
// The panel key and the tab belong to the shared deep-link engine (which owns one
// key per surface for the whole app); what stays HERE is `view` and `post`, which
// only mean something while the feed is showing. The tab is published to the
// engine through `communityUrlTab` below, so the key still has exactly one writer.
// The pre-bare-key form (/?panel=community&tab=…) is still read.
const route = useRoute()
const router = useRouter()
// Settings → General "URL sync": `view`/`post` are written HERE (not by the
// deep-link engine), so this writer honours the same switch the engine does.
const { urlSync } = useUrlBehavior()
// /?community=chat&room=<id> (also reached from the public /r/<id> page's
// "Open"/"Join" buttons) opens straight into that room instead of Main.
// Read-only here — ChatTab owns clearing/consuming the request.
const requestedRoomId = computed(() => (tab.value === 'chat' && route.query.room) ? String(route.query.room) : null)
// An invite link to a private room (0210): ChatTab shows what it opens, then joins.
const requestedInvite = computed(() => (tab.value === 'chat' && route.query.invite) ? String(route.query.invite) : null)
// /?community=dao&proposal=<id> (the link committed into every on-chain proposal's
// descriptionLink) opens that proposal's detail. DaoTab owns clearing it.
const requestedProposalId = computed(() => (overlay.value === 'dao' && route.query.proposal) ? String(route.query.proposal) : null)
const URL_TABS: readonly CommunityTab[] = ['home', 'explore', 'chat', 'messages', 'notifications']
const URL_VIEWS: readonly FeedView[] = ['explore', 'reels']

// Every name a link has ever used for a place in this panel still lands somewhere
// sensible: the old tabs (discover, search, people, dao, inbox, contacts,
// marketplace), the feed scopes that were once tabs (following, friends) and the
// profile that moved to Account (you).
function applyRequestedTab(requested: string) {
  closeProfilePeek()
  // Legacy: Community → You moved to Account → Profile.
  if (requested === 'you') {
    useAccount().openAccountTab('profile')
    closeCommunity()
    return
  }
  if ((URL_TABS as readonly string[]).includes(requested)) {
    tab.value = requested as CommunityTab
    overlay.value = null
  } else if (requested === 'discover' || requested === '') {
    // The old Discover was the mosaic: a link that names a view, a post or a
    // category means Explore; a bare one means the front door.
    const explore = !!(route.query.view || route.query.post || route.query.category)
    tab.value = explore ? 'explore' : 'home'
    overlay.value = null
  } else if (requested === 'following' || requested === 'friends') {
    tab.value = 'home'
    scope.value = requested
    overlay.value = null
  } else if (requested === 'search' || requested === 'people') {
    openSearch(requested === 'people')
  } else if (requested === 'dao') {
    overlay.value = 'dao'
  } else if (requested === 'inbox') {
    // The old Inbox opened on what needs an answer: that is Notifications now.
    tab.value = 'notifications'
    overlay.value = null
  } else if (requested === 'contacts') {
    // Contacts are the people lists of Messages.
    tab.value = 'messages'
    overlay.value = null
  } else if (requested === 'marketplace') {
    tab.value = 'explore'
    overlay.value = null
  }
}

const linkedCommunity = computed(() => {
  if (route.path !== '/') return null
  if ('community' in route.query) return String(route.query.community ?? '')
  if (route.query.panel === 'community') return String(route.query.tab ?? '')
  return null
})

if (import.meta.client && linkedCommunity.value !== null) {
  communityOpen.value = true
  applyRequestedTab(linkedCommunity.value)
  const requestedView = String(route.query.view ?? '')
  // Anything that isn't one of today's two views (the old Feed timeline, the old
  // image/video/widget shelves) lands on the mosaic; `?view=widget` and
  // `?category=<slug>` narrow it the way they meant to.
  view.value = (URL_VIEWS as readonly string[]).includes(requestedView) ? requestedView as FeedView : 'explore'
  feedFilter.value = feedFilterFromQuery(requestedView, route.query.category)
  const requestedPost = String(route.query.post ?? '')
  if (requestedPost && view.value === 'explore') exploreFocus.value = requestedPost
}

// Immediate: the panel's code is loaded on demand, so a link (or a caller) can ask
// for a place BEFORE this component exists. The request waits in shared state and is
// honoured as the panel mounts — without this the panel opened on Home and the
// address bar was rewritten to match, losing where the link pointed.
watch(targetTabRequest, (request) => {
  if (request) applyRequestedTab(request.tab)
}, { immediate: true })

// What the `community` query key encodes: the DAO or the search when one lies over
// the panel, else the active tab — except Home in a narrowed scope, which keeps the
// scope as its deep-link value ('following' is also the old Following-tab format).
const urlTab = computed(() => {
  if (overlay.value) return overlay.value
  return tab.value === 'home' && scope.value !== 'discover' ? scope.value : tab.value
})

// Publish the tab to the deep-link engine, which writes the `community` key.
watch(urlTab, (current) => {
  communityUrlTab.value = current
}, { immediate: true })

watch(
  () => [communityOpen.value, route.path, view.value, exploreFocus.value, feedFilter.value.category, urlSync.value, tab.value] as const,
  ([open, path, currentView, focusedPost, category, sync]) => {
    if (!import.meta.client) return
    if (path !== '/') {
      if (open) closeCommunity()
      return
    }
    const mirror = sync && open && tab.value === 'explore'
    // 'explore' is the default view → only non-default views hit the URL; the
    // Explore anchor only makes sense while the mosaic view is active.
    const nextView = mirror && currentView !== 'explore' ? currentView : undefined
    const nextPost = mirror && currentView === 'explore' && focusedPost ? focusedPost : undefined
    const nextCategory = mirror && category ? category : undefined
    const query = { ...route.query }
    if (
      (query.view ?? undefined) === nextView
      && (query.post ?? undefined) === nextPost
      && (query.category ?? undefined) === nextCategory
    ) return
    if (nextView) query.view = nextView
    else delete query.view
    if (nextPost) query.post = nextPost
    else delete query.post
    if (nextCategory) query.category = nextCategory
    else delete query.category
    // The URL is a cosmetic mirror of panel state — a failed/aborted replace
    // (redundant navigation, torn-down test environment) must never surface
    // as an unhandled rejection.
    router.replace({ query }).catch(() => {})
  },
  { immediate: true }
)

watch(composeRequested, () => {
  if (!feedTab.value) tab.value = 'home'
  closeProfilePeek()
  overlay.value = null
  composeOpen.value = true
})

// Hashtag intent (a #tag clicked in any post/comment): route the feed to the
// tag. If the current tab isn't a feed tab, setting the ref silently and
// switching tabs lets the main feed watcher do the (single) reload.
const { activeTag, clearTag, openTag } = useCommunityHashtag()
watch(activeTag, (next) => {
  const target = next ?? null
  if (feed.tag.value === target) return
  // A tag is read on a feed: leave the search or the DAO it was clicked in.
  if (target) overlay.value = null
  if (target && !feedTab.value) {
    feed.tag.value = target
    tab.value = 'home'
    return
  }
  void feed.setTag(target)
}, { immediate: true })

function onClearTag() {
  clearTag()
  void feed.setTag(null)
}

const tabItems = computed(() => {
  const rooms = unread.rooms.value
  const messages = unread.messages.value
  const alerts = unread.notifications.value
  const items: { value: CommunityTab, label: string, icon: string, chip?: { show: boolean, text?: string } }[] = [
    { value: 'home', label: t('community.tabs.home'), icon: 'i-lucide-house' },
    { value: 'explore', label: t('community.tabs.explore'), icon: 'i-lucide-compass' },
    { value: 'chat', label: t('community.tabs.rooms'), icon: 'i-lucide-radio', chip: { show: rooms > 0, text: unreadBadge(rooms) } },
    { value: 'messages', label: t('community.tabs.messages'), icon: 'i-lucide-message-circle', chip: { show: messages > 0, text: unreadBadge(messages) } },
    { value: 'notifications', label: t('community.tabs.notifications'), icon: 'i-lucide-bell', chip: { show: alerts > 0, text: unreadBadge(alerts) } }
  ]
  return items
})

// --- Search: a field in the title bar, results over the active tab ---------------
// Plain ref rather than useTemplateRef — the latter breaks under mountSuspended.
const searchPanel = ref<{ showPeople: () => void, focus?: () => void } | null>(null)

function openSearch(people = false) {
  closeProfilePeek()
  overlay.value = 'search'
  // The search mounts behind a transition; ask once it is there.
  void nextTick(() => {
    if (people) searchPanel.value?.showPeople()
    else searchPanel.value?.focus?.()
  })
  if (people) setTimeout(() => searchPanel.value?.showPeople(), 250)
}

function closeOverlay() {
  overlay.value = null
}

/** `/` opens the search from anywhere in the panel (not while typing), Escape leaves
 *  the search or the DAO. */
function onPanelKeydown(event: KeyboardEvent) {
  const target = event.target as HTMLElement | null
  const typing = !!target?.closest('input, textarea, select, [contenteditable=""], [contenteditable="true"]')
  if (event.key === '/' && !typing && !event.metaKey && !event.ctrlKey && !event.altKey) {
    event.preventDefault()
    openSearch()
    return
  }
  if (event.key === 'Escape' && overlay.value) {
    event.stopPropagation()
    closeOverlay()
  }
}

// --- Create: the one place a post or a room starts from -------------------------
/** Bumped to ask the Rooms tab for its new-room dialog. */
const roomCreateRequest = ref(0)
const createItems = computed(() => [[
  { label: t('community.create.post'), icon: 'i-lucide-pen-line', onSelect: () => openCompose() },
  {
    label: t('community.create.room'),
    icon: 'i-lucide-radio',
    onSelect: () => {
      if (!auth.isAuthenticated.value) return openAuth('email')
      closeProfilePeek()
      tab.value = 'chat'
      void nextTick(() => { roomCreateRequest.value++ })
    }
  }
]])

const emptyText = computed(() => {
  const category = feedFilter.value.category
  if (category) return t('community.filters.emptyCategory', { category: t(categoryLabelKey(category), category) })
  if (feedFilter.value.widgetsOnly) return t('community.filters.emptyWidgets')
  if (view.value === 'reels') return t('community.explore.reelsEmpty')
  if (feed.tag.value) return t('community.feed.emptyTag')
  if (feed.friendTag.value) {
    return t('community.friendTags.emptyFeed', {
      tag: friendTagLabel(feed.friendTag.value, t)
    })
  }
  if (feed.mode.value === 'friends') return t('community.feed.emptyFriends')
  if (feed.mode.value === 'following') return t('community.feed.emptyFollowing')
  return t('community.feed.emptyDiscover')
})

// Every empty feed offers the one action that fills it: lift the filters that
// narrowed it, join (signed out), find people (Friends / Following run dry because
// you follow no one back yet), or write the first post.
const { action: emptyAction, label: emptyActionLabel, icon: emptyActionIcon } = useFeedEmptyAction(feed, feedFilter, auth.isAuthenticated)

function onEmptyAction() {
  switch (emptyAction.value) {
    case 'clear':
      if (feed.tag.value) onClearTag()
      if (feed.friendTag.value) onFriendTagChange(null)
      if (isFeedFilterActive(feedFilter.value)) onFeedFilterChange({ ...NO_FEED_FILTER })
      return
    case 'signup':
      openAuth('email')
      return
    case 'compose':
      openCompose()
      return
    default:
      openSearch(true)
  }
}

/** A widget category picked in the search: Explore, narrowed to it. */
function onBrowseCategory(category: WidgetCategory) {
  feedFilter.value = { widgetsOnly: true, category }
  exploreFocus.value = null
  overlay.value = null
  if (tab.value === 'explore') void feed.setFilter(feedFilter.value)
  else tab.value = 'explore'
}

function onFriendTagChange(next: string | null) {
  exploreFocus.value = null
  void feed.setFriendTag(next)
}

function onViewChange(next: FeedView) {
  view.value = next
  exploreFocus.value = null
}

function onFeedFilterChange(next: FeedFilter) {
  feedFilter.value = next
  exploreFocus.value = null
  void feed.setFilter(next)
}

const reelsActive = computed(() => view.value === 'reels')

// --- Discovery + live -----------------------------------------------------------

/** Trending surfaces only make sense on the unfiltered everyone-feed. */
const showDiscovery = computed(() =>
  scope.value === 'discover' && !feed.tag.value && !isFeedFilterActive(feedFilter.value)
)

function onTagSelect(next: string | null) {
  if (next) openTag(next)
  else onClearTag()
}

/** The post open beside the timeline (wide) — null = the context column. */
const focusedPost = ref<string | null>(null)
const focusedItem = computed(() =>
  focusedPost.value ? feed.items.value.find(item => item.id === focusedPost.value) ?? null : null
)

/** Wide, a post opens beside the timeline; narrow, in the post modal. */
function openPost(postId: string) {
  if (wide.value && tab.value === 'home' && !overlay.value) focusedPost.value = postId
  else openedPostId.value = postId
}

function openTrendingPost(post: CommunityFeedItem) {
  openPost(post.id)
}

function onTimelineOpen(post: CommunityFeedItem) {
  openPost(post.id)
}

// The side-by-side post only exists wide, on Home.
watch(() => [wide.value, tab.value, scope.value] as const, () => { focusedPost.value = null })

/** A live room from Discover's "Live now" row opens in Rooms (?community=chat&room=). */
function openLiveRoom(roomId: string) {
  overlay.value = null
  void router.replace({ path: '/', query: { ...route.query, community: 'chat', room: roomId } })
}

function openPeopleProfile(username: string) {
  void openCommunityProfile(username)
}

// New posts from others wait behind the pill until the viewer asks for them.
async function revealPending() {
  await feed.flushPending()
  document.querySelector('[data-community-panel] [data-explore-scroller], [data-community-panel] .community-feed')?.scrollTo({ top: 0, behavior: 'smooth' })
}

function openCompose() {
  if (!auth.isAuthenticated.value) {
    openAuth('email')
    return
  }
  composeOpen.value = true
}

function onPosted() {
  void feed.refreshNewest()
}

/** Reels holds no modal/permalink opinion of its own — comment taps always
 *  land on the full post permalink, same as the mosaic's mobile behavior. */
function onReelsOpenPost(post: CommunityFeedItem) {
  void navigateTo({ path: publicPostPath(post.id), query: { from: 'discover' } })
}

// Switching scope reloads the feed — close an open Explore post modal so it
// can't anchor on a post outside the new window.
watch(scope, () => {
  exploreFocus.value = null
})

// Load / refresh the shared feed as the panel opens, the tab/scope changes, or
// auth flips (so signing in on the following scope pulls the timeline in).
// Client-only so SSR never fires the RPC or opens a Realtime channel. Signing
// out drops the scope back to everyone (the toggle is auth-only).
watch(
  () => [panelSettled.value, tab.value, scope.value, auth.isAuthenticated.value] as const,
  ([open, currentTab, currentScope, authed]) => {
    if (!import.meta.client) return
    if (!authed && currentScope !== 'discover') {
      scope.value = 'discover'
      return
    }
    if (!open || (currentTab !== 'home' && currentTab !== 'explore')) {
      feed.stopRealtime()
      return
    }
    void feed.loadInitial(currentScope as FeedMode, feedFilter.value)
    feed.startRealtime()
    void trending.load()
  },
  { immediate: true }
)
</script>

<template>
  <aside
    class="relative h-full shrink-0 overflow-hidden"
    :class="[
      !expanded && overlayActive ? 'bg-default/80 backdrop-blur' : 'bg-default',
      communityOpen ? 'border-l border-default' : '',
      'transition-[background-color,backdrop-filter] duration-200 ease-out',
      isResizing ? '' : 'transition-[width] duration-200 ease-out'
    ]"
    :style="{ width: communityOpen ? widthFor('community') + 'px' : '0px' }"
    data-community-panel
    @contextmenu.prevent="panelInfo.onContextMenu"
    @keydown="onPanelKeydown"
  >
    <UiPanelResizeHandle v-if="panelResizable && !expanded" :panel-id="'community'" />
    <UiPanelInfoMenu :panel-id="'community'" />
    <div
      ref="panelColumn"
      class="flex flex-col"
      :class="[expanded ? 'chrome-panel-expanded chrome-panel-expanded--full' : 'h-full', { 'panel-wide': wide }]"
      :style="expanded ? undefined : { width: widthFor('community') + 'px' }"
    >
      <header class="chrome-panel-header">
        <div class="flex min-w-0 items-center gap-2">
          <UiPanelSwitcher v-if="expanded" panel-id="community">
            <span class="flex min-w-0 items-center gap-2">
              <UIcon :name="COMMUNITY_ICON" class="size-4 shrink-0 text-muted" />
              <span class="truncate text-sm font-semibold text-highlighted">{{ t('community.title') }}</span>
            </span>
          </UiPanelSwitcher>
          <button
            v-else
            type="button"
            class="flex min-w-0 items-center gap-2 rounded-md text-left focus:outline-none focus-visible:ring-2 focus-visible:ring-primary/50"
            :aria-label="t('community.tabs.home')"
            @click="tab = 'home'; closeOverlay()"
            @dblclick="togglePanelExpanded('community')"
          >
            <UIcon :name="COMMUNITY_ICON" class="size-4 shrink-0 text-muted" />
            <span class="truncate text-sm font-semibold text-highlighted">{{ t('community.title') }}</span>
          </button>
          <CommunityActiveNow />
        </div>
        <div class="flex shrink-0 items-center gap-1">
          <!-- Search: a field's worth of room wide, its own button narrow. -->
          <UButton
            icon="i-lucide-search"
            :label="wide ? t('community.search.openHint') : undefined"
            :color="overlay === 'search' ? 'primary' : 'neutral'"
            :variant="wide ? 'subtle' : (overlay === 'search' ? 'soft' : 'ghost')"
            size="xs"
            :square="!wide"
            :class="wide ? 'h-5 w-64 justify-start py-0' : ''"
            :aria-label="t('community.search.openHint')"
            data-testid="community-search-open"
            @click="overlay === 'search' ? closeOverlay() : openSearch()"
          >
            <template v-if="wide" #trailing>
              <UKbd value="/" size="sm" class="ml-auto h-3.5 min-w-3.5 text-[10px]" />
            </template>
          </UButton>
          <UDropdownMenu :items="createItems" :content="{ align: 'end' }">
            <UButton
              icon="i-lucide-plus"
              :label="t('community.create.label')"
              color="primary"
              variant="soft"
              size="xs"
              class="h-5 py-0"
              data-testid="community-create"
            />
          </UDropdownMenu>
          <UiPanelExpandButton :panel-id="'community'" />
          <UButton
            icon="i-lucide-x"
            color="neutral"
            variant="ghost"
            size="xs"
            square
            :aria-label="$t('community.close')"
            @click="communityOpen = false"
          />
        </div>
      </header>

      <!-- Narrow: the places as a row under the title bar. Wide: a list down the
           left, the content in the middle, Home's context on the right. -->
      <div class="flex min-h-0 w-full flex-1" :class="wide ? 'flex-row' : 'flex-col'">
        <UiPanelTabs
          v-model="tab"
          :items="tabItems"
          :vertical="wide"
          :class="wide ? 'community-nav w-56 shrink-0 overflow-y-auto border-r border-default' : ''"
        >
          <template v-if="wide" #trailing>
            <div class="mt-auto flex flex-col gap-2 pt-3">
              <CommunityGovernanceCard compact @open="overlay = 'dao'" />
            </div>
          </template>
        </UiPanelTabs>

        <!-- Active tab body fills the sheet. Each tab manages its own scrolling. -->
        <div class="relative min-h-0 min-w-0 flex-1 overflow-hidden">
          <!-- Profile peek: someone else's profile slid over the active tab, with
               the feed kept mounted behind. Back returns exactly where you were;
               the full page stays one click away. -->
          <div v-if="profilePeekHandle" class="flex h-full min-h-0 flex-col">
            <div class="flex shrink-0 items-center justify-between gap-2 border-b border-default bg-default/90 px-2 py-1.5 backdrop-blur">
              <UButton
                icon="i-lucide-arrow-left"
                :label="t('community.profilePeek.back')"
                color="neutral"
                variant="ghost"
                size="xs"
                @click="closeProfilePeek()"
              />
              <span class="min-w-0 flex-1 truncate text-center text-xs font-medium text-muted">@{{ profilePeekHandle }}</span>
              <UButton
                :to="`/${encodeURIComponent(profilePeekHandle)}`"
                icon="i-lucide-maximize-2"
                :label="t('community.profilePeek.viewFull')"
                color="neutral"
                variant="subtle"
                size="xs"
              />
            </div>
            <div class="min-h-0 flex-1 overflow-y-auto">
              <!-- The same surface the public page renders, at panel scale — a
                   peeked profile and its /<username> page must not disagree. -->
              <AccountProfileSurface
                :key="profilePeekHandle"
                :username="profilePeekHandle"
                variant="panel"
              />
            </div>
          </div>

          <!-- The search, over the tab it was opened from. -->
          <div v-else-if="overlay === 'search'" class="flex h-full min-h-0 flex-col" data-testid="community-search-overlay">
            <div class="flex shrink-0 items-center gap-2 border-b border-default px-2 py-1.5">
              <UButton
                icon="i-lucide-arrow-left"
                :label="t('common.back')"
                color="neutral"
                variant="ghost"
                size="xs"
                :aria-label="t('community.search.close')"
                @click="closeOverlay"
              />
              <span class="min-w-0 flex-1 truncate text-right text-xs font-semibold text-highlighted">{{ t('community.search.open') }}</span>
            </div>
            <CommunitySearchPanel
              ref="searchPanel"
              class="min-h-0 flex-1"
              :active="panelSettled"
              @open-post="(id: string) => { openedPostId = id }"
              @browse-category="onBrowseCategory"
              @open-room="openLiveRoom"
            />
          </div>

          <!-- The DAO, with its way back. -->
          <div v-else-if="overlay === 'dao'" class="flex h-full min-h-0 flex-col" data-testid="community-dao-overlay">
            <div class="flex shrink-0 items-center gap-2 border-b border-default px-2 py-1.5">
              <UButton
                icon="i-lucide-arrow-left"
                :label="t('community.governance.back')"
                color="neutral"
                variant="ghost"
                size="xs"
                @click="closeOverlay"
              />
              <span class="min-w-0 flex-1 truncate text-right text-xs font-semibold text-highlighted">{{ t('community.governance.title') }}</span>
            </div>
            <CommunityDaoTab class="min-h-0 flex-1" :initial-proposal-id="requestedProposalId" />
          </div>

          <Transition v-else name="community-tab" mode="out-in">
            <div :key="tab" class="h-full overflow-hidden">
              <!-- Home: the timeline. -->
              <div v-if="tab === 'home'" class="relative isolate flex h-full flex-col">
                <!-- A soft glow of the theme colour behind the toolbar: depth, not motion. -->
                <span class="community-aurora" aria-hidden="true" />
                <CommunityDiscoverToolbar
                  v-if="auth.isAuthenticated.value"
                  :view="view"
                  :scope="scope"
                  hide-views
                  authed
                  @update:scope="(next: FeedScope) => { scope = next }"
                />
                <!-- Friends only: narrow to one of the viewer's own friend tags. -->
                <CommunityFriendTagFilter
                  v-if="auth.isAuthenticated.value && scope === 'friends'"
                  class="!pt-0 pb-2"
                  :model-value="feed.friendTag.value"
                  @update:model-value="onFriendTagChange"
                />
                <!-- Only what is in force (a hashtag, a category), so it can be lifted. -->
                <CommunityFeedFilterRail
                  :model-value="feedFilter"
                  :tag="feed.tag.value"
                  :categories="false"
                  :widgets="false"
                  @update:model-value="onFeedFilterChange"
                  @clear-tag="onClearTag"
                />
                <div class="relative min-h-0 flex-1">
                  <CommunityNewPostsPill :pending="feed.pending.value" @reveal="revealPending" />
                  <CommunityFeed
                    :items="feed.items.value"
                    :loading="feed.loading.value"
                    :loading-more="feed.loadingMore.value"
                    :done="feed.done.value"
                    :error="feed.error.value"
                    :empty-text="emptyText"
                    :empty-action-label="emptyActionLabel"
                    :empty-action-icon="emptyActionIcon"
                    :focused-id="focusedPost"
                    :fresh-ids="feed.freshIds.value"
                    selectable
                    @load-more="feed.loadMore()"
                    @follow="onFollow"
                    @open-post="onTimelineOpen"
                    @empty-action="onEmptyAction"
                  >
                    <!-- Narrow, what is happening around the timeline leads it; wide
                         it has a column of its own, and is not said twice. -->
                    <template v-if="showDiscovery && !wide" #top>
                      <div class="flex flex-col gap-1 pb-2 pt-1">
                        <CommunityLiveStrip :posts="feed.items.value" @open="openPost" />
                        <CommunityLiveRoomsRail @open="openLiveRoom" />
                        <CommunityTrendingRail @open="openTrendingPost" />
                      </div>
                    </template>
                    <template v-if="showDiscovery && !wide" #interstitial>
                      <div class="-mx-3 flex flex-col gap-3">
                        <CommunityFollowCards @open-profile="openPeopleProfile" />
                        <CommunityGovernanceCard class="mx-3" @open="overlay = 'dao'" />
                      </div>
                    </template>
                  </CommunityFeed>
                </div>
              </div>

              <!-- Explore: the mosaic, or reels. -->
              <div v-else-if="tab === 'explore'" class="relative isolate flex h-full flex-col">
                <span class="community-aurora" aria-hidden="true" />
                <CommunityDiscoverToolbar
                  :view="view"
                  :scope="scope"
                  :authed="auth.isAuthenticated.value"
                  show-shape
                  @update:view="onViewChange"
                  @update:scope="(next: FeedScope) => { scope = next }"
                >
                  <template #filters>
                    <CommunityFeedWidgetsSwitch
                      class="h-8"
                      :model-value="feedFilter"
                      @update:model-value="onFeedFilterChange"
                    />
                  </template>
                </CommunityDiscoverToolbar>
                <CommunityFriendTagFilter
                  v-if="auth.isAuthenticated.value && scope === 'friends'"
                  class="!pt-0 pb-2"
                  :model-value="feed.friendTag.value"
                  @update:model-value="onFriendTagChange"
                />
                <!-- The widget categories, by name, and the hashtag in force. -->
                <CommunityFeedFilterRail
                  :model-value="feedFilter"
                  :tag="feed.tag.value"
                  :widgets="false"
                  @update:model-value="onFeedFilterChange"
                  @clear-tag="onClearTag"
                />

                <div class="relative min-h-0 flex-1">
                  <CommunityNewPostsPill
                    v-if="!reelsActive"
                    :pending="feed.pending.value"
                    @reveal="revealPending"
                  />

                  <!-- Keyed by view so each switch plays the same short entrance. -->
                  <div :key="view" class="community-view h-full">
                    <CommunityExploreReelsView
                      v-if="reelsActive"
                      class="mx-auto max-w-[28rem]"
                      :items="feed.items.value"
                      :loading="feed.loading.value"
                      :loading-more="feed.loadingMore.value"
                      :done="feed.done.value"
                      :empty-text="emptyText"
                      :empty-action-label="emptyActionLabel"
                      @load-more="feed.loadMore()"
                      @follow="onFollow"
                      @open-post="onReelsOpenPost"
                      @close="onViewChange('explore')"
                      @empty-action="onEmptyAction"
                    />
                    <CommunityExploreGrid
                      v-else
                      v-model:focused="exploreFocus"
                      hide-shape-tabs
                      :items="feed.items.value"
                      :loading="feed.loading.value"
                      :loading-more="feed.loadingMore.value"
                      :done="feed.done.value"
                      :empty-text="emptyText"
                      :empty-action-label="emptyActionLabel"
                      :fresh-ids="feed.freshIds.value"
                      @load-more="feed.loadMore()"
                      @follow="onFollow"
                      @empty-action="onEmptyAction"
                    >
                      <template v-if="showDiscovery" #top>
                        <div class="flex flex-col gap-1 pb-1 pt-1">
                          <CommunityTrendingTags :active-tag="feed.tag.value" @select="onTagSelect" />
                        </div>
                      </template>
                    </CommunityExploreGrid>
                  </div>
                </div>
              </div>

              <CommunityChatTab
                v-else-if="tab === 'chat'"
                :initial-room-id="requestedRoomId"
                :initial-invite="requestedInvite"
                :create-request="roomCreateRequest"
              />
              <div v-else-if="tab === 'messages'" class="h-full">
                <AccountMessagesTab hub />
              </div>
              <CommunityActivityTab v-else />
            </div>
          </Transition>
        </div>

        <!-- Wide, on Home: the post opened from the timeline, or what is happening
             around it. -->
        <aside
          v-if="wide && tab === 'home' && !overlay && !profilePeekHandle"
          class="hidden shrink-0 flex-col border-l border-default lg:flex"
          :class="focusedPost ? 'w-[min(28rem,38%)]' : 'w-80'"
          data-testid="community-context"
        >
          <CommunityPostFocusPanel
            v-if="focusedPost"
            :post-id="focusedPost"
            :feed-item="focusedItem"
            show-follow
            @close="focusedPost = null"
            @follow="onFollow"
          />
          <CommunityContextColumn
            v-else
            :posts="feed.items.value"
            :discovery="showDiscovery"
            @open-post="openPost"
            @open-room="openLiveRoom"
            @open-profile="openPeopleProfile"
          />
        </aside>
      </div>
    </div>

    <!-- "Save to board" flow for the post cards' overflow menus. -->
    <CommunityBoardPickerModal />
    <!-- Posts opened from a trending card, the live line or the search. -->
    <CommunityPostModal v-model:post-id="openedPostId" />
    <!-- New post: the composer, from Create or any "send to a new post" action
         elsewhere in the app. -->
    <CommunityComposeModal v-model:open="composeOpen" @posted="onPosted" />
  </aside>
</template>

<style scoped>
.community-tab-enter-active,
.community-tab-leave-active {
  transition:
    opacity 0.16s ease,
    transform 0.18s cubic-bezier(0.22, 1, 0.36, 1);
}

.community-tab-enter-from {
  opacity: 0;
  transform: translateX(-12px);
}

.community-tab-leave-to {
  opacity: 0;
  transform: translateX(12px);
}

@media (prefers-reduced-motion: reduce) {
  .community-tab-enter-active,
  .community-tab-leave-active {
    transition: opacity 0.01s linear;
  }

  .community-tab-enter-from,
  .community-tab-leave-to {
    transform: none;
  }
}

/* Two theme-tinted pools of light at the top of Discover — static, so a closed
   panel costs nothing. */
.community-aurora {
  position: absolute;
  inset: 0 0 auto;
  height: 11rem;
  z-index: -1;
  pointer-events: none;
  background:
    radial-gradient(55% 90% at 8% 0%, color-mix(in oklch, var(--ui-primary) 20%, transparent), transparent 72%),
    radial-gradient(45% 80% at 92% 0%, color-mix(in oklch, oklch(0.66 0.2 330) 14%, transparent), transparent 72%);
  mask-image: linear-gradient(to bottom, black 35%, transparent);
}

.community-view {
  animation: community-view-in 300ms cubic-bezier(0.22, 1, 0.36, 1) backwards;
}

@keyframes community-view-in {
  from {
    opacity: 0;
    transform: translateY(8px) scale(0.99);
  }
}

@media (prefers-reduced-motion: reduce) {
  .community-view {
    animation: none;
  }
}
</style>

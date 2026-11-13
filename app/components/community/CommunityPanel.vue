<script setup lang="ts">
// The Community side panel: a tabbed social surface.
//  - Discover:  global latest feed (public, browsable signed-out) as a timeline
//               (Feed), a mosaic (Mosaic, the default) or Reels; one toolbar row
//               switches view / scope / filters. Trending tags + posts, people to
//               follow and a live activity line make it a place to DISCOVER, and
//               every like/reaction/comment lands live (useCommunityLive).
//  - Chat:      community rooms — a single global Main room everyone can post
//               in, plus public rooms anyone can browse/join and invite-only
//               private rooms. Distinct from 1:1/group DMs, which stay in the
//               floating dock (useMessagesPopup) and are untouched by this tab.
//  - DAO:       Nexow DAO placeholder
// The viewer's own profile lives in Account → Profile (legacy ?community=you
// deep links still land there). People/post search is a popover on the tab row
// (was the People tab) and a real Search tab once the panel is expanded.
// Messages and notifications live in the floating dock popups. Per-action
// auth: reads are public, actions call openAuth.
import { notify } from '~/utils/notify'
import { friendTagLabel } from '~/utils/community/friendTags'
import { publicPostPath } from '~/utils/community/postUrl'
import { COMMUNITY_ICON } from '~/composables/ui-chrome/useCommunity'
import { usePanelSettled } from '~/composables/ui-chrome/usePanelLife'
import { PROFILE_POST_INTERACTIONS_KEY } from '~/composables/account/useProfilePostInteractions'
import type { FeedMode, FeedScope, FeedView } from '~/composables/community/useCommunityFeed'
import type { CommunityFeedItem } from '~/types/profileFeed'
import { filterByContentKinds, type ContentKindFilter } from '~/utils/community/contentKindFilter'
import { useCommunityTrending } from '~/composables/community/useCommunityTrending'

type CommunityTab = 'discover' | 'chat' | 'dao' | 'search'

const { communityOpen, communityActiveTab, communityUrlTab, composeRequested, targetTabRequest, closeCommunity, profilePeekHandle, closeProfilePeek, openCommunityProfile } = useCommunity()
// DMs and notifications live in the floating dock popups now — old
// ?tab=messages / ?tab=inbox deep links (and openCommunityTab callers) are
// routed there.
const { openMessages } = useMessagesPopup()
const { openNotifications } = useNotificationsPopup()
const { widthFor, overlayActive, panelResizable, isResizing } = usePanelBehavior()
const { isPanelExpanded } = usePanelExpand()
const panelInfo = usePanelInfoMenu('community')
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

const tab = ref<CommunityTab>('discover')
// People/post search: a popover on the collapsed tab row, a real tab once
// the sheet is expanded (used to be a dedicated People tab).
const searchOpen = ref(false)
// Everyone / friends / following, a toggle inside the feed (following used to
// be a separate tab). Sticky while the panel lives; signed-out users only get
// 'discover'.
const scope = ref<FeedScope>('discover')
watch(tab, (next) => {
  communityActiveTab.value = next
  // Picking a tab exits an open profile peek — the tab body takes over.
  closeProfilePeek()
}, { immediate: true })

// Maximized (the shared title-bar control every panel now carries): this panel's
// column is lifted into a fullscreen sheet — `.chrome-panel-expanded` plus
// `--full` so Discover's mosaic can use the width instead of a reading column.
const expanded = computed(() => communityOpen.value && isPanelExpanded('community'))

// Explore is a client-side view (mosaic over the unfiltered feed), not a
// server filter — selecting it resets the RPC filter to 'all'. Declared before
// the deep-link reader below so a shared/returned URL can restore them.
const view = ref<FeedView>('explore')
/** Multi-select content kinds; empty = show every post. */
const contentKinds = ref<ContentKindFilter[]>([])
const filteredItems = computed(() => filterByContentKinds(feed.items.value, contentKinds.value))
// Post open in the Explore big modal (null = closed).
const exploreFocus = ref<string | null>(null)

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
// /?community=dao&proposal=<id> (the link committed into every on-chain proposal's
// descriptionLink) opens that proposal's detail. DaoTab owns clearing it.
const requestedProposalId = computed(() => (tab.value === 'dao' && route.query.proposal) ? String(route.query.proposal) : null)
const URL_TABS: readonly CommunityTab[] = ['discover', 'chat', 'dao']
const URL_VIEWS: readonly FeedView[] = ['feed', 'explore', 'reels']
// Legacy exclusive-filter deep links land on the mosaic with that kind selected.
const LEGACY_VIEW_KINDS: Record<string, ContentKindFilter> = {
  image: 'image',
  video: 'video',
  widget: 'widget'
}

// 'following' is no longer a tab — old links (and the URL writer below) encode
// the following scope of the Discover feed under the same `tab` param. 'people'
// stopped being a standalone tab: those links land on the Search tab when the
// sheet is expanded, or Discover with the search popover open when it isn't.
// 'contacts' is what the friends scope was called before mutual follows were
// named friends: links already out there still land where they meant to.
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
  } else if (requested === 'following' || requested === 'friends') {
    tab.value = 'discover'
    scope.value = requested
  } else if (requested === 'contacts') {
    tab.value = 'discover'
    scope.value = 'friends'
  } else if (requested === 'people' || requested === 'search') {
    if (expanded.value) {
      tab.value = 'search'
    } else {
      tab.value = 'discover'
      searchOpen.value = true
    }
  } else if (requested === 'marketplace') {
    tab.value = 'discover'
  } else if (requested === 'messages') {
    openMessages()
  } else if (requested === 'inbox') {
    openNotifications()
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
  if ((URL_VIEWS as readonly string[]).includes(requestedView)) {
    view.value = requestedView as FeedView
  } else if (requestedView === 'all' || requestedView in LEGACY_VIEW_KINDS) {
    view.value = 'explore'
    const kind = LEGACY_VIEW_KINDS[requestedView]
    if (kind) contentKinds.value = [kind]
  }
  const requestedPost = String(route.query.post ?? '')
  if (requestedPost && view.value === 'explore') exploreFocus.value = requestedPost
}

watch(targetTabRequest, (request) => {
  if (request) applyRequestedTab(request.tab)
})

// What the `tab` query param encodes: the active tab, except the Discover feed
// in a narrowed scope keeps the scope as its deep-link value ('following' is
// also the old Following-tab link format).
const urlTab = computed(() =>
  tab.value === 'discover' && scope.value !== 'discover' ? scope.value : tab.value
)

// Publish the tab to the deep-link engine, which writes the `community` key.
watch(urlTab, (current) => {
  communityUrlTab.value = current
}, { immediate: true })

watch(
  () => [communityOpen.value, route.path, view.value, exploreFocus.value, urlSync.value] as const,
  ([open, path, currentView, focusedPost, sync]) => {
    if (!import.meta.client) return
    if (path !== '/') {
      if (open) closeCommunity()
      return
    }
    const mirror = sync && open && tab.value === 'discover'
    // 'explore' is the default view → only non-default views hit the URL; the
    // Explore anchor only makes sense while the mosaic view is active.
    const nextView = mirror && currentView !== 'explore' ? currentView : undefined
    const nextPost = mirror && currentView === 'explore' && focusedPost ? focusedPost : undefined
    const query = { ...route.query }
    if ((query.view ?? undefined) === nextView && (query.post ?? undefined) === nextPost) return
    if (nextView) query.view = nextView
    else delete query.view
    if (nextPost) query.post = nextPost
    else delete query.post
    // The URL is a cosmetic mirror of panel state — a failed/aborted replace
    // (redundant navigation, torn-down test environment) must never surface
    // as an unhandled rejection.
    router.replace({ query }).catch(() => {})
  },
  { immediate: true }
)

watch(composeRequested, () => {
  tab.value = 'discover'
  // The composer only shows on the everyone feed.
  scope.value = 'discover'
  closeProfilePeek()
})

// Hashtag intent (a #tag clicked in any post/comment): route the feed to the
// tag. If the current tab isn't a feed tab, setting the ref silently and
// switching tabs lets the main feed watcher do the (single) reload.
const { activeTag, clearTag, openTag } = useCommunityHashtag()
watch(activeTag, (next) => {
  const target = next ?? null
  if (feed.tag.value === target) return
  const feedTab = tab.value === 'discover'
  if (target && !feedTab) {
    feed.tag.value = target
    tab.value = 'discover'
    return
  }
  void feed.setTag(target)
}, { immediate: true })

function onClearTag() {
  clearTag()
  void feed.setTag(null)
}

const tabItems = computed(() => {
  const items: { value: CommunityTab, label: string, icon: string, chip?: { show: boolean } }[] = [
    { value: 'discover', label: t('community.tabs.discover'), icon: 'i-lucide-compass' },
    {
      value: 'chat',
      label: t('community.tabs.rooms'),
      icon: 'i-lucide-message-circle',
      chip: { show: chatRooms.unreadRoomCount.value > 0 }
    },
    { value: 'dao', label: t('community.tabs.dao'), icon: 'i-lucide-landmark' }
  ]
  if (expanded.value) {
    items.push({ value: 'search', label: t('community.tabs.search'), icon: 'i-lucide-search' })
  }
  return items
})

// Collapsed: search is a popover. Expanded: it is a tab. Carry an open
// search across the toggle so the query isn't abandoned mid-type.
watch(expanded, (isExpanded) => {
  if (isExpanded) {
    if (searchOpen.value) {
      tab.value = 'search'
      searchOpen.value = false
    }
    return
  }
  if (tab.value === 'search') tab.value = 'discover'
})

const emptyText = computed(() => {
  if (view.value === 'reels') return t('community.explore.reelsEmpty')
  if (feed.tag.value) return t('community.feed.emptyTag')
  if (feed.friendTag.value) {
    return t('community.friendTags.emptyFeed', {
      tag: friendTagLabel(feed.friendTag.value, t)
    })
  }
  if (feed.mode.value === 'friends') return t('community.feed.emptyFriends')
  if (feed.mode.value === 'following') return t('community.feed.emptyFollowing')
  if (contentKinds.value.length && !filteredItems.value.length && feed.items.value.length) {
    return t('community.filters.emptyKinds')
  }
  return t('community.feed.emptyDiscover')
})

// Friends / Following run dry for exactly one reason: you don't follow anyone
// (back) yet. Explaining the mutual-follow rule without offering a way to act on
// it strands the viewer, so the empty state also opens the people search — the
// same surface the tab-row magnifier (or expanded Search tab) drives. It stays
// out of the way when the
// feed only *looks* empty: a hashtag/friend-tag filter narrowing it, or content
// kinds hiding posts that did load. Independent of the view — list, mosaic and
// Reels all empty out for the same reason.
const emptyActionLabel = computed(() => {
  if (!auth.isAuthenticated.value) return undefined
  if (feed.tag.value || feed.friendTag.value) return undefined
  if (feed.items.value.length) return undefined
  if (feed.mode.value !== 'friends' && feed.mode.value !== 'following') return undefined
  return t('community.feed.findPeople')
})

// Plain ref rather than useTemplateRef — the latter breaks under mountSuspended.
const searchPopover = ref<{ showPeople: () => void } | null>(null)

function onEmptyAction() {
  if (expanded.value) {
    tab.value = 'search'
    void nextTick(() => searchPopover.value?.showPeople())
    return
  }
  searchPopover.value?.showPeople()
  searchOpen.value = true
}

function onFriendTagChange(next: string | null) {
  exploreFocus.value = null
  void feed.setFriendTag(next)
}

function onFilterChange(next: FeedView) {
  view.value = next
  exploreFocus.value = null
  if (feed.filter.value !== 'all') void feed.setFilter('all')
}

function onContentKindsChange(next: ContentKindFilter[]) {
  contentKinds.value = next
  exploreFocus.value = null
}

const exploreActive = computed(() => view.value === 'explore')
const reelsActive = computed(() => view.value === 'reels')
const feedActive = computed(() => view.value === 'feed')

// --- Discovery + live -----------------------------------------------------------

/** Trending surfaces only make sense on the unfiltered everyone-feed. */
const showDiscovery = computed(() =>
  scope.value === 'discover' && !feed.tag.value && !contentKinds.value.length
)

function onTagSelect(next: string | null) {
  if (next) openTag(next)
  else onClearTag()
}

function openPost(postId: string) {
  openedPostId.value = postId
}

function openTrendingPost(post: CommunityFeedItem) {
  openedPostId.value = post.id
}

function openPeopleProfile(username: string) {
  void openCommunityProfile(username)
}

// New posts from others wait behind the pill. Reading the timeline from the very
// top, they slide straight in instead (after a beat, so a photo post's media rows
// have landed too).
const feedAtTop = ref(true)
const feedList = ref<{ scrollToTop: () => void } | null>(null)
let autoRevealTimer: ReturnType<typeof setTimeout> | null = null

watch(() => feed.pending.value.length, (count) => {
  if (autoRevealTimer) clearTimeout(autoRevealTimer)
  autoRevealTimer = null
  if (!count || !feedActive.value || !feedAtTop.value) return
  autoRevealTimer = setTimeout(() => {
    autoRevealTimer = null
    if (feedActive.value && feedAtTop.value) void feed.flushPending()
  }, 1500)
})

async function revealPending() {
  await feed.flushPending()
  if (feedActive.value) feedList.value?.scrollToTop()
  else document.querySelector('[data-explore-scroller]')?.scrollTo({ top: 0, behavior: 'smooth' })
}

// Floating compose button on the mosaic / reels: jump to the timeline and open the composer.
const composerRef = ref<{ expand: () => void } | null>(null)
function composeFromFab() {
  view.value = 'feed'
  exploreFocus.value = null
  void nextTick(() => {
    feedList.value?.scrollToTop()
    composerRef.value?.expand()
  })
}

onBeforeUnmount(() => {
  if (autoRevealTimer) clearTimeout(autoRevealTimer)
})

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
    if (!open || currentTab !== 'discover') {
      feed.stopRealtime()
      return
    }
    // Discover views filter client-side; the RPC always loads the unfiltered feed.
    void feed.loadInitial(currentScope as FeedMode, 'all')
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
    @contextmenu.prevent="panelInfo.onContextMenu"
  >
    <UiPanelResizeHandle v-if="panelResizable && !expanded" :panel-id="'community'" />
    <UiPanelInfoMenu :panel-id="'community'" />
    <div
      class="flex flex-col"
      :class="expanded ? 'chrome-panel-expanded chrome-panel-expanded--full' : 'h-full'"
      :style="expanded ? undefined : { width: widthFor('community') + 'px' }"
    >
      <header class="chrome-panel-header">
        <div class="flex min-w-0 items-center gap-2">
          <button
            type="button"
            class="flex min-w-0 items-center gap-2 rounded-md text-left focus:outline-none focus-visible:ring-2 focus-visible:ring-primary/50"
            :aria-label="t('community.tabs.discover')"
            @click="tab = 'discover'"
          >
            <UIcon :name="COMMUNITY_ICON" class="size-4 text-muted" />
            <span class="text-sm font-semibold text-highlighted">{{ t('community.title') }}</span>
          </button>
          <CommunityActiveNow />
        </div>
        <div class="flex items-center gap-1">
          <UDropdownMenu
            :items="[[
              { label: t('community.navigation.openFeedDiscover'), icon: 'i-lucide-layout-list', to: '/community/feed', target: '_blank' },
              { label: t('community.navigation.openFullCommunity'), icon: 'i-lucide-external-link', to: '/community', target: '_blank' }
            ]]"
            :content="{ align: 'end' }"
          >
            <UButton
              icon="i-lucide-external-link"
              color="neutral"
              variant="ghost"
              size="xs"
              square
              :aria-label="t('community.navigation.openElsewhere')"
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

      <UiPanelTabs v-model="tab" :items="tabItems">
        <template v-if="!expanded" #trailing>
          <CommunitySearchPopover ref="searchPopover" v-model:open="searchOpen" />
        </template>
      </UiPanelTabs>

      <!-- Active tab body fills the sheet. Each tab manages its own scrolling. -->
      <div class="flex min-h-0 w-full flex-1 flex-col">
      <div class="relative min-h-0 flex-1 overflow-hidden">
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

        <Transition v-else name="community-tab" mode="out-in">
        <div :key="tab" class="h-full overflow-hidden">
        <div
          v-if="tab === 'discover'"
          class="relative isolate flex h-full flex-col"
        >
          <!-- A soft glow of the theme colour behind the toolbar: depth, not motion. -->
          <span class="community-aurora" aria-hidden="true" />
          <!-- One row: view · scope · filters. -->
          <CommunityDiscoverToolbar
            :view="view"
            :scope="scope"
            :kinds="contentKinds"
            :friend-tag="feed.friendTag.value"
            :authed="auth.isAuthenticated.value"
            @update:view="onFilterChange"
            @update:scope="(next: FeedScope) => { scope = next }"
            @update:kinds="onContentKindsChange"
            @update:friend-tag="onFriendTagChange"
          />
          <CommunityTrendingTags :active-tag="feed.tag.value" @select="onTagSelect" />
          <CommunityLiveStrip :posts="feed.items.value" @open="openPost" />

          <div class="relative min-h-0 flex-1">
            <CommunityNewPostsPill
              v-if="!reelsActive"
              :pending="feed.pending.value"
              @reveal="revealPending"
            />

            <!-- Keyed by view so each switch plays the same short entrance. -->
            <div :key="view" class="community-view h-full">
              <CommunityFeed
                v-if="feedActive"
                ref="feedList"
                :items="filteredItems"
                :loading="feed.loading.value"
                :loading-more="feed.loadingMore.value"
                :done="feed.done.value"
                :error="feed.error.value"
                :empty-text="emptyText"
                :empty-action-label="emptyActionLabel"
                :fresh-ids="feed.freshIds.value"
                @load-more="feed.loadMore()"
                @follow="onFollow"
                @empty-action="onEmptyAction"
                @at-top="(atTop: boolean) => { feedAtTop = atTop }"
              >
                <template #top>
                  <div class="flex flex-col gap-3 px-3 pb-3 pt-1">
                    <CommunityComposer
                      v-if="auth.isAuthenticated.value && scope === 'discover'"
                      ref="composerRef"
                      flush
                      @posted="feed.refreshNewest()"
                    />
                    <div v-if="showDiscovery" class="-mx-3">
                      <CommunityTrendingRail @open="openTrendingPost" />
                    </div>
                  </div>
                </template>
                <template #interstitial>
                  <div v-if="showDiscovery" class="-mx-3">
                    <CommunityPeopleRail @open-profile="openPeopleProfile" />
                  </div>
                </template>
              </CommunityFeed>
              <CommunityExploreGrid
                v-else-if="exploreActive"
                v-model:focused="exploreFocus"
                :items="filteredItems"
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
                  <div class="pb-1 pt-1">
                    <CommunityTrendingRail @open="openTrendingPost" />
                  </div>
                </template>
                <template v-if="showDiscovery && auth.isAuthenticated.value" #band>
                  <CommunityPeopleRail @open-profile="openPeopleProfile" />
                </template>
              </CommunityExploreGrid>
              <CommunityExploreReelsView
                v-else-if="reelsActive"
                class="mx-auto max-w-[28rem]"
                :items="filteredItems"
                :loading="feed.loading.value"
                :loading-more="feed.loadingMore.value"
                :done="feed.done.value"
                :empty-text="emptyText"
                :empty-action-label="emptyActionLabel"
                @load-more="feed.loadMore()"
                @follow="onFollow"
                @open-post="onReelsOpenPost"
                @close="onFilterChange('explore')"
                @empty-action="onEmptyAction"
              />
            </div>

            <!-- Compose from the mosaic / reels: jump to the timeline's composer. -->
            <Transition name="community-fab">
              <UButton
                v-if="auth.isAuthenticated.value && scope === 'discover' && !feedActive"
                icon="i-lucide-pen-line"
                color="primary"
                size="lg"
                class="absolute bottom-4 right-4 z-20 rounded-full shadow-lg shadow-primary/30"
                :aria-label="t('community.toolbar.compose')"
                @click="composeFromFab"
              />
            </Transition>
          </div>
        </div>

        <CommunitySearchPanel
          v-else-if="tab === 'search'"
          ref="searchPopover"
        />
        <CommunityChatTab v-else-if="tab === 'chat'" :initial-room-id="requestedRoomId" />
        <CommunityDaoTab v-else :initial-proposal-id="requestedProposalId" />
        </div>
        </Transition>
      </div>
      </div>
    </div>

    <!-- "Save to board" flow for the post cards' overflow menus. -->
    <CommunityBoardPickerModal />
    <!-- Posts opened from a trending card or the live line. -->
    <CommunityPostModal v-model:post-id="openedPostId" />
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

.community-fab-enter-active,
.community-fab-leave-active {
  transition: opacity 180ms ease, transform 260ms cubic-bezier(0.34, 1.56, 0.64, 1);
}

.community-fab-enter-from,
.community-fab-leave-to {
  opacity: 0;
  transform: scale(0.6);
}
</style>

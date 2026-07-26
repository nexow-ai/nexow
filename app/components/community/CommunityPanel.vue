<script setup lang="ts">
// The Community side panel: a tabbed social surface.
//  - Discover:    global latest feed (public, browsable signed-out)
//  - Following:   posts from people the viewer follows (signed-in only)
//  - People:      user discovery / search + follow
//  - Messages:    opened from the floating dock, private DMs + social relations
// Discover/Following share one useCommunityFeed instance; switching reloads with
// the matching mode. Per-action auth: reads are public, actions call openAuth.
// (Your own profile lives in Account → Profile.)
import { notify } from '~/utils/notify'
import { PROFILE_POST_INTERACTIONS_KEY } from '~/composables/account/useProfilePostInteractions'
import type { FeedMode, FeedView } from '~/composables/community/useCommunityFeed'
import type { CommunityPerson } from '~/composables/community/useCommunityPeople'
import type { CommunityFeedItem } from '~/types/profileFeed'

type CommunityTab = 'discover' | 'people'
/** Feed scope inside the Discover tab: everyone vs followed authors only. */
type FeedScope = 'discover' | 'following'

const { communityOpen, communityActiveTab, communityExpanded, composeRequested, targetTabRequest, closeCommunity, profilePeekHandle, closeProfilePeek } = useCommunity()
// The Widgets filter chip links out to the Marketplace panel (the browsable
// widget catalogue) instead of filtering the feed in place.
const { openMarketplace } = useMarketplacePanel()
// DMs and notifications live in the floating dock popups now — old
// ?tab=messages / ?tab=inbox deep links (and openCommunityTab callers) are
// routed there.
const { openMessages } = useMessagesPopup()
const { openNotifications } = useNotificationsPopup()
const { widthFor, overlayActive, panelResizable, isResizing } = usePanelBehavior()
const panelInfo = usePanelInfoMenu('community')
const auth = useAuth()
const { openAuth } = useAuthModal()
const feed = useCommunityFeed()
const search = useCommunitySearch()
const { t } = useI18n({ useScope: 'global' })

// Likes/reactions/comments run through the shared interactions store the post
// cards inject — writes are auth-gated there (signed-out taps open the modal).
const panelPostIds = computed(() => {
  const ids = feed.items.value.map((item) => item.id)
  const seen = new Set(ids)
  for (const item of search.results.value) {
    if (!seen.has(item.id)) ids.push(item.id)
  }
  return ids
})
provide(PROFILE_POST_INTERACTIONS_KEY, useProfilePostInteractions(panelPostIds))

// Follow stays feed-level: it fans out across every post by the author.
async function onFollow(post: CommunityFeedItem) {
  const uid = auth.userId.value
  if (!uid) return openAuth('email')
  const next = !post.following_author
  const { error } = await feed.toggleFollow(post.profile_id, uid, post.following_author)
  if (error) {
    notify({ level: 'error', title: t('community.actions.followFailed') })
    return
  }
  // Mirror onto search results — the feed's toggle only flips its own window.
  for (const it of search.results.value) {
    if (it.profile_id === post.profile_id) it.following_author = next
  }
}

async function onFollowPerson(person: CommunityPerson) {
  if (!auth.userId.value) return openAuth('email')
  const { error } = await search.togglePersonFollow(person)
  if (error && error !== 'notSignedIn') notify({ level: 'error', title: t('community.people.followFailed') })
}

const tab = ref<CommunityTab>('discover')
// Everyone vs following-only, a toggle inside the feed (used to be a separate
// tab). Sticky while the panel lives; signed-out users only get 'discover'.
const scope = ref<FeedScope>('discover')
watch(tab, (next) => {
  communityActiveTab.value = next
  // Picking a tab exits an open profile peek — the tab body takes over.
  closeProfilePeek()
}, { immediate: true })

// Immersive mode: the open panel covers the app area (viewport-fixed, above
// sibling panels in the stack) and the tab surface centers in a readable column.
// Push vs overlay chrome matches every other side panel (overlayActive only).
const expanded = computed(() => communityOpen.value && communityExpanded.value)
const openingVisible = ref(false)
let openingTimer: ReturnType<typeof setTimeout> | null = null

watch(communityOpen, (open) => {
  if (openingTimer) clearTimeout(openingTimer)
  if (!open) {
    openingVisible.value = false
    openingTimer = null
    return
  }
  openingVisible.value = true
  openingTimer = setTimeout(() => {
    openingVisible.value = false
    openingTimer = null
  }, 520)
})

onBeforeUnmount(() => {
  if (openingTimer) clearTimeout(openingTimer)
})

// Explore is a client-side view (mosaic over the unfiltered feed), not a
// server filter — selecting it resets the RPC filter to 'all'. Declared before
// the deep-link reader below so a shared/returned URL can restore them.
const view = ref<FeedView>('explore')
// Post the Explore sub-feed is anchored on (null = mosaic).
const exploreFocus = ref<string | null>(null)

// Deep-link: /?panel=community&tab=<tab>[&view=<filter>][&post=<id>] mirrors
// the open panel, active tab, content view and Explore anchor so a refresh, a
// shared link, or coming BACK from a full profile/post page lands on the same
// view — without this, leaving the feed for a profile page loses your place.
// The URL is read once at setup — before the writer below runs — so a shared
// link wins over the persisted closed state; afterwards state is the source of
// truth.
const route = useRoute()
const router = useRouter()
const URL_TABS: readonly CommunityTab[] = ['discover', 'people']
const URL_VIEWS: readonly FeedView[] = ['explore', 'all', 'image', 'video', 'widget']

// 'following' is no longer a tab — old links (and the URL writer below) encode
// the following scope of the Discover feed under the same `tab` param.
function applyRequestedTab(requested: string) {
  closeProfilePeek()
  if ((URL_TABS as readonly string[]).includes(requested)) {
    tab.value = requested as CommunityTab
  } else if (requested === 'following') {
    tab.value = 'discover'
    scope.value = 'following'
  } else if (requested === 'marketplace') {
    tab.value = 'discover'
  } else if (requested === 'messages') {
    openMessages()
  } else if (requested === 'inbox') {
    openNotifications()
  }
}

if (import.meta.client && route.path === '/' && route.query.panel === 'community') {
  communityOpen.value = true
  applyRequestedTab(String(route.query.tab ?? ''))
  const requestedView = String(route.query.view ?? '')
  if ((URL_VIEWS as readonly string[]).includes(requestedView)) view.value = requestedView as FeedView
  const requestedPost = String(route.query.post ?? '')
  if (requestedPost && view.value === 'explore') exploreFocus.value = requestedPost
}

watch(targetTabRequest, (request) => {
  if (request) applyRequestedTab(request.tab)
})

// What the `tab` query param encodes: the active tab, except the Discover feed
// in following scope keeps its old 'following' deep-link value.
const urlTab = computed(() =>
  tab.value === 'discover' && scope.value === 'following' ? 'following' : tab.value
)

watch(
  () => [communityOpen.value, urlTab.value, route.path, view.value, exploreFocus.value] as const,
  ([open, current, path, currentView, focusedPost]) => {
    if (!import.meta.client) return
    if (path !== '/') {
      if (open) closeCommunity()
      return
    }
    const feedTab = tab.value === 'discover'
    // 'explore' is the default view → only non-default views hit the URL; the
    // Explore anchor only makes sense while the mosaic view is active.
    const nextView = feedTab && currentView !== 'explore' ? currentView : undefined
    const nextPost = feedTab && currentView === 'explore' && focusedPost ? focusedPost : undefined
    const query = { ...route.query }
    if (open) {
      if (
        query.panel === 'community' && query.tab === current
        && (query.view ?? undefined) === nextView && (query.post ?? undefined) === nextPost
      ) return
      query.panel = 'community'
      query.tab = current
      if (nextView) query.view = nextView
      else delete query.view
      if (nextPost) query.post = nextPost
      else delete query.post
    } else if (query.panel === 'community') {
      delete query.panel
      delete query.tab
      delete query.view
      delete query.post
    } else {
      return
    }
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
const { activeTag, clearTag } = useCommunityHashtag()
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

const tabItems = computed(() => [
  { value: 'people' as const, label: t('community.tabs.people'), icon: 'i-lucide-user-search' }
])

const isFeedTab = computed(() => tab.value === 'discover')

// Feed search is global across posts and people; it replaces the current feed tab
// while the query is active.
const searchActive = computed(() => isFeedTab.value && search.active.value)

const emptyText = computed(() => {
  if (searchActive.value) return t('community.search.empty')
  if (feed.tag.value) return t('community.feed.emptyTag')
  if (feed.mode.value === 'following') return t('community.feed.emptyFollowing')
  if (feed.filter.value === 'image') return t('community.feed.emptyImages')
  if (feed.filter.value === 'video') return t('community.feed.emptyVideos')
  if (feed.filter.value === 'widget') return t('community.feed.emptyWidgets')
  return t('community.feed.emptyDiscover')
})

function onFilterChange(next: FeedView) {
  view.value = next
  exploreFocus.value = null
  if (next === 'explore') {
    if (feed.filter.value !== 'all') void feed.setFilter('all')
    return
  }
  void feed.setFilter(next)
}

const exploreActive = computed(() => view.value === 'explore' && !searchActive.value)

// Switching scope reloads the feed — drop an open Explore sub-feed so the
// mosaic reflects the new window instead of anchoring on a stale post.
watch(scope, () => {
  exploreFocus.value = null
})

// Load / refresh the shared feed as the panel opens, the tab/scope changes, or
// auth flips (so signing in on the following scope pulls the timeline in).
// Client-only so SSR never fires the RPC or opens a Realtime channel. Signing
// out drops the scope back to everyone (the toggle is auth-only).
watch(
  () => [communityOpen.value, tab.value, scope.value, auth.isAuthenticated.value] as const,
  ([open, currentTab, currentScope, authed]) => {
    if (!import.meta.client) return
    if (!authed && currentScope === 'following') {
      scope.value = 'discover'
      return
    }
    if (!open || currentTab !== 'discover') {
      feed.stopRealtime()
      return
    }
    // Keep the active content view's server filter across reloads (scope
    // switches, URL-restored views) — loadInitial defaults it back to 'all'.
    void feed.loadInitial(currentScope as FeedMode, view.value === 'explore' ? 'all' : view.value)
    feed.startRealtime()
  },
  { immediate: true }
)
</script>

<template>
  <aside
    class="shrink-0 overflow-hidden"
    :class="[
      expanded ? 'fixed bottom-0 left-0 right-0 top-7 z-[80] bg-default' : 'relative h-full',
      !expanded && overlayActive ? 'bg-default/80 backdrop-blur' : '',
      !expanded ? 'bg-default' : '',
      communityOpen && !expanded ? 'border-l border-default' : '',
      expanded ? 'border-t border-default' : '',
      'transition-[background-color,backdrop-filter] duration-200 ease-out',
      isResizing || expanded ? '' : 'transition-[width] duration-200 ease-out'
    ]"
    :style="expanded ? {} : { width: communityOpen ? widthFor('community') + 'px' : '0px' }"
    @contextmenu.prevent="panelInfo.onContextMenu"
  >
    <UiPanelResizeHandle v-if="panelResizable && !expanded" :panel-id="'community'" />
    <UiPanelInfoMenu :panel-id="'community'" />
    <div
      class="flex h-full flex-col"
      :style="expanded ? { width: '100%' } : { width: widthFor('community') + 'px' }"
    >
      <header class="chrome-panel-header">
        <button
          type="button"
          class="flex min-w-0 items-center gap-2 rounded-md text-left focus:outline-none focus-visible:ring-2 focus-visible:ring-primary/50"
          :aria-label="t('community.tabs.discover')"
          @click="tab = 'discover'"
        >
          <UIcon name="i-lucide-users" class="size-4 text-muted" />
          <span class="text-sm font-semibold text-highlighted">{{ $t('community.title') }}</span>
          <UBadge v-if="feed.live.value" color="success" variant="subtle" size="sm">
            {{ $t('community.live') }}
          </UBadge>
        </button>
        <div class="flex items-center gap-1">
          <UButton
            :icon="communityExpanded ? 'i-lucide-minimize-2' : 'i-lucide-maximize-2'"
            color="neutral"
            variant="ghost"
            size="xs"
            square
            :aria-label="communityExpanded ? $t('community.collapse') : $t('community.expand')"
            @click="communityExpanded = !communityExpanded"
          />
          <UTooltip :text="$t('community.navigation.openFullCommunity')">
            <UButton
              to="/community"
              target="_blank"
              icon="i-lucide-external-link"
              color="primary"
              variant="soft"
              size="xs"
              square
              :aria-label="$t('community.navigation.openFullCommunity')"
            />
          </UTooltip>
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

      <!-- Tabs + active tab body, centered into a readable column when expanded.
           Each tab manages its own scrolling. -->
      <div
        class="flex min-h-0 w-full flex-1 flex-col"
        :class="expanded ? 'mx-auto max-w-2xl border-x border-default' : ''"
      >
      <UiPanelTabs v-model="tab" :items="tabItems" :fill="false" />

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
            <AccountPublicProfile :key="profilePeekHandle" :username="profilePeekHandle" panel />
          </div>
        </div>

        <div
          v-else-if="tab === 'discover'"
          class="flex h-full flex-col"
        >
          <div class="flex shrink-0 items-center gap-1.5 border-b border-default px-2.5 py-1.5">
            <CommunityPublicSearchInput
              v-model="search.query.value"
              input-class="flex-1"
              :placeholder="t('community.search.placeholder')"
              :clear-label="t('community.search.clear')"
              @clear="search.clear()"
            />
          </div>
          <CommunityComposer
            v-if="auth.isAuthenticated.value && scope === 'discover' && !searchActive"
            @posted="feed.refreshNewest()"
          />
          <div
            v-if="feed.tag.value && !searchActive"
            class="flex shrink-0 items-center gap-2 border-b border-default px-3 py-1.5"
          >
            <UIcon name="i-lucide-hash" class="size-3.5 shrink-0 text-primary" />
            <span class="min-w-0 flex-1 truncate text-xs font-medium text-highlighted">
              #{{ feed.tag.value }}
            </span>
            <UButton
              icon="i-lucide-x"
              color="neutral"
              variant="ghost"
              size="3xs"
              square
              :aria-label="t('community.feed.clearTag')"
              @click="onClearTag"
            />
          </div>
          <!-- Feed scope: everyone vs followed authors (signed-in only), on top
               of whatever content view is selected below. -->
          <div
            v-if="auth.isAuthenticated.value && !searchActive"
            class="flex shrink-0 justify-center px-3 pt-2"
            role="group"
            :aria-label="t('community.feed.scopeLabel')"
          >
            <div class="flex items-center gap-0.5 rounded-full bg-elevated/50 p-0.5 ring-1 ring-inset ring-default">
              <button
                v-for="s in (['discover', 'following'] as const)"
                :key="s"
                type="button"
                class="flex h-6 items-center gap-1.5 rounded-full px-3 text-xs font-medium transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-primary/60"
                :class="scope === s
                  ? 'bg-default text-highlighted shadow-xs'
                  : 'text-muted hover:text-highlighted'"
                :aria-pressed="scope === s"
                @click="scope = s"
              >
                <UIcon :name="s === 'discover' ? 'i-lucide-globe' : 'i-lucide-orbit'" class="size-3.5 shrink-0" />
                <span>{{ s === 'discover' ? t('community.feed.scopeEveryone') : t('community.tabs.following') }}</span>
              </button>
            </div>
          </div>
          <CommunityFeedFilters
            v-if="!searchActive"
            :model-value="view"
            widgets-link-out
            @update:model-value="onFilterChange"
            @open-widgets="openMarketplace()"
          />
          <div class="relative min-h-0 flex-1">
            <CommunityExploreGrid
              v-if="exploreActive"
              v-model:focused="exploreFocus"
              :items="feed.items.value"
              :loading="feed.loading.value"
              :loading-more="feed.loadingMore.value"
              :done="feed.done.value"
              :empty-text="emptyText"
              @load-more="feed.loadMore()"
              @follow="onFollow"
            />
            <CommunitySearchResults
              v-else-if="searchActive"
              :people="search.peopleResults.value"
              :posts="search.results.value"
              :loading="search.loading.value"
              :empty-text="emptyText"
              @follow-post="onFollow"
              @follow-person="onFollowPerson"
            />
            <CommunityFeed
              v-else
              :items="feed.items.value"
              :loading="feed.loading.value"
              :loading-more="feed.loadingMore.value"
              :done="feed.done.value"
              :error="feed.error.value"
              :empty-text="emptyText"
              @load-more="feed.loadMore()"
              @follow="onFollow"
            />
            <!-- Opening splash covers the feed/results surface only — header,
                 tabs, search, composer and filters stay interactive. -->
            <Transition
              enter-active-class="transition duration-150 ease-out"
              enter-from-class="opacity-0"
              enter-to-class="opacity-100"
              leave-active-class="transition duration-200 ease-in"
              leave-from-class="opacity-100"
              leave-to-class="opacity-0"
            >
              <div
                v-if="openingVisible && communityOpen && !searchActive"
                class="pointer-events-none absolute inset-0 z-20 overflow-hidden bg-default/70 backdrop-blur-[2px]"
                role="status"
                aria-live="polite"
              >
                <div class="absolute left-0 right-0 top-0 h-1 overflow-hidden bg-primary/10">
                  <div class="community-opening-bar h-full w-1/3 bg-primary" />
                </div>
                <div class="flex h-full items-center justify-center px-6">
                  <div class="flex min-w-44 items-center gap-3 rounded-full border border-default bg-default/90 px-4 py-2 shadow-lg">
                    <UIcon name="i-lucide-loader-circle" class="size-4 animate-spin text-primary" />
                    <span class="text-xs font-medium text-highlighted">{{ t('community.navigation.openingCommunity') }}</span>
                  </div>
                </div>
              </div>
            </Transition>
          </div>
        </div>

        <CommunityPeople v-else-if="tab === 'people'" />
      </div>
      </div>
    </div>
  </aside>
</template>

<style scoped>
.community-opening-bar {
  animation: community-opening-progress 0.9s ease-in-out infinite;
}

@keyframes community-opening-progress {
  0% {
    transform: translateX(-100%);
  }

  100% {
    transform: translateX(300%);
  }
}
</style>

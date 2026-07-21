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

type CommunityTab = 'discover' | 'following' | 'people' | 'messages' | 'inbox'

const { communityOpen, communityActiveTab, communityExpanded, composeRequested, targetTabRequest, closeCommunity } = useCommunity()
const { widthFor, overlayActive, panelResizable, isResizing } = usePanelBehavior()
const panelInfo = usePanelInfoMenu('community')
const auth = useAuth()
const { openAuth } = useAuthModal()
const feed = useCommunityFeed()
const search = useCommunitySearch()
const notifications = useCommunityNotifications()
const contacts = useCommunityContacts()
const conversations = useDirectConversations()
const dmGroups = useDmGroups()
const presence = useDmPresence()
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
watch(tab, (next) => {
  communityActiveTab.value = next
}, { immediate: true })

// Immersive mode: the open panel covers the app area (viewport-fixed, above the
// panel stack's z-40) and the tab surface centers in a readable column.
const expanded = computed(() => communityOpen.value && communityExpanded.value)
const floating = computed(() => overlayActive.value || communityOpen.value)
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

// Deep-link: /?panel=community&tab=<tab> mirrors the open panel + active tab so
// a refresh (or a shared link) lands on the same view. The URL is read once at
// setup — before the writer below runs — so a shared link wins over the
// persisted closed state; afterwards state is the source of truth.
const route = useRoute()
const router = useRouter()
const URL_TABS: readonly CommunityTab[] = ['discover', 'following', 'people', 'messages', 'inbox']

if (import.meta.client && route.path === '/' && route.query.panel === 'community') {
  communityOpen.value = true
  const requested = String(route.query.tab ?? '')
  if ((URL_TABS as readonly string[]).includes(requested)) tab.value = requested as CommunityTab
  else if (requested === 'marketplace') tab.value = 'discover'
}

watch(targetTabRequest, (request) => {
  if (!request) return
  if ((URL_TABS as readonly string[]).includes(request.tab)) tab.value = request.tab as CommunityTab
})

watch(
  () => [communityOpen.value, tab.value, route.path] as const,
  ([open, current, path]) => {
    if (!import.meta.client) return
    if (path !== '/') {
      if (open) closeCommunity()
      return
    }
    const query = { ...route.query }
    if (open) {
      if (query.panel === 'community' && query.tab === current) return
      query.panel = 'community'
      query.tab = current
    } else if (query.panel === 'community') {
      delete query.panel
      delete query.tab
    } else {
      return
    }
    void router.replace({ query })
  },
  { immediate: true }
)

watch(composeRequested, () => {
  tab.value = 'discover'
})

// Hashtag intent (a #tag clicked in any post/comment): route the feed to the
// tag. If the current tab isn't a feed tab, setting the ref silently and
// switching tabs lets the main feed watcher do the (single) reload.
const { activeTag, clearTag } = useCommunityHashtag()
watch(activeTag, (next) => {
  const target = next ?? null
  if (feed.tag.value === target) return
  const feedTab = tab.value === 'discover' || tab.value === 'following'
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
  ...(auth.isAuthenticated.value
    ? [{ value: 'following' as const, label: t('community.tabs.following'), icon: 'i-lucide-orbit' }]
    : []),
  { value: 'people' as const, label: t('community.tabs.people'), icon: 'i-lucide-user-search' }
])

const isFeedTab = computed(() => tab.value === 'discover' || tab.value === 'following')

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

// Explore is a client-side view (mosaic over the unfiltered feed), not a
// server filter — selecting it resets the RPC filter to 'all'.
const view = ref<FeedView>('explore')
// Post the Explore sub-feed is anchored on (null = mosaic).
const exploreFocus = ref<string | null>(null)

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

// Load / refresh the shared feed as the panel opens, the tab changes, or auth
// flips (so signing in on Following pulls the timeline in). Client-only so SSR
// never fires the RPC or opens a Realtime channel.
watch(
  () => [communityOpen.value, tab.value, auth.isAuthenticated.value] as const,
  ([open, current]) => {
    if (!import.meta.client) return
    const feedTab = current === 'discover' || current === 'following'
    if (!open || !feedTab) {
      feed.stopRealtime()
      return
    }
    void feed.loadInitial(current as FeedMode)
    feed.startRealtime()
  },
  { immediate: true }
)

// Badge-backing singletons (notifications inbox + DM unread) follow auth, not
// panel-open: the header toggle shows an unread count while the panel is closed,
// so their realtime feeds must outlive it. The panel is always mounted in
// PanelStack, making this the app-wide wiring point.
watch(
  () => auth.isAuthenticated.value,
  (authed) => {
    if (!import.meta.client) return
    if (authed) {
      void notifications.load()
      notifications.startRealtime()
      void contacts.loadUnread()
      contacts.startRealtime()
      void dmGroups.load()
      dmGroups.startRealtime()
    } else {
      notifications.stopRealtime()
      contacts.stopRealtime()
      dmGroups.stopRealtime()
    }
  },
  { immediate: true }
)

// Desktop notifications (opt-in, hidden-tab only): a genuinely new inbox item
// or a rise in DM unread fires an OS toast. Bulk (re)loads are skipped so a
// boot with existing unread doesn't replay stale items.
const osNotify = useOsNotifications()

watch(notifications.items, (list, prev) => {
  const head = list[0]
  if (!head || head.read) return
  if (!prev || (prev.length === 0 && list.length > 1)) return
  if (prev.some((n) => n.id === head.id)) return
  const actor = head.actor?.display_name || head.actor?.username || t('community.post.unnamed')
  osNotify.notifyOs(t('community.title'), `${actor} ${t(`community.notifications.actions.${head.type}`)}`)
})

watch(
  () => contacts.totalUnread.value + dmGroups.unreadGroupCount.value,
  (next, prev) => {
    if (typeof prev !== 'number' || next <= prev) return
    osNotify.notifyOs(t('community.title'), t('community.messages.osNew'))
  }
)

// Heavier DM state (full relation lists, conversation inbox, presence) loads
// when the panel opens signed-in; presence in particular means "reads as online
// to contacts", so it stays scoped to the panel being open.
watch(
  () => [communityOpen.value, auth.isAuthenticated.value] as const,
  ([open, authed]) => {
    if (!import.meta.client) return
    if (open && authed) {
      void contacts.loadAll()
      void conversations.load()
      conversations.startRealtime()
      presence.start()
    } else {
      conversations.stopRealtime()
      presence.stop()
    }
  },
  { immediate: true }
)
</script>

<template>
  <aside
    class="shrink-0 overflow-hidden"
    :class="[
      expanded ? 'fixed bottom-0 left-0 right-0 top-7 z-50 bg-default' : 'relative h-full',
      !expanded && floating ? 'bg-default/80 backdrop-blur shadow-2xl' : '',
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
          <div v-if="auth.isAuthenticated.value" class="relative">
            <UButton
              icon="i-lucide-bell"
              :color="tab === 'inbox' ? 'primary' : 'neutral'"
              :variant="tab === 'inbox' ? 'soft' : 'ghost'"
              size="xs"
              square
              :aria-label="$t('community.notifications.title')"
              @click="tab = 'inbox'"
            />
            <span
              v-if="notifications.unreadCount.value > 0"
              class="pointer-events-none absolute right-0.5 top-0.5 size-1.5 rounded-full bg-primary"
            />
          </div>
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

      <div class="min-h-0 flex-1 overflow-hidden">
        <div
          v-if="tab === 'discover' || tab === 'following'"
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
            v-if="auth.isAuthenticated.value && tab === 'discover' && !searchActive"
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
          <CommunityFeedFilters
            v-if="!searchActive"
            :model-value="view"
            @update:model-value="onFilterChange"
          />
          <div class="min-h-0 flex-1">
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
          </div>
        </div>

        <CommunityPeople v-else-if="tab === 'people'" />

        <AccountMessagesTab v-else-if="tab === 'messages'" />

        <CommunityNotifications v-else-if="tab === 'inbox'" />
      </div>
      </div>
    </div>
    <Transition
      enter-active-class="transition duration-150 ease-out"
      enter-from-class="opacity-0"
      enter-to-class="opacity-100"
      leave-active-class="transition duration-200 ease-in"
      leave-from-class="opacity-100"
      leave-to-class="opacity-0"
    >
      <div
        v-if="openingVisible && communityOpen"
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

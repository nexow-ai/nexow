<script setup lang="ts">
// Public Community feed: the same Discover feed as the in-app panel, browsable
// signed-out at /community. Reads are public (community_feed is security
// invoker over public SELECT policies); every interaction — like, reaction,
// comment, follow, report — stays auth-gated and opens the signup modal.
import { notify } from '~/utils/notify'
import { friendTagLabel } from '~/utils/community/friendTags'
import { publicPostPath } from '~/utils/community/postUrl'
import { PROFILE_POST_INTERACTIONS_KEY, useProfilePostInteractions } from '~/composables/account/useProfilePostInteractions'
import type { FeedScope, FeedView } from '~/composables/community/useCommunityFeed'
import type { CommunityPerson } from '~/composables/community/useCommunityPeople'
import type { CommunityFeedItem } from '~/types/profileFeed'
import { filterByContentKinds, type ContentKindFilter } from '~/utils/community/contentKindFilter'
import { useCommunityTrending } from '~/composables/community/useCommunityTrending'

const { t } = useI18n({ useScope: 'global' })
const auth = useAuth()
const { openAuth } = useAuthModal()

const feed = useCommunityFeed()
const trending = useCommunityTrending()
const { activeTag, openTag, clearTag } = useCommunityHashtag()
const search = useCommunitySearch()

// Shared likes/reactions store for every card on the page (feed + search).
const pagePostIds = computed(() => {
  const ids = feed.items.value.map((item) => item.id)
  const seen = new Set(ids)
  for (const item of search.results.value) {
    if (!seen.has(item.id)) ids.push(item.id)
  }
  return ids
})
provide(PROFILE_POST_INTERACTIONS_KEY, useProfilePostInteractions(pagePostIds))

const searchActive = computed(() => search.active.value)

// Everyone / friends / following for signed-in visitors (the same pill as the
// panel); anonymous browsing is Discover-only.
const scope = ref<FeedScope>('discover')

// Explore / Reels are client-side views over the unfiltered feed. Content-kind
// chips filter whichever view is active. Reels deep-links via ?view=reels.
const route = useRoute()
const view = ref<FeedView>(route.query.view === 'reels' ? 'reels' : route.query.view === 'feed' ? 'feed' : 'explore')
const contentKinds = ref<ContentKindFilter[]>([])
const filteredItems = computed(() => filterByContentKinds(feed.items.value, contentKinds.value))
// Post open in the Explore big modal (null = closed).
const exploreFocus = ref<string | null>(null)

const emptyText = computed(() => {
  if (view.value === 'reels') return t('community.explore.reelsEmpty')
  if (searchActive.value) return t('community.search.empty')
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

// Friends / Following run dry for one reason only: you don't follow anyone (back)
// yet. The scope pill explains the mutual-follow rule but leaves no way to act on
// it, so the empty state points at the page's own search field. Withheld when the
// feed only *looks* empty — a friend-tag filter narrowing it, or content kinds
// hiding posts that did load.
const emptyActionLabel = computed(() => {
  if (!auth.isAuthenticated.value || searchActive.value) return undefined
  if (feed.friendTag.value) return undefined
  if (feed.items.value.length) return undefined
  if (feed.mode.value !== 'friends' && feed.mode.value !== 'following') return undefined
  return t('community.feed.findPeople')
})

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

const exploreActive = computed(() => view.value === 'explore' && !searchActive.value)
const reelsActive = computed(() => view.value === 'reels' && !searchActive.value)

// The search field has a responsive twin (page header on >=md, sticky bar under
// it on phones) and only one is displayed at a time; focus() on the hidden one
// is a no-op, so asking both lands the caret in whichever is on screen. Plain
// refs rather than useTemplateRef — the latter breaks under mountSuspended.
const headerSearch = ref<{ focus: () => void } | null>(null)
const stickySearch = ref<{ focus: () => void } | null>(null)

async function onEmptyAction() {
  // Reels is a full-screen takeover: neither field is mounted behind it, so step
  // back to the list view first and let it render before reaching for the caret.
  if (reelsActive.value) {
    onFilterChange('explore')
    await nextTick()
  }
  headerSearch.value?.focus()
  stickySearch.value?.focus()
}

/** Reels holds no modal/permalink opinion of its own — comment taps always
 *  land on the full post permalink. */
function onReelsOpenPost(post: CommunityFeedItem) {
  void navigateTo({ path: publicPostPath(post.id), query: { from: 'discover' } })
}

async function onFollow(post: CommunityFeedItem) {
  const uid = auth.userId.value
  if (!uid) {
    // Claims can lag the live session by a beat — only prompt when truly signed out.
    if (!auth.isAuthenticated.value) openAuth('email')
    return
  }
  const next = !post.following_author
  const { error } = await feed.toggleFollow(post.profile_id, uid, post.following_author)
  if (error) {
    notify({ level: 'error', title: t('community.actions.followFailed') })
    return
  }
  // Mirror onto search results — the feed's toggle only flips its own window.
  for (const item of search.results.value) {
    if (item.profile_id === post.profile_id) item.following_author = next
  }
}

async function onFollowPerson(person: CommunityPerson) {
  if (!auth.userId.value) {
    if (!auth.isAuthenticated.value) openAuth('email')
    return
  }
  const { error } = await search.togglePersonFollow(person)
  if (error && error !== 'notSignedIn') notify({ level: 'error', title: t('community.people.followFailed') })
}

// Discovery: trending tags/posts, people to follow, and the new-posts pill.
const showDiscovery = computed(() =>
  scope.value === 'discover' && !feed.tag.value && !contentKinds.value.length
)

watch(activeTag, (next) => {
  exploreFocus.value = null
  void feed.setTag(next ?? null)
})

function onTagSelect(next: string | null) {
  if (next) openTag(next)
  else clearTag()
}

function openTrendingPost(post: CommunityFeedItem) {
  void navigateTo({ path: publicPostPath(post.id), query: { from: 'discover' } })
}

function openPeopleProfile(username: string) {
  void navigateTo(`/${encodeURIComponent(username)}`)
}

const pageScroller = ref<HTMLElement | null>(null)
async function revealPending() {
  await feed.flushPending()
  pageScroller.value?.scrollTo({ top: 0, behavior: 'smooth' })
}

onMounted(() => {
  void feed.loadInitial(scope.value)
  feed.startRealtime()
  void trending.load()
  // Arriving from Feed Discover's empty state (?focus=search) — put the caret in
  // the search field so the next keystroke is already a query.
  if (route.query.focus === 'search') void onEmptyAction()
})

// Scope switches reload the feed; signing in (or out) changes the per-viewer
// flags baked into the rows — and signing out drops the scope back to everyone
// (the pill is auth-only).
watch(() => [auth.userId.value, scope.value] as const, ([uid, currentScope]) => {
  if (!import.meta.client) return
  if (!uid && currentScope !== 'discover') {
    scope.value = 'discover'
    return
  }
  void feed.loadInitial(currentScope, 'all')
})

// Switching scope reloads the feed — close an open Explore post modal so it
// can't anchor on a post outside the new window.
watch(scope, () => {
  exploreFocus.value = null
})

useHead(() => ({
  title: t('community.publicPage.title'),
  meta: [
    { name: 'description', content: t('community.publicPage.description') },
    { property: 'og:title', content: t('community.publicPage.title') },
    { property: 'og:description', content: t('community.publicPage.description') }
  ]
}))
</script>

<template>
  <main class="flex h-dvh flex-col bg-default text-default">
    <!-- Reels is a full-screen takeover, same as the platforms it echoes — no
         header/column chrome while it's up. Its own back button (top-left)
         is the way out. -->
    <CommunityExploreReelsView
      v-if="reelsActive"
      class="min-h-0 flex-1"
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
    <template v-else>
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
          <h1 class="truncate text-sm font-semibold text-highlighted">{{ t('community.publicPage.title') }}</h1>
        </div>
      </div>

      <div class="hidden min-w-0 justify-center md:flex">
        <CommunityPublicSearchInput
          ref="headerSearch"
          v-model="search.query.value"
          :placeholder="t('community.search.placeholder')"
          :clear-label="t('community.search.clear')"
          @clear="search.clear()"
        />
      </div>

      <div class="ml-auto flex shrink-0 items-center gap-2">
        <UButton
          to="/community/feed"
          icon="i-lucide-layout-list"
          color="neutral"
          variant="soft"
          size="xs"
          class="hidden sm:inline-flex"
        >
          {{ t('community.navigation.openFeedDiscover') }}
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

    <!-- One full-width scroller (like the profile page) so the wheel works
         from the side margins too, with the column centered inside it. -->
    <div ref="pageScroller" class="min-h-0 flex-1 overflow-y-auto">
      <div class="mx-auto w-full max-w-2xl pb-16">
        <div class="sticky top-0 z-10 border-b border-default bg-default/90 backdrop-blur">
          <div class="flex items-center gap-1.5 px-3 py-2 md:hidden">
            <CommunityPublicSearchInput
              ref="stickySearch"
              v-model="search.query.value"
              input-class="flex-1"
              :placeholder="t('community.search.placeholder')"
              :clear-label="t('community.search.clear')"
              @clear="search.clear()"
            />
          </div>
          <template v-if="!searchActive">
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
            <CommunityLiveStrip :posts="feed.items.value" @open="(id: string) => { exploreFocus = id }" />
          </template>
          <div class="relative h-0">
            <CommunityNewPostsPill v-if="!searchActive" :pending="feed.pending.value" @reveal="revealPending" />
          </div>
        </div>
        <CommunityExploreGrid
          v-if="exploreActive"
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
            <div class="pb-1 pt-2">
              <CommunityTrendingRail size="md" @open="openTrendingPost" />
            </div>
          </template>
          <template v-if="showDiscovery && auth.isAuthenticated.value" #band>
            <CommunityPeopleRail @open-profile="openPeopleProfile" />
          </template>
        </CommunityExploreGrid>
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
        >
          <template #top>
            <div v-if="showDiscovery" class="pb-2 pt-3">
              <CommunityTrendingRail size="md" @open="openTrendingPost" />
            </div>
          </template>
          <template #interstitial>
            <div v-if="showDiscovery" class="-mx-3">
              <CommunityPeopleRail @open-profile="openPeopleProfile" />
            </div>
          </template>
        </CommunityFeed>
      </div>
    </div>
    </template>

    <!-- "Save to board" flow for the post cards' overflow menus. -->
    <CommunityBoardPickerModal />
    <AccountAuthModal />
  </main>
</template>

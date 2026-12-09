<script setup lang="ts">
// The public Community timeline (/community/feed): the feed as a list, browsable
// signed-out. A post opens in a right-hand column so the timeline stays visible; on
// phone-class viewports it opens on its permalink instead.
//
// A way IN, like /community: one bar (ShellPublicBar), the feed, and what is
// happening around it. Someone signed in is taken to the Community panel on their
// canvas, maximized on Home (usePublicCommunityPage).
import { notify } from '~/utils/notify'
import { publicPostPath } from '~/utils/community/postUrl'
import { friendTagLabel } from '~/utils/community/friendTags'
import {
  PROFILE_POST_INTERACTIONS_KEY,
  useProfilePostInteractions
} from '~/composables/account/useProfilePostInteractions'
import type { FeedScope } from '~/composables/community/useCommunityFeed'
import type { CommunityFeedItem } from '~/types/profileFeed'
import { NO_FEED_FILTER, feedFilterFromQuery, isFeedFilterActive, type FeedFilter } from '~/utils/community/feedFilter'
import { categoryLabelKey } from '~/widgets/categoryStyle'
import { useCommunityTrending } from '~/composables/community/useCommunityTrending'

const { t } = useI18n({ useScope: 'global' })
const auth = useAuth()
const { openAuth } = useAuthModal()
const { isPhone } = usePhoneLayout()
const route = useRoute()
const router = useRouter()

const feed = useCommunityFeed()
const { sections, label: sectionsLabel } = usePublicCommunitySections()
useSignedInGoesToPanel(() => communityPanelTarget('home', route.query))
const trending = useCommunityTrending()
const { activeTag, openTag, clearTag } = useCommunityHashtag()
const scope = ref<FeedScope>('discover')
/** Only widgets / one widget category — applied by the server (useCommunityFeed). */
const feedFilter = ref<FeedFilter>(
  route.query.view || route.query.category
    ? feedFilterFromQuery(route.query.view, route.query.category)
    : { ...NO_FEED_FILTER }
)
const focusedPost = ref<string | null>(null)

const pagePostIds = computed(() => feed.items.value.map((item) => item.id))
provide(PROFILE_POST_INTERACTIONS_KEY, useProfilePostInteractions(pagePostIds))

const emptyText = computed(() => {
  const category = feedFilter.value.category
  if (category) return t('community.filters.emptyCategory', { category: t(categoryLabelKey(category), category) })
  if (feedFilter.value.widgetsOnly) return t('community.filters.emptyWidgets')
  if (feed.friendTag.value) {
    return t('community.friendTags.emptyFeed', {
      tag: friendTagLabel(feed.friendTag.value, t)
    })
  }
  if (feed.mode.value === 'friends') return t('community.feed.emptyFriends')
  if (feed.mode.value === 'following') return t('community.feed.emptyFollowing')
  return t('community.feed.emptyDiscover')
})

// Every empty state offers the one action that fills it:
//  - a filter (widget category, hashtag, friend tag) narrowed it: clear the filters;
//  - Friends / Following run dry because you don't follow anyone (back) yet: the
//    public Community page's search, with the caret already in it;
//  - Discover is empty: write the first post (or sign up to).
type EmptyAction = 'clear' | 'people' | 'compose' | 'signup'
const emptyAction = computed<EmptyAction | null>(() => {
  if (feed.items.value.length) return null
  if (feed.friendTag.value || feed.tag.value || isFeedFilterActive(feedFilter.value)) return 'clear'
  if (!auth.isAuthenticated.value) return 'signup'
  if (feed.mode.value === 'friends' || feed.mode.value === 'following') return 'people'
  return 'compose'
})
const emptyActionLabel = computed(() => {
  switch (emptyAction.value) {
    case 'clear': return t('community.filters.clearAll')
    case 'people': return t('community.feed.findPeople')
    case 'compose': return t('community.toolbar.newPost')
    case 'signup': return t('account.profile.signUp')
    default: return undefined
  }
})
const emptyActionIcon = computed(() => {
  switch (emptyAction.value) {
    case 'clear': return 'i-lucide-filter-x'
    case 'compose': return 'i-lucide-square-pen'
    case 'signup': return 'i-lucide-user-plus'
    default: return 'i-lucide-user-search'
  }
})

function onEmptyAction() {
  switch (emptyAction.value) {
    case 'clear':
      if (feed.tag.value) clearTag()
      if (feed.friendTag.value) onFriendTagChange(null)
      if (isFeedFilterActive(feedFilter.value)) onFeedFilterChange({ ...NO_FEED_FILTER })
      return
    case 'signup':
      openAuth('email')
      return
    case 'compose':
      // The composer lives on the Community page; ?compose opens it on arrival.
      void navigateTo({ path: '/community', query: { compose: '1' } })
      return
    default:
      void navigateTo({ path: '/community', query: { focus: 'search' } })
  }
}

const focusedItem = computed(() =>
  focusedPost.value ? feed.items.value.find((item) => item.id === focusedPost.value) ?? null : null
)

const sidebarOpen = computed(() => !!focusedPost.value && !isPhone.value)

if (import.meta.client) {
  const requestedPost = String(route.query.post ?? '')
  if (requestedPost) {
    if (isPhoneViewport()) {
      void navigateTo({ path: publicPostPath(requestedPost), query: { from: 'feed' } })
    } else {
      focusedPost.value = requestedPost
    }
  }
}

watch(focusedPost, (id) => {
  if (!import.meta.client) return
  if (isPhone.value && id) {
    focusedPost.value = null
    void navigateTo({ path: publicPostPath(id), query: { from: 'feed' } })
    return
  }
  const nextPost = id ?? undefined
  const current = route.query.post ? String(route.query.post) : undefined
  if (current === nextPost) return
  const query = { ...route.query }
  if (nextPost) query.post = nextPost
  else delete query.post
  router.replace({ query }).catch(() => {})
})

watch(isPhone, (phone) => {
  if (phone && focusedPost.value) {
    const id = focusedPost.value
    focusedPost.value = null
    void navigateTo({ path: publicPostPath(id), query: { from: 'feed' } })
  }
})

function onFeedFilterChange(next: FeedFilter) {
  feedFilter.value = next
  focusedPost.value = null
  void feed.setFilter(next)
}

function onFriendTagChange(next: string | null) {
  focusedPost.value = null
  void feed.setFriendTag(next)
}

function onOpenPost(post: CommunityFeedItem) {
  if (isPhone.value) {
    void navigateTo({ path: publicPostPath(post.id), query: { from: 'feed' } })
    return
  }
  focusedPost.value = post.id
}

async function onFollow(post: CommunityFeedItem) {
  const uid = auth.userId.value
  if (!uid) {
    if (!auth.isAuthenticated.value) openAuth('email')
    return
  }
  const { error } = await feed.toggleFollow(post.profile_id, uid, post.following_author)
  if (error) notify({ level: 'error', title: t('community.actions.followFailed') })
}

onMounted(() => {
  void feed.loadInitial(scope.value, feedFilter.value)
  feed.startRealtime()
  void trending.load()
})

// Hashtags: a #tag tapped in a post (or a trending chip) narrows the timeline.
watch(activeTag, (next) => {
  focusedPost.value = null
  void feed.setTag(next ?? null)
})

function onTagSelect(next: string | null) {
  if (next) openTag(next)
  else clearTag()
}

const showDiscovery = computed(() =>
  scope.value === 'discover' && !feed.tag.value && !isFeedFilterActive(feedFilter.value)
)

const feedList = ref<{ scrollToTop: () => void } | null>(null)
async function revealPending() {
  await feed.flushPending()
  feedList.value?.scrollToTop()
}

function openTrendingPost(post: CommunityFeedItem) {
  onOpenPost(post)
}

function openPeopleProfile(username: string) {
  void navigateTo(`/${encodeURIComponent(username)}`)
}

watch(() => [auth.userId.value, scope.value] as const, ([uid, currentScope]) => {
  if (!import.meta.client) return
  if (!uid && currentScope !== 'discover') {
    scope.value = 'discover'
    return
  }
  focusedPost.value = null
  void feed.loadInitial(currentScope, feedFilter.value)
})

watch(scope, () => {
  focusedPost.value = null
})

useHead(() => ({
  title: t('community.feedDiscover.title'),
  meta: [
    { name: 'description', content: t('community.feedDiscover.description') },
    { property: 'og:title', content: t('community.feedDiscover.title') },
    { property: 'og:description', content: t('community.feedDiscover.description') }
  ]
}))
</script>

<template>
  <div class="flex h-dvh flex-col bg-default text-default">
    <ShellPublicBar :title="t('community.publicPage.title')" :sections="sections" :sections-label="sectionsLabel" />
    <div class="flex min-h-0 flex-1">
    <div class="flex min-h-0 min-w-0 flex-1 flex-col">
      <div class="sticky top-0 z-10 shrink-0 border-b border-default bg-default/90 backdrop-blur">
        <div class="mx-auto w-full max-w-2xl">
          <!-- A timeline only: the mosaic and reels live on /community. -->
          <CommunityDiscoverToolbar
            view="explore"
            hide-views
            :scope="scope"
            :authed="auth.isAuthenticated.value"
            @update:scope="(next: FeedScope) => { scope = next }"
          />
          <CommunityFriendTagFilter
            v-if="auth.isAuthenticated.value && scope === 'friends'"
            class="!pt-0 pb-2"
            :model-value="feed.friendTag.value"
            @update:model-value="onFriendTagChange"
          />
          <CommunityFeedFilterRail
            :model-value="feedFilter"
            :tag="feed.tag.value"
            @update:model-value="onFeedFilterChange"
            @clear-tag="clearTag"
          />
          <CommunityTrendingTags v-if="!feed.tag.value" :active-tag="feed.tag.value" @select="onTagSelect" />
        </div>
      </div>
      <div class="relative min-h-0 flex-1">
        <CommunityNewPostsPill :pending="feed.pending.value" @reveal="revealPending" />
        <CommunityFeed
          ref="feedList"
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
          @open-post="onOpenPost"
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

    <!-- The context column: what is happening around the timeline on a wide
         screen, or — at every width above the phone's — the post that was opened. -->
    <aside
      class="hidden shrink-0 flex-col border-l border-default"
      :class="sidebarOpen ? 'md:flex' : 'xl:flex'"
      data-public-aside
    >
      <div
        v-if="!sidebarOpen"
        class="flex h-full w-80 flex-col gap-4 overflow-y-auto bg-default/60 py-4"
      >
        <CommunityJoinCard />
        <CommunityLiveStrip :posts="feed.items.value" @open="(id: string) => { focusedPost = id }" />
        <div v-if="trending.tags.value.length" class="px-3">
          <p class="mb-2 flex items-center gap-1.5 text-xs font-semibold text-highlighted">
            <UIcon name="i-lucide-flame" class="size-4 text-orange-500" />
            {{ t('community.trending.tagsLabel') }}
          </p>
          <div class="flex flex-wrap gap-1.5">
            <button
              v-for="row in trending.tags.value"
              :key="row.tag"
              type="button"
              class="flex h-7 items-center gap-1 rounded-full px-2.5 text-xs font-medium ring-1 ring-inset ring-default transition-colors hover:bg-elevated"
              :class="feed.tag.value === row.tag ? 'bg-primary text-inverted ring-primary' : 'bg-elevated/50 text-muted'"
              @click="onTagSelect(feed.tag.value === row.tag ? null : row.tag)"
            >
              #{{ row.tag }}
              <span class="text-[10px] tabular-nums opacity-70">{{ row.postCount }}</span>
            </button>
          </div>
        </div>
        <CommunityPeopleRail @open-profile="openPeopleProfile" />
      </div>

      <!-- A post open: it takes the column, at every width above the phone's. -->
      <div
        v-else
        class="flex h-full w-[min(28rem,42vw)] flex-col bg-default shadow-xl"
      >
        <CommunityPostFocusPanel
          :post-id="focusedPost!"
          :feed-item="focusedItem"
          show-follow
          @close="focusedPost = null"
          @follow="onFollow"
        />
      </div>
    </aside>
    </div>

    <CommunityBoardPickerModal />
    <AccountAuthModal />
  </div>
</template>

<script setup lang="ts">
// Feed Discover: a full-page list view of the community feed. Posts open in a
// right-hand sidebar so the timeline stays visible; on phone-class viewports a
// post opens on its permalink instead.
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

// Friends / Following run dry for one reason only: you don't follow anyone (back)
// yet. Withheld when the feed merely *looks* empty — a friend-tag or widget filter
// narrowing it.
const emptyActionLabel = computed(() => {
  if (!auth.isAuthenticated.value || feed.friendTag.value || isFeedFilterActive(feedFilter.value)) return undefined
  if (feed.items.value.length) return undefined
  if (feed.mode.value !== 'friends' && feed.mode.value !== 'following') return undefined
  return t('community.feed.findPeople')
})

// This page carries no search field of its own; the public Community page does,
// and ?focus=search lands there with the caret already in it.
function onEmptyAction() {
  void navigateTo({ path: '/community', query: { focus: 'search' } })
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
  <main class="flex h-dvh flex-col bg-default text-default">
    <header class="grid h-14 shrink-0 grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-3 border-b border-default bg-default/95 px-3 sm:px-6">
      <div class="flex min-w-0 items-center gap-3">
        <UButton
          to="/community"
          icon="i-lucide-arrow-left"
          color="neutral"
          variant="soft"
          size="xs"
          class="shrink-0 font-medium"
          :aria-label="t('community.feedDiscover.back')"
        >
          <span class="hidden sm:inline">{{ t('community.feedDiscover.back') }}</span>
        </UButton>
        <div class="hidden h-5 w-px shrink-0 bg-border sm:block" />
        <div class="flex min-w-0 items-center gap-2">
          <UIcon name="i-lucide-layout-list" class="size-4 shrink-0 text-primary" />
          <h1 class="truncate text-sm font-semibold text-highlighted">{{ t('community.feedDiscover.title') }}</h1>
        </div>
      </div>
      <div class="ml-auto flex shrink-0 items-center gap-2">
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

    <div class="flex min-h-0 flex-1">
      <div class="flex min-w-0 flex-1 flex-col">
        <div class="sticky top-0 z-10 shrink-0 border-b border-default bg-default/90 backdrop-blur">
          <div class="mx-auto w-full max-w-2xl">
            <!-- A timeline only: the mosaic and reels live on /community. -->
            <CommunityDiscoverToolbar
              view="explore"
              hide-views
              hide-compose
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

      <!-- No post open: the discovery column (wide screens). -->
      <aside
        v-if="!sidebarOpen"
        class="hidden w-80 shrink-0 flex-col gap-4 overflow-y-auto border-l border-default bg-default/60 py-4 xl:flex"
      >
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
      </aside>

      <aside
        v-if="sidebarOpen"
        class="flex w-[min(28rem,42vw)] shrink-0 flex-col border-l border-default bg-default shadow-xl"
      >
        <CommunityPostFocusPanel
          :post-id="focusedPost!"
          :feed-item="focusedItem"
          show-follow
          @close="focusedPost = null"
          @follow="onFollow"
        />
      </aside>
    </div>

    <CommunityBoardPickerModal />
    <AccountAuthModal />
  </main>
</template>

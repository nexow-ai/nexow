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
import type { FeedScope, FeedView } from '~/composables/community/useCommunityFeed'
import type { CommunityFeedItem } from '~/types/profileFeed'
import { filterByContentKinds, type ContentKindFilter } from '~/utils/community/contentKindFilter'

const { t } = useI18n({ useScope: 'global' })
const auth = useAuth()
const { openAuth } = useAuthModal()
const { isPhone } = usePhoneLayout()
const route = useRoute()
const router = useRouter()

const feed = useCommunityFeed()
const scope = ref<FeedScope>('discover')
/** List page: neither mosaic nor Reels is active until the user navigates. */
const view = ref<FeedView | null>(null)
const contentKinds = ref<ContentKindFilter[]>([])
const filteredItems = computed(() => filterByContentKinds(feed.items.value, contentKinds.value))
const focusedPost = ref<string | null>(null)

const pagePostIds = computed(() => feed.items.value.map((item) => item.id))
provide(PROFILE_POST_INTERACTIONS_KEY, useProfilePostInteractions(pagePostIds))

const emptyText = computed(() => {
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
// yet. Withheld when the feed merely *looks* empty — a friend-tag filter narrowing
// it, or content kinds hiding posts that did load.
const emptyActionLabel = computed(() => {
  if (!auth.isAuthenticated.value || feed.friendTag.value) return undefined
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

function onFilterChange(next: FeedView) {
  focusedPost.value = null
  if (next === 'explore') {
    void navigateTo('/community')
    return
  }
  void navigateTo({ path: '/community', query: { view: 'reels' } })
}

function onContentKindsChange(next: ContentKindFilter[]) {
  contentKinds.value = next
  focusedPost.value = null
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
  void feed.loadInitial(scope.value, 'all')
  feed.startRealtime()
})

watch(() => [auth.userId.value, scope.value] as const, ([uid, currentScope]) => {
  if (!import.meta.client) return
  if (!uid && currentScope !== 'discover') {
    scope.value = 'discover'
    return
  }
  focusedPost.value = null
  void feed.loadInitial(currentScope, 'all')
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
          <CommunityFeedScope
            v-if="auth.isAuthenticated.value"
            v-model="scope"
            class="pb-1"
          />
          <CommunityFriendTagFilter
            v-if="auth.isAuthenticated.value && scope === 'friends'"
            :model-value="feed.friendTag.value"
            @update:model-value="onFriendTagChange"
          />
          <CommunityFeedFilters
            :model-value="view"
            :kinds="contentKinds"
            @update:model-value="onFilterChange"
            @update:kinds="onContentKindsChange"
          />
        </div>
        <CommunityFeed
          :items="filteredItems"
          :loading="feed.loading.value"
          :loading-more="feed.loadingMore.value"
          :done="feed.done.value"
          :error="feed.error.value"
          :empty-text="emptyText"
          :empty-action-label="emptyActionLabel"
          :focused-id="focusedPost"
          selectable
          @load-more="feed.loadMore()"
          @follow="onFollow"
          @open-post="onOpenPost"
          @empty-action="onEmptyAction"
        />
      </div>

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

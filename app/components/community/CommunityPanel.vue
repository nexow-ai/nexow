<script setup lang="ts">
// The Community side panel: a tabbed social surface.
//  - Discover:  global latest feed (public, browsable signed-out)
//  - Following: posts from people you follow (auth-gated)
//  - People:    user discovery (Phase 4 — placeholder for now)
//  - You:       your own profile + composer (reuses AccountPublicProfile)
// Discover/Following share one useCommunityFeed instance; switching between them
// reloads with the matching mode. Per-action auth: Discover reads for everyone,
// gated tabs show the sign-in pitch until you sign in.
import { notify } from '~/utils/notify'
import type { FeedMode } from '~/composables/community/useCommunityFeed'
import type { CommunityFeedItem } from '~/types/profileFeed'

type CommunityTab = 'discover' | 'following' | 'people' | 'you'

const { communityOpen } = useCommunity()
const { widthFor, panelOverlay, panelResizable, isResizing } = usePanelBehavior()
const panelInfo = usePanelInfoMenu('community')
const auth = useAuth()
const { openAuth } = useAuthModal()
const feed = useCommunityFeed()
const { t } = useI18n()

// Like / follow are gated per-action: signed-out taps open the auth modal instead
// of erroring. Feed reads stay public.
async function onLike(post: CommunityFeedItem) {
  const uid = auth.userId.value
  if (!uid) return openAuth('email')
  const { error } = await feed.toggleLike(post, uid)
  if (error) notify({ level: 'error', title: t('community.actions.likeFailed') })
}

async function onFollow(post: CommunityFeedItem) {
  const uid = auth.userId.value
  if (!uid) return openAuth('email')
  const { error } = await feed.toggleFollow(post.profile_id, uid)
  if (error) notify({ level: 'error', title: t('community.actions.followFailed') })
}

const tab = ref<CommunityTab>('discover')

const tabItems = computed(() => [
  { value: 'discover' as const, label: t('community.tabs.discover'), icon: 'i-lucide-compass' },
  { value: 'following' as const, label: t('community.tabs.following'), icon: 'i-lucide-users' },
  { value: 'people' as const, label: t('community.tabs.people'), icon: 'i-lucide-user-search' },
  { value: 'you' as const, label: t('community.tabs.you'), icon: 'i-lucide-circle-user' }
])

const followingReady = computed(() => tab.value !== 'following' || auth.isAuthenticated.value)

const emptyText = computed(() =>
  feed.mode.value === 'following'
    ? t('community.feed.emptyFollowing')
    : t('community.feed.emptyDiscover')
)

// Load / refresh the shared feed as the panel opens, the tab changes, or auth
// flips (so signing in on Following pulls the timeline in). Client-only so SSR
// never fires the RPC or opens a Realtime channel.
watch(
  () => [communityOpen.value, tab.value, auth.isAuthenticated.value] as const,
  ([open, current]) => {
    if (!import.meta.client) return
    const feedTab = current === 'discover' || current === 'following'
    if (!open || !feedTab || (current === 'following' && !auth.isAuthenticated.value)) {
      feed.stopRealtime()
      return
    }
    void feed.loadInitial(current as FeedMode)
    feed.startRealtime()
  },
  { immediate: true }
)
</script>

<template>
  <aside
    class="relative h-full shrink-0 overflow-hidden"
    :class="[
      panelOverlay ? 'bg-default/80 backdrop-blur' : 'bg-default',
      communityOpen ? 'border-l border-default' : '',
      isResizing ? '' : 'transition-[width] duration-200 ease-out'
    ]"
    :style="{ width: communityOpen ? widthFor('community') + 'px' : '0px' }"
    @contextmenu.prevent="panelInfo.onContextMenu"
  >
    <UiPanelResizeHandle v-if="panelResizable" :panel-id="'community'" />
    <UiPanelInfoMenu :panel-id="'community'" />
    <div class="flex h-full flex-col" :style="{ width: widthFor('community') + 'px' }">
      <header class="flex h-9 shrink-0 items-center justify-between gap-2 border-b border-default px-3">
        <div class="flex items-center gap-2">
          <UIcon name="i-lucide-users" class="size-4 text-muted" />
          <span class="text-sm font-semibold text-highlighted">{{ $t('community.title') }}</span>
          <UBadge v-if="feed.live.value" color="success" variant="subtle" size="sm">
            {{ $t('community.live') }}
          </UBadge>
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
      </header>

      <!-- Tabs (icon-only to fit the narrow panel; label via tooltip). -->
      <div class="flex shrink-0 items-center gap-1 border-b border-default px-2 py-1.5">
        <UTooltip v-for="item in tabItems" :key="item.value" :text="item.label">
          <UButton
            :icon="item.icon"
            :variant="tab === item.value ? 'soft' : 'ghost'"
            :color="tab === item.value ? 'primary' : 'neutral'"
            size="xs"
            square
            class="flex-1 justify-center"
            :aria-label="item.label"
            @click="tab = item.value"
          />
        </UTooltip>
      </div>

      <!-- Active tab body. Each tab manages its own scrolling. -->
      <div class="min-h-0 flex-1 overflow-hidden">
        <div
          v-if="(tab === 'discover' || tab === 'following') && followingReady"
          class="flex h-full flex-col"
        >
          <CommunityComposer v-if="auth.isAuthenticated.value" @posted="feed.refreshNewest()" />
          <div class="min-h-0 flex-1">
            <CommunityFeed
              :items="feed.items.value"
              :loading="feed.loading.value"
              :loading-more="feed.loadingMore.value"
              :done="feed.done.value"
              :error="feed.error.value"
              :empty-text="emptyText"
              :viewer-id="auth.userId.value"
              @load-more="feed.loadMore()"
              @like="onLike"
              @follow="onFollow"
            />
          </div>
        </div>

        <div v-else-if="tab === 'following'" class="h-full overflow-y-auto">
          <AccountSignInBenefits :compact="true" />
        </div>

        <div v-else-if="tab === 'people'" class="flex h-full flex-col items-center justify-center gap-2 p-8 text-center">
          <UIcon name="i-lucide-user-search" class="size-8 text-dimmed" />
          <p class="text-sm text-muted">{{ $t('community.people.comingSoon') }}</p>
        </div>

        <div v-else-if="tab === 'you'" class="h-full overflow-y-auto">
          <div v-if="auth.isAuthenticated.value" class="p-2">
            <AccountPublicProfile :editable="true" :panel="true" />
          </div>
          <AccountSignInBenefits v-else :compact="true" />
        </div>
      </div>
    </div>
  </aside>
</template>

<script setup lang="ts">
// The Community side panel: a tabbed social surface.
//  - Discover:    global latest feed (public, browsable signed-out)
//  - Contacts:    social relations (contacts/followers/following) + private DMs (auth-gated)
//  - People:      user discovery / search + follow
//  - Marketplace: Discover restricted to shared widget/artifact posts
// Discover/Marketplace share one useCommunityFeed instance; switching reloads
// with the matching mode. Per-action auth: reads are public, actions call
// openAuth. (Your own profile lives in Account → Profile, not here.)
//
// Note: useCommunityFeed still supports a 'following' post-feed mode; we removed
// its tab in favour of the Contacts relations surface, but left the mode intact
// to keep the blast radius small (it's simply no longer reachable from here).
import { notify } from '~/utils/notify'
import type { FeedFilter, FeedMode } from '~/composables/community/useCommunityFeed'
import type { CommunityFeedItem } from '~/types/profileFeed'

type CommunityTab = 'discover' | 'contacts' | 'people' | 'marketplace' | 'inbox'

const { communityOpen, composeRequested } = useCommunity()
const { widthFor, overlayActive, panelResizable, isResizing } = usePanelBehavior()
const panelInfo = usePanelInfoMenu('community')
const auth = useAuth()
const { openAuth } = useAuthModal()
const feed = useCommunityFeed()
const notifications = useCommunityNotifications()
const contacts = useCommunityContacts()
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

watch(composeRequested, () => {
  tab.value = 'discover'
})

const tabItems = computed(() => [
  { value: 'discover' as const, label: t('community.tabs.discover'), icon: 'i-lucide-compass' },
  { value: 'contacts' as const, label: t('community.tabs.contacts'), icon: 'i-lucide-contact' },
  { value: 'people' as const, label: t('community.tabs.people'), icon: 'i-lucide-user-search' },
  { value: 'marketplace' as const, label: t('community.tabs.marketplace'), icon: 'i-lucide-store' }
])

const emptyText = computed(() => {
  if (feed.mode.value === 'following') return t('community.feed.emptyFollowing')
  if (feed.mode.value === 'marketplace') return t('community.feed.emptyMarketplace')
  if (feed.filter.value === 'image') return t('community.feed.emptyImages')
  if (feed.filter.value === 'video') return t('community.feed.emptyVideos')
  if (feed.filter.value === 'widget') return t('community.feed.emptyWidgets')
  return t('community.feed.emptyDiscover')
})

function onFilterChange(next: FeedFilter) {
  void feed.setFilter(next)
}

// Load / refresh the shared feed as the panel opens, the tab changes, or auth
// flips (so signing in on Following pulls the timeline in). Client-only so SSR
// never fires the RPC or opens a Realtime channel.
watch(
  () => [communityOpen.value, tab.value, auth.isAuthenticated.value] as const,
  ([open, current]) => {
    if (!import.meta.client) return
    const feedTab = current === 'discover' || current === 'marketplace'
    if (!open || !feedTab) {
      feed.stopRealtime()
      return
    }
    void feed.loadInitial(current as FeedMode)
    feed.startRealtime()
  },
  { immediate: true }
)

// Notifications inbox + Contacts relations (singleton stores) follow panel-open +
// auth. Loading contacts here (not only on the Contacts tab) keeps the DM unread
// badges live across tab switches, mirroring the notifications inbox.
watch(
  () => [communityOpen.value, auth.isAuthenticated.value] as const,
  ([open, authed]) => {
    if (!import.meta.client) return
    if (open && authed) {
      void notifications.load()
      notifications.startRealtime()
      void contacts.loadAll()
      contacts.startRealtime()
    } else {
      notifications.stopRealtime()
      contacts.stopRealtime()
    }
  },
  { immediate: true }
)
</script>

<template>
  <aside
    class="relative h-full shrink-0 overflow-hidden"
    :class="[
      overlayActive ? 'bg-default/80 backdrop-blur' : 'bg-default',
      communityOpen ? 'border-l border-default' : '',
      'transition-[background-color,backdrop-filter] duration-200 ease-out',
      isResizing ? '' : 'transition-[width] duration-200 ease-out'
    ]"
    :style="{ width: communityOpen ? widthFor('community') + 'px' : '0px' }"
    @contextmenu.prevent="panelInfo.onContextMenu"
  >
    <UiPanelResizeHandle v-if="panelResizable" :panel-id="'community'" />
    <UiPanelInfoMenu :panel-id="'community'" />
    <div class="flex h-full flex-col" :style="{ width: widthFor('community') + 'px' }">
      <header class="chrome-panel-header flex h-7 shrink-0 items-center justify-between gap-2 border-b border-default px-3">
        <div class="flex items-center gap-2">
          <UIcon name="i-lucide-users" class="size-4 text-muted" />
          <span class="text-sm font-semibold text-highlighted">{{ $t('community.title') }}</span>
          <UBadge v-if="feed.live.value" color="success" variant="subtle" size="sm">
            {{ $t('community.live') }}
          </UBadge>
        </div>
        <div class="flex items-center gap-1">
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

      <!-- Tabs -->
      <div class="shrink-0 border-b border-default px-2 py-1.5">
        <UiSegmentedControl fill :model-value="tab" :items="tabItems" @update:model-value="tab = $event as typeof tab" />
      </div>

      <!-- Active tab body. Each tab manages its own scrolling. -->
      <div class="min-h-0 flex-1 overflow-hidden">
        <div
          v-if="tab === 'discover' || tab === 'marketplace'"
          class="flex h-full flex-col"
        >
          <CommunityComposer
            v-if="auth.isAuthenticated.value && tab !== 'marketplace'"
            @posted="feed.refreshNewest()"
          />
          <CommunityFeedFilters
            v-if="tab !== 'marketplace'"
            :model-value="feed.filter.value"
            @update:model-value="onFilterChange"
          />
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

        <template v-else-if="tab === 'contacts'">
          <CommunityContacts v-if="auth.isAuthenticated.value" />
          <div v-else class="h-full overflow-y-auto">
            <AccountSignInBenefits :compact="true" />
          </div>
        </template>

        <CommunityPeople v-else-if="tab === 'people'" />

        <CommunityNotifications v-else-if="tab === 'inbox'" />
      </div>
    </div>
  </aside>
</template>

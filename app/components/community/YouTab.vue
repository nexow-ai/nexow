<script setup lang="ts">
// The viewer's own corner of the Community panel: compact profile hero, then
// inner tabs — the merged activity feed (posts + comments + likes via the
// profile_activity RPC), the answer inbox (comments/replies/mentions with
// inline reply), and one tab per moodboard, with inline board creation. The
// feed tab carries the shared post composer, so publishing happens here too.
// The hero's Edit expands the owner profile editor IN PLACE at the top of the
// tab (the editable profile lives here — Account → Profile became Reputation);
// the feed/boards stay visible below, no separate view. Signed out it's a
// sign-in prompt (this tab is inherently yours).
import { notify } from '~/utils/notify'
import { ANSWERABLE_NOTIFICATION_TYPES } from '~/composables/community/useCommunityNotifications'
import {
  PROFILE_POST_INTERACTIONS_KEY,
  useProfilePostInteractions
} from '~/composables/account/useProfilePostInteractions'
import type { ActivityFilter } from '~/composables/account/useProfileActivity'
import type { Database } from '~/types/database.types'
import type { ProfileActivityItem } from '~/types/profileFeed'

const { t } = useI18n({ useScope: 'global' })
const auth = useAuth()
const { openAuth } = useAuthModal()
const supabase = useSupabaseClient<Database>()
const boardsStore = useProfileBoards()
const activity = useProfileActivity()
// Shared notifications store (the dock loads it): the inbox tab's unread chip
// counts only the answerable subset it surfaces.
const notifications = useCommunityNotifications()
const inboxUnread = computed(() =>
  notifications.items.value.filter(
    (n) => !n.read && (ANSWERABLE_NOTIFICATION_TYPES as readonly string[]).includes(n.type)
  ).length
)
// Connection requests waiting on an answer — the Requests tab's chip. Loaded
// (and kept live) with the tab ROW, not with the list it feeds: the chip has to
// be right before anyone opens the tab.
const connectionRequests = useConnectionRequests()
useConnectionRequestsLive()

const profile = computed(() => auth.profile.value)

// In-place profile editor (banner/avatar/bio/username…): expands where the
// compact hero sits, collapsing back when the form saves or cancels.
const editingProfile = ref(false)

// Scroll-linked hero collapse (0 = full profile header, 1 = single-row chrome).
// Driven by the feed/board scroller — the hero sits outside that scroller so
// shrinking it can't feedback into scrollTop.
const heroCollapse = ref(0)
const HERO_COLLAPSE_DISTANCE = 120
const feedScroller = ref<HTMLElement | null>(null)
const boardView = ref<{ $el?: HTMLElement } | null>(null)
const inboxView = ref<{ $el?: HTMLElement } | null>(null)
const requestsView = ref<{ $el?: HTMLElement } | null>(null)
const badgesView = ref<{ $el?: HTMLElement } | null>(null)

function collapseFromScrollTop(scrollTop: number) {
  heroCollapse.value = Math.min(1, Math.max(0, scrollTop / HERO_COLLAPSE_DISTANCE))
}

function onContentScroll(event: Event) {
  const el = event.target
  if (!(el instanceof HTMLElement)) return
  collapseFromScrollTop(el.scrollTop)
}

function syncHeroCollapse() {
  if (editingProfile.value) {
    heroCollapse.value = 0
    return
  }
  collapseFromScrollTop(activeScrollerEl()?.scrollTop ?? 0)
}

function activeScrollerEl(): HTMLElement | null {
  if (innerTab.value === 'feed') return feedScroller.value
  if (innerTab.value === 'inbox') {
    return inboxView.value?.$el instanceof HTMLElement ? inboxView.value.$el : null
  }
  if (innerTab.value === 'requests') {
    return requestsView.value?.$el instanceof HTMLElement ? requestsView.value.$el : null
  }
  if (innerTab.value === 'badges') {
    return badgesView.value?.$el instanceof HTMLElement ? badgesView.value.$el : null
  }
  const scroller = boardView.value?.$el?.querySelector?.('.board-scroller')
  return scroller instanceof HTMLElement ? scroller : null
}

// Wheel over the fixed chrome (hero, reputation strip, tab rows, composer)
// forwards to the active scroller, so the tab scrolls no matter where the
// cursor sits — not only over the content list itself.
function onChromeWheel(event: WheelEvent) {
  // Shift+wheel is the browser's horizontal-scroll gesture (the tab rows
  // overflow-x); only plain vertical wheel forwards.
  if (!event.deltaY || event.shiftKey) return
  const scroller = activeScrollerEl()
  if (!scroller) return
  // Let anything that scrolls on its own — the active scroller, the expanded
  // profile editor, an overflowing textarea — keep handling its wheel natively.
  const root = event.currentTarget instanceof HTMLElement ? event.currentTarget : null
  let node = event.target instanceof HTMLElement ? event.target : null
  while (node && node !== root) {
    if (node === scroller) return
    if (node.scrollHeight > node.clientHeight + 1) {
      const overflowY = getComputedStyle(node).overflowY
      if (overflowY === 'auto' || overflowY === 'scroll') return
    }
    node = node.parentElement
  }
  event.preventDefault()
  scroller.scrollTop += event.deltaY
}

// 'feed', 'inbox', 'requests', 'saved', or a board id.
const innerTab = ref<string>('feed')

// A notification row (or any other surface) can point straight at a section —
// answering a connection request from the dock shouldn't land on the feed and
// leave the user to find the tab.
const { youSectionRequest, clearYouSectionRequest } = useCommunity()
watch(youSectionRequest, (request) => {
  if (!request) return
  innerTab.value = request.section
  editingProfile.value = false
  clearYouSectionRequest()
}, { immediate: true })

// Re-read the active scroller after tab/editor swaps (scroll position may be
// preserved on the feed while the board mounts fresh at 0).
watch([innerTab, editingProfile], async () => {
  await nextTick()
  syncHeroCollapse()
})

const activeBoard = computed(() =>
  boardsStore.boards.value.find((board) => board.id === innerTab.value) ?? null
)

// Likes/reactions for the activity tiles run through their own store scoped to
// the loaded activity window (the panel's store only covers Discover's feed).
const activityPostIds = computed(() => [...new Set(activity.items.value.map((item) => item.post_id))])
provide(PROFILE_POST_INTERACTIONS_KEY, useProfilePostInteractions(activityPostIds))

watch(
  () => [auth.isAuthenticated.value, profile.value?.id ?? null] as const,
  ([authed, id]) => {
    if (!import.meta.client || !authed || !id) return
    void boardsStore.loadOwnBoards()
    void activity.loadInitial(id, null)
    // Boards are the one surface whose writes usually happen on the OTHER device
    // (the phone's share sheet → /share), so keep them live while this tab is up.
    // Filtered on the id the board QUERIES use, not the profile row's — they are the
    // same value, and a channel filtered on a different one delivers nothing.
    if (auth.userId.value) boardsStore.startBoardsFeed(auth.userId.value)
  },
  { immediate: true }
)
// Panel-scoped like every other community feed: the channel exists while the tab
// that renders boards does.
onBeforeUnmount(() => boardsStore.stopBoardsFeed())

// Opening a board tab loads its items; a deleted board falls back to the feed.
watch([innerTab, () => boardsStore.boards.value], ([current, boards]) => {
  if (current === 'feed' || current === 'inbox' || current === 'requests') return
  // 'saved' is a cross-board view and 'badges' is the trophy case — neither is a
  // board, and both load themselves.
  if (current === 'saved' || current === 'badges') return
  if (!boards.some((board) => board.id === current)) {
    innerTab.value = 'feed'
    return
  }
  void boardsStore.loadItems(current)
}, { immediate: true })

const tabItems = computed(() => [
  { value: 'feed', label: t('community.you.feedTab'), icon: 'i-lucide-activity' },
  {
    value: 'inbox',
    label: t('community.you.inboxTab'),
    icon: 'i-lucide-at-sign',
    chip: { show: inboxUnread.value > 0 }
  },
  {
    value: 'requests',
    label: t('community.connect.requests.tab'),
    icon: 'i-lucide-user-round-plus',
    chip: { show: connectionRequests.incomingCount.value > 0 }
  },
  { value: 'saved', label: t('community.saveLink.savedTab'), icon: 'i-lucide-bookmark' },
  { value: 'badges', label: t('community.you.badgesTab'), icon: 'i-lucide-award' },
  ...boardsStore.boards.value.map((board) => ({
    value: board.id,
    label: board.title,
    icon: board.visibility === 'private' ? 'i-lucide-lock' : 'i-lucide-layout-dashboard'
  }))
])

// Feed activity filter: All / Posts / Comments / Likes, applied server-side
// through the profile_activity RPC's p_type argument (null = everything).
const activityFilterItems = computed(() => [
  { value: null, label: t('community.you.activityFilter.all'), icon: 'i-lucide-layout-list' },
  { value: 'post', label: t('community.you.activityFilter.posts'), icon: 'i-lucide-square-pen' },
  { value: 'comment', label: t('community.you.activityFilter.comments'), icon: 'i-lucide-message-circle' },
  { value: 'like', label: t('community.you.activityFilter.likes'), icon: 'i-lucide-heart' }
])

function setActivityFilter(next: string | null) {
  if (next === activity.filter.value) return
  // Drop the loaded window so the spinner shows instead of the stale mix.
  activity.items.value = []
  void activity.setFilter(next as ActivityFilter)
}

// Inline board creation from the tab row.
const createOpen = ref(false)
const newTitle = ref('')
const creating = ref(false)

async function createBoard() {
  if (creating.value || !newTitle.value.trim()) return
  creating.value = true
  const { board, error } = await boardsStore.createBoard(newTitle.value)
  creating.value = false
  if (error === 'notSignedIn') return
  if (error || !board) {
    notify({ level: 'error', title: t('community.boards.createFailed') })
    return
  }
  newTitle.value = ''
  createOpen.value = false
  innerTab.value = board.id
}

// Owner post removal from the feed tab (mirrors useProfileFeed.deletePost:
// the row delete cascades likes/comments/media rows; uploaded files are
// cleaned best-effort afterwards).
const pendingDelete = ref<ProfileActivityItem | null>(null)

async function confirmDeletePost() {
  const target = pendingDelete.value
  if (!target) return
  const { error: err } = await supabase.from('profile_posts').delete().eq('id', target.post_id)
  pendingDelete.value = null
  if (err) {
    notify({ level: 'error', title: t('account.profile.feed.deleteFailed') })
    return
  }
  const paths = target.media
    .map((media) => media.storage_path)
    .filter((path): path is string => !!path)
  if (paths.length) void supabase.storage.from('profile-posts').remove(paths)
  // Drop every activity entry referencing the post — the post itself plus any
  // own comments/likes on it (their DB rows just cascaded away too).
  activity.items.value = activity.items.value.filter((item) => item.post_id !== target.post_id)
}

// Activity endless scroll.
const activitySentinel = ref<HTMLElement | null>(null)
let observer: IntersectionObserver | null = null
onMounted(() => {
  if (typeof IntersectionObserver === 'undefined') return
  observer = new IntersectionObserver((entries) => {
    if (entries.some((entry) => entry.isIntersecting)) void activity.loadMore()
  }, { rootMargin: '300px' })
  watch(activitySentinel, (el, prev) => {
    if (prev) observer?.unobserve(prev)
    if (el) observer?.observe(el)
  }, { immediate: true })
})
onBeforeUnmount(() => observer?.disconnect())
</script>

<template>
  <div
    v-if="!auth.isAuthenticated.value"
    class="flex h-full flex-col items-center justify-center gap-3 px-6 text-center"
  >
    <UIcon name="i-lucide-circle-user" class="size-8 text-dimmed" />
    <p class="text-sm font-medium text-muted">{{ t('community.you.signedOutTitle') }}</p>
    <p class="max-w-xs text-xs text-dimmed">{{ t('community.you.signedOutBody') }}</p>
    <UButton
      size="xs"
      color="primary"
      :label="t('community.you.signIn')"
      @click="openAuth('email')"
    />
  </div>

  <div v-else class="flex h-full min-h-0 flex-col" @wheel="onChromeWheel">
    <!-- Top region: compact hero, or the profile editor expanded in place.
         While editing, everything below (reputation, tabs, composer, feed) is
         hidden so the editor has the whole panel and full focus. -->
    <div
      v-if="editingProfile"
      class="min-h-0 flex-1 overflow-y-auto p-2"
    >
      <AccountPublicProfile
        editable
        panel
        hero-only
        auto-edit
        @editing-change="(editing: boolean) => { if (!editing) editingProfile = false }"
      />
    </div>
    <CommunityYouHero
      v-else
      :collapse="heroCollapse"
      @edit="editingProfile = true"
    />

    <!-- Reputation at a glance: level + points + earned badges. The chrome opens
         the Badges section right here rather than sending the user off to the
         Account panel; a single badge still opens its detail modal.
         Compresses with the hero so the collapsed chrome is a single header. -->
    <div
      v-if="!editingProfile"
      class="shrink-0 overflow-hidden"
      :style="{
        maxHeight: `${3 * (1 - heroCollapse)}rem`,
        opacity: String(1 - heroCollapse),
        pointerEvents: heroCollapse > 0.85 ? 'none' : undefined
      }"
    >
      <AccountReputationStrip inline @open-wall="innerTab = 'badges'" />
    </div>

    <!-- Feed + one tab per board + inline create -->
    <div v-if="!editingProfile" class="flex shrink-0 items-center gap-1 border-b border-default px-2 py-1.5">
      <div class="min-w-0 flex-1 overflow-x-auto">
        <UiSegmentedControl
          :model-value="innerTab"
          :items="tabItems"
          size="xs"
          @update:model-value="innerTab = $event ?? 'feed'"
        />
      </div>
      <UPopover v-model:open="createOpen" :content="{ side: 'bottom', align: 'end', sideOffset: 6 }">
        <UButton
          icon="i-lucide-plus"
          size="xs"
          color="neutral"
          variant="ghost"
          square
          :aria-label="t('community.boards.newBoard')"
        />
        <template #content>
          <div class="flex w-64 items-center gap-1.5 p-1.5">
            <UInput
              v-model="newTitle"
              size="xs"
              class="flex-1"
              :placeholder="t('community.boards.newBoardPlaceholder')"
              :maxlength="80"
              autofocus
              @keydown.enter.prevent="createBoard"
            />
            <UButton
              size="xs"
              color="primary"
              icon="i-lucide-plus"
              :loading="creating"
              :disabled="!newTitle.trim()"
              :aria-label="t('community.boards.newBoard')"
              @click="createBoard"
            />
          </div>
        </template>
      </UPopover>
    </div>

    <!-- Active board -->
    <CommunityBoardView
      v-if="!editingProfile && activeBoard"
      ref="boardView"
      :key="activeBoard.id"
      :board="activeBoard"
      :items="boardsStore.itemsFor(activeBoard.id)"
      owner
      class="min-h-0 flex-1"
      @deleted="innerTab = 'feed'"
      @scroll="onContentScroll"
    />

    <!-- Everything saved in from other platforms, across every board -->
    <CommunitySavedLinksGrid
      v-else-if="!editingProfile && innerTab === 'saved'"
      class="min-h-0 flex-1"
      @scroll="onContentScroll"
    />

    <!-- Trophy case: every badge, with what it means and since when -->
    <CommunityYouBadges
      v-else-if="!editingProfile && innerTab === 'badges'"
      ref="badgesView"
      class="min-h-0 flex-1"
      @scroll="onContentScroll"
    />

    <!-- Answer inbox: comments/replies/mentions with inline reply -->
    <CommunityYouInbox
      v-else-if="!editingProfile && innerTab === 'inbox'"
      ref="inboxView"
      class="min-h-0 flex-1"
      @scroll="onContentScroll"
    />

    <!-- Connection requests: asks to answer, and asks still waiting -->
    <CommunityConnectionRequests
      v-else-if="!editingProfile && innerTab === 'requests'"
      ref="requestsView"
      class="min-h-0 flex-1"
      @scroll="onContentScroll"
    />

    <!-- Composer + merged activity feed -->
    <template v-else-if="!editingProfile">
    <CommunityComposer @posted="activity.refreshNewest()" />
    <div class="flex shrink-0 items-center overflow-x-auto border-b border-default px-2 py-1.5">
      <UiSegmentedControl
        :model-value="activity.filter.value"
        :items="activityFilterItems"
        size="xs"
        @update:model-value="setActivityFilter"
      />
    </div>
    <div
      ref="feedScroller"
      class="min-h-0 flex-1 overflow-y-auto px-3 py-3"
      @scroll="onContentScroll"
    >
      <div
        v-if="activity.loading.value && !activity.items.value.length"
        class="flex justify-center py-8"
      >
        <UIcon name="i-lucide-loader-circle" class="size-5 animate-spin text-dimmed" />
      </div>
      <div
        v-else-if="!activity.items.value.length"
        class="flex flex-col items-center justify-center gap-2 py-10 text-center"
      >
        <UIcon name="i-lucide-activity" class="size-8 text-dimmed" />
        <p class="text-sm text-muted">
          {{ t(activity.filter.value ? 'community.you.feedEmptyFiltered' : 'community.you.feedEmpty') }}
        </p>
      </div>
      <template v-else>
        <AccountProfileActivityTile
          v-for="item in activity.items.value"
          :key="`${item.activity_type}-${item.post_id}-${item.activity_at}`"
          :item="item"
          :owner-name="profile?.display_name || profile?.username || ''"
          :owner-username="profile?.username"
          :owner-avatar="profile?.avatar_url"
          :owner-accent-color="profile?.accent_color"
          interactive
          removable
          @delete="pendingDelete = item"
        />
        <div ref="activitySentinel" class="h-px" />
        <div v-if="activity.loadingMore.value" class="flex justify-center py-4">
          <UIcon name="i-lucide-loader-circle" class="size-5 animate-spin text-dimmed" />
        </div>
      </template>
    </div>
    </template>

    <UiConfirmModal
      :open="!!pendingDelete"
      :title="t('account.profile.feed.deleteConfirmTitle')"
      :description="t('account.profile.feed.deleteConfirmDesc')"
      :confirm-label="t('account.profile.feed.delete')"
      @update:open="(value: boolean) => { if (!value) pendingDelete = null }"
      @confirm="confirmDeletePost"
    />
  </div>
</template>

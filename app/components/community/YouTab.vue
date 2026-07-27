<script setup lang="ts">
// The viewer's own corner of the Community panel: compact profile hero, then
// inner tabs — the merged activity feed (posts + comments + likes via the
// profile_activity RPC) and one tab per moodboard, with inline board creation.
// The hero's Edit switches the tab into the full owner profile editor (the
// editable profile lives here — Account → Profile became Reputation). Signed
// out it's a sign-in prompt (this tab is inherently yours).
import { notify } from '~/utils/notify'
import {
  PROFILE_POST_INTERACTIONS_KEY,
  useProfilePostInteractions
} from '~/composables/account/useProfilePostInteractions'
import type { Database } from '~/types/database.types'
import type { ProfileActivityItem } from '~/types/profileFeed'

const { t } = useI18n({ useScope: 'global' })
const auth = useAuth()
const { openAuth } = useAuthModal()
const supabase = useSupabaseClient<Database>()
const boardsStore = useProfileBoards()
const activity = useProfileActivity()

const profile = computed(() => auth.profile.value)

// In-tab profile editor (banner/avatar/bio/username…): the full editable
// profile slid over the You surface, back returns to the hero + tabs.
const editingProfile = ref(false)

// 'feed' or a board id.
const innerTab = ref<string>('feed')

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
  },
  { immediate: true }
)

// Opening a board tab loads its items; a deleted board falls back to the feed.
watch([innerTab, () => boardsStore.boards.value], ([current, boards]) => {
  if (current === 'feed') return
  if (!boards.some((board) => board.id === current)) {
    innerTab.value = 'feed'
    return
  }
  void boardsStore.loadItems(current)
}, { immediate: true })

const tabItems = computed(() => [
  { value: 'feed', label: t('community.you.feedTab'), icon: 'i-lucide-activity' },
  ...boardsStore.boards.value.map((board) => ({
    value: board.id,
    label: board.title,
    icon: board.visibility === 'private' ? 'i-lucide-lock' : 'i-lucide-layout-dashboard'
  }))
])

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

  <!-- Owner profile editor slid over the tab -->
  <div v-else-if="editingProfile" class="flex h-full min-h-0 flex-col">
    <div class="flex shrink-0 items-center gap-2 border-b border-default bg-default/90 px-2 py-1.5 backdrop-blur">
      <UButton
        icon="i-lucide-arrow-left"
        :label="t('community.you.editBack')"
        color="neutral"
        variant="ghost"
        size="xs"
        @click="editingProfile = false"
      />
      <span class="min-w-0 flex-1 truncate text-center text-xs font-medium text-muted">
        {{ t('community.you.editProfile') }}
      </span>
      <span class="w-14 shrink-0" />
    </div>
    <div class="min-h-0 flex-1 overflow-y-auto">
      <AccountPublicProfile editable panel />
    </div>
  </div>

  <div v-else class="flex h-full min-h-0 flex-col">
    <CommunityYouHero @edit="editingProfile = true" />

    <!-- Feed + one tab per board + inline create -->
    <div class="flex shrink-0 items-center gap-1 border-b border-default px-2 py-1.5">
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
      v-if="activeBoard"
      :key="activeBoard.id"
      :board="activeBoard"
      :items="boardsStore.itemsFor(activeBoard.id)"
      owner
      class="min-h-0 flex-1"
      @deleted="innerTab = 'feed'"
    />

    <!-- Merged activity feed -->
    <div v-else class="min-h-0 flex-1 overflow-y-auto px-3 py-3">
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
        <p class="text-sm text-muted">{{ t('community.you.feedEmpty') }}</p>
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

<script setup lang="ts">
// The right half of the public /<username> page: an automatic mosaic of the
// profile's community activity — the posts they shared, comments they wrote and
// posts they liked — merged newest-first and kept live. Data comes from the
// profile_activity RPC via useProfileActivity; tiles render in a masonry column
// layout. Read-only and anon-safe.
import type { ActivityFilter } from '~/composables/account/useProfileActivity'
import {
  PROFILE_POST_INTERACTIONS_KEY,
  useProfilePostInteractions
} from '~/composables/account/useProfilePostInteractions'
import type { PublicProfile } from '~/types/profileFeed'

const props = defineProps<{
  profile: PublicProfile | null
}>()

const { t } = useI18n({ useScope: 'global' })
const feed = useProfileActivity()

const postIds = computed(() =>
  feed.items.value.filter((item) => item.activity_type === 'post').map((item) => item.post_id)
)
const postInteractions = useProfilePostInteractions(postIds)
provide(PROFILE_POST_INTERACTIONS_KEY, postInteractions)

const ownerName = computed(() =>
  props.profile?.display_name || props.profile?.username || t('account.profile.unnamed')
)

const filterItems = computed(() => [
  { value: null, label: t('account.profile.community.filters.all'), icon: 'i-lucide-sparkles' },
  { value: 'post', label: t('account.profile.community.filters.posts'), icon: 'i-lucide-square-pen' },
  { value: 'comment', label: t('account.profile.community.filters.comments'), icon: 'i-lucide-message-circle' },
  { value: 'like', label: t('account.profile.community.filters.likes'), icon: 'i-lucide-heart' }
])

const sentinel = useTemplateRef<HTMLElement>('sentinel')
let observer: IntersectionObserver | null = null

watch(() => props.profile?.id, (id, prev) => {
  if (id && id !== prev && import.meta.client) void feed.loadInitial(id)
})

onMounted(() => {
  if (props.profile?.id) void feed.loadInitial(props.profile.id)
  if (sentinel.value && typeof IntersectionObserver !== 'undefined') {
    observer = new IntersectionObserver((entries) => {
      if (entries.some((e) => e.isIntersecting) && !feed.loading.value && !feed.loadingMore.value && !feed.done.value) {
        void feed.loadMore()
      }
    }, { rootMargin: '300px' })
    observer.observe(sentinel.value)
  }
})

onBeforeUnmount(() => observer?.disconnect())
</script>

<template>
  <div class="flex min-h-full flex-col">
    <header class="sticky top-0 z-10 border-b border-default bg-default/80 px-3 py-3 backdrop-blur sm:px-5">
      <div class="mb-2.5 flex items-center gap-2">
        <div class="flex size-8 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary">
          <UIcon name="i-lucide-orbit" class="size-4.5" />
        </div>
        <div class="min-w-0 flex-1">
          <div class="flex items-center gap-1.5">
            <h2 class="truncate text-sm font-semibold text-highlighted">{{ $t('account.profile.community.title') }}</h2>
            <UBadge v-if="feed.live.value" color="success" variant="subtle" size="sm">
              {{ $t('account.profile.feed.live') }}
            </UBadge>
          </div>
          <p class="truncate text-[11px] text-dimmed">{{ $t('account.profile.community.subtitle', { name: ownerName }) }}</p>
        </div>
      </div>
      <UiSegmentedControl
        fill
        :model-value="feed.filter.value"
        :items="filterItems"
        @update:model-value="feed.setFilter($event as ActivityFilter)"
      />
    </header>

    <div class="flex-1 px-3 py-3 sm:px-5">
      <div v-if="feed.loading.value && !feed.items.value.length" class="columns-1 gap-3 sm:columns-2 2xl:columns-3">
        <USkeleton
          v-for="n in 6"
          :key="n"
          class="mb-3 w-full rounded-lg"
          :class="n % 3 === 0 ? 'h-52' : n % 2 === 0 ? 'h-32' : 'h-40'"
        />
      </div>

      <div v-else-if="feed.error.value && !feed.items.value.length" class="rounded-lg border border-default bg-elevated/30 p-8 text-center">
        <UIcon name="i-lucide-cloud-alert" class="mx-auto mb-2 size-8 text-dimmed" />
        <p class="text-sm text-muted">{{ $t('account.profile.community.error') }}</p>
      </div>

      <div v-else-if="!feed.items.value.length" class="rounded-lg border border-dashed border-default p-8 text-center">
        <UIcon name="i-lucide-orbit" class="mx-auto mb-2 size-8 text-dimmed" />
        <p class="text-sm font-medium text-highlighted">{{ $t('account.profile.community.empty') }}</p>
        <p class="mt-1 text-xs text-dimmed">{{ $t('account.profile.community.emptyHint') }}</p>
      </div>

      <template v-else>
        <div class="columns-1 gap-3 sm:columns-2 2xl:columns-3">
          <AccountProfileActivityTile
            v-for="item in feed.items.value"
            :key="item.activity_id"
            :item="item"
            :owner-name="ownerName"
            :owner-username="profile?.username"
            :owner-avatar="profile?.avatar_url"
            :owner-accent-color="profile?.accent_color"
            :interactive="item.activity_type === 'post'"
          />
        </div>
        <div ref="sentinel" class="h-px" />
        <div v-if="feed.loadingMore.value" class="flex justify-center py-4">
          <UIcon name="i-lucide-loader-circle" class="size-5 animate-spin text-dimmed" />
        </div>
        <p v-else-if="feed.done.value" class="py-4 text-center text-[11px] text-dimmed">
          {{ $t('account.profile.community.end') }}
        </p>
      </template>
    </div>
  </div>
</template>

<script setup lang="ts">
// Presentational feed list: renders CommunityPost cards for the given items and
// auto-loads the next page when a bottom sentinel scrolls into view. The parent
// (CommunityPanel) owns the useCommunityFeed instance and its mode; this only
// renders + signals `load-more`.
import type { CommunityFeedItem } from '~/types/profileFeed'

const props = defineProps<{
  items: CommunityFeedItem[]
  loading: boolean
  loadingMore: boolean
  done: boolean
  error: string | null
  emptyText: string
  viewerId: string | null
}>()

const emit = defineEmits<{
  (e: 'load-more'): void
  (e: 'like', post: CommunityFeedItem): void
  (e: 'follow', post: CommunityFeedItem): void
}>()

const sentinel = useTemplateRef<HTMLElement>('sentinel')
let observer: IntersectionObserver | null = null

onMounted(() => {
  if (!sentinel.value || typeof IntersectionObserver === 'undefined') return
  observer = new IntersectionObserver((entries) => {
    if (entries.some((e) => e.isIntersecting) && !props.loading && !props.loadingMore && !props.done) {
      emit('load-more')
    }
  }, { rootMargin: '200px' })
  observer.observe(sentinel.value)
})

onBeforeUnmount(() => observer?.disconnect())
</script>

<template>
  <div class="h-full overflow-y-auto">
    <div v-if="loading && !items.length" class="flex flex-col gap-3 p-3">
      <USkeleton v-for="n in 4" :key="n" class="h-24 w-full rounded-lg" />
    </div>

    <div v-else-if="error && !items.length" class="p-6 text-center">
      <UIcon name="i-lucide-cloud-alert" class="mx-auto mb-2 size-7 text-dimmed" />
      <p class="text-sm text-muted">{{ error }}</p>
    </div>

    <div v-else-if="!items.length" class="flex flex-col items-center justify-center gap-2 p-8 text-center">
      <UIcon name="i-lucide-message-square-dashed" class="size-8 text-dimmed" />
      <p class="text-sm text-muted">{{ emptyText }}</p>
    </div>

    <template v-else>
      <CommunityPost
        v-for="post in items"
        :key="post.id"
        :post="post"
        :viewer-id="viewerId"
        @like="emit('like', $event)"
        @follow="emit('follow', $event)"
      />
      <div ref="sentinel" class="h-px" />
      <div v-if="loadingMore" class="flex justify-center py-4">
        <UIcon name="i-lucide-loader-circle" class="size-5 animate-spin text-dimmed" />
      </div>
      <p v-else-if="done" class="py-4 text-center text-[11px] text-dimmed">{{ $t('community.feed.end') }}</p>
    </template>
  </div>
</template>

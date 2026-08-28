<script setup lang="ts">
// Presentational feed list: renders shared CommunityPostCard rows for the given
// items and auto-loads the next page when a bottom sentinel scrolls into view.
// The parent owns the useCommunityFeed instance (and provides the post
// interactions store); this only renders + signals `load-more`/`follow`.
import type { CommunityFeedItem } from '~/types/profileFeed'

const props = defineProps<{
  items: CommunityFeedItem[]
  loading: boolean
  loadingMore: boolean
  done: boolean
  error: string | null
  emptyText: string
  /** When set, the empty state offers this as a call to action (see `empty-action`). */
  emptyActionLabel?: string
  /** When set, the matching row is highlighted (Feed Discover sidebar). */
  focusedId?: string | null
  /** Click a row to open the post in-place instead of navigating away. */
  selectable?: boolean
}>()

const emit = defineEmits<{
  (e: 'load-more'): void
  (e: 'follow', post: CommunityFeedItem): void
  (e: 'open-post', post: CommunityFeedItem): void
  (e: 'empty-action'): void
}>()

const { t } = useI18n({ useScope: 'global' })

function authorName(post: CommunityFeedItem): string {
  return post.author_display_name || post.author_username || t('community.post.unnamed')
}

const sentinel = useTemplateRef<HTMLElement>('sentinel')
let observer: IntersectionObserver | null = null

// The sentinel only exists once items render, which is after the initial load —
// so observe it reactively rather than once at mount (where it's still null and
// infinite scroll would never engage).
onMounted(() => {
  if (typeof IntersectionObserver === 'undefined') return
  observer = new IntersectionObserver((entries) => {
    if (entries.some((e) => e.isIntersecting) && !props.loading && !props.loadingMore && !props.done) {
      emit('load-more')
    }
  }, { rootMargin: '200px' })
  watch(sentinel, (el, prev) => {
    if (prev) observer?.unobserve(prev)
    if (el) observer?.observe(el)
  }, { immediate: true })
})

onBeforeUnmount(() => observer?.disconnect())

function onRowClick(event: MouseEvent, post: CommunityFeedItem) {
  if (!props.selectable) return
  if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
  const target = event.target as HTMLElement | null
  if (target?.closest('a, button, input, textarea, [role="menu"], [data-radix-popper-content-wrapper]')) return
  event.preventDefault()
  emit('open-post', post)
}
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
      <UButton
        v-if="emptyActionLabel"
        icon="i-lucide-user-search"
        color="primary"
        variant="soft"
        size="xs"
        class="mt-1"
        @click="emit('empty-action')"
      >
        {{ emptyActionLabel }}
      </UButton>
    </div>

    <template v-else>
      <div
        v-for="post in items"
        :key="post.id"
        :class="[
          selectable ? 'cursor-pointer transition-colors hover:bg-elevated/30' : '',
          focusedId === post.id ? 'bg-primary/5 ring-1 ring-inset ring-primary/25' : ''
        ]"
        @click="onRowClick($event, post)"
      >
        <CommunityPostCard
          :post="post"
          :author-name="authorName(post)"
          :author-username="post.author_username"
          :author-avatar="post.author_avatar_url"
          :author-country-code="post.author_country_code"
          :author-accent-color="post.author_accent_color"
          :author-profile-theme="post.author_profile_theme"
          variant="row"
          time-format="relative"
          interactive
          show-follow
          :following="post.following_author"
          @follow="emit('follow', post)"
        />
      </div>
      <div ref="sentinel" class="h-px" />
      <div v-if="loadingMore" class="flex justify-center py-4">
        <UIcon name="i-lucide-loader-circle" class="size-5 animate-spin text-dimmed" />
      </div>
      <p v-else-if="done" class="py-4 text-center text-[11px] text-dimmed">{{ $t('community.feed.end') }}</p>
    </template>
  </div>
</template>

<script setup lang="ts">
// The timeline: spaced post cards with a slot above them (the composer, the
// trending rail) and one between them (the people-to-follow rail after the third
// post), infinite scroll at the bottom. The parent owns the useCommunityFeed
// instance (and provides the post interactions store); this only renders + signals
// `load-more` / `follow`, and reports whether the reader sits at the top — the
// panel reveals new posts straight away there instead of behind the pill.
import type { CommunityFeedItem } from '~/types/profileFeed'

const props = withDefaults(defineProps<{
  items: CommunityFeedItem[]
  loading: boolean
  loadingMore: boolean
  done: boolean
  error: string | null
  emptyText: string
  /** When set, the empty state offers this as a call to action (see `empty-action`). */
  emptyActionLabel?: string
  /** The empty state's action icon. */
  emptyActionIcon?: string
  /** When set, the matching row is highlighted (Feed Discover sidebar). */
  focusedId?: string | null
  /** Click a row to open the post in-place instead of navigating away. */
  selectable?: boolean
  /** Posts that just arrived live — their cards glow in. */
  freshIds?: ReadonlySet<string> | null
  /** The interstitial slot renders after this many posts. */
  interstitialAfter?: number
}>(), {
  emptyActionLabel: undefined,
  emptyActionIcon: 'i-lucide-user-search',
  focusedId: null,
  selectable: false,
  freshIds: null,
  interstitialAfter: 3
})

const emit = defineEmits<{
  (e: 'load-more'): void
  (e: 'follow', post: CommunityFeedItem): void
  (e: 'open-post', post: CommunityFeedItem): void
  (e: 'empty-action'): void
  (e: 'at-top', atTop: boolean): void
}>()

const { t } = useI18n({ useScope: 'global' })

function authorName(post: CommunityFeedItem): string {
  return post.author_display_name || post.author_username || t('community.post.unnamed')
}

const scroller = ref<HTMLElement | null>(null)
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

let atTop = true
function onScroll() {
  const next = (scroller.value?.scrollTop ?? 0) < 48
  if (next === atTop) return
  atTop = next
  emit('at-top', next)
}

function scrollToTop() {
  scroller.value?.scrollTo({ top: 0, behavior: 'smooth' })
}

defineExpose({ scrollToTop })

function onRowClick(event: MouseEvent, post: CommunityFeedItem) {
  if (!props.selectable) return
  if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
  const target = event.target as HTMLElement | null
  if (target?.closest('a, button, input, textarea, video, [role="menu"], [data-radix-popper-content-wrapper]')) return
  event.preventDefault()
  emit('open-post', post)
}
</script>

<template>
  <div ref="scroller" class="community-feed h-full overflow-y-auto overscroll-contain" @scroll.passive="onScroll">
    <!-- A reading column: in the expanded panel or a wide page a timeline card
         stretched edge to edge turns one photo into a billboard. -->
    <div class="mx-auto w-full max-w-2xl">
      <slot name="top" />

      <div v-if="loading && !items.length" class="flex flex-col gap-3 p-3" aria-busy="true">
        <!-- Ghost cards in the shape of the real ones, pulsing in a stagger. -->
        <div
          v-for="n in 3"
          :key="n"
          class="feed-ghost nexow-skeleton rounded-2xl border border-default bg-elevated/20 p-3.5"
          :style="{ animationDelay: `${(n - 1) * 140}ms` }"
        >
          <div class="flex items-center gap-2.5">
            <USkeleton class="size-9 rounded-full" />
            <div class="flex flex-1 flex-col gap-1.5">
              <USkeleton class="h-3 w-28 rounded-full" />
              <USkeleton class="h-2.5 w-20 rounded-full" />
            </div>
          </div>
          <USkeleton class="mt-3 h-3 w-[92%] rounded-full" />
          <USkeleton class="mt-2 h-3 w-[70%] rounded-full" />
          <USkeleton v-if="n !== 2" class="mt-3 h-36 w-full rounded-xl" />
        </div>
      </div>

      <div v-else-if="error && !items.length" class="p-6 text-center">
        <UIcon name="i-lucide-cloud-alert" class="mx-auto mb-2 size-7 text-dimmed" />
        <p class="text-sm text-muted">{{ error }}</p>
      </div>

      <div v-else-if="!items.length" class="flex flex-col items-center justify-center gap-2 px-8 py-12 text-center">
        <span class="flex size-14 items-center justify-center rounded-2xl bg-gradient-to-br from-primary/20 to-primary/5 text-primary">
          <UIcon name="i-lucide-message-square-dashed" class="size-7" />
        </span>
        <p class="max-w-64 text-sm text-muted">{{ emptyText }}</p>
        <UButton
          v-if="emptyActionLabel"
          :icon="emptyActionIcon"
          color="primary"
          variant="soft"
          size="xs"
          class="mt-1 rounded-full"
          @click="emit('empty-action')"
        >
          {{ emptyActionLabel }}
        </UButton>
      </div>

      <div v-else class="flex flex-col gap-3 px-3 pb-3 pt-1">
        <template v-for="(post, index) in items" :key="post.id">
          <div
            class="feed-card-in rounded-2xl"
            :class="[
              selectable ? 'cursor-pointer' : '',
              focusedId === post.id ? 'bg-primary/5 ring-2 ring-primary/30' : ''
            ]"
            :style="{ '--i': index < 8 ? index : 0 }"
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
              :fresh="!!freshIds?.has(post.id)"
              @follow="emit('follow', post)"
            />
          </div>
          <slot v-if="index === Math.min(interstitialAfter, items.length) - 1" name="interstitial" />
        </template>
        <div ref="sentinel" class="h-px" />
        <div v-if="loadingMore" class="feed-ghost nexow-skeleton rounded-2xl border border-default bg-elevated/20 p-3.5" aria-busy="true">
          <div class="flex items-center gap-2.5">
            <USkeleton class="size-9 rounded-full" />
            <div class="flex flex-1 flex-col gap-1.5">
              <USkeleton class="h-3 w-28 rounded-full" />
              <USkeleton class="h-2.5 w-20 rounded-full" />
            </div>
          </div>
          <USkeleton class="mt-3 h-3 w-[92%] rounded-full" />
          <USkeleton class="mt-2 h-3 w-[70%] rounded-full" />
        </div>
        <div v-else-if="done" class="flex flex-col items-center gap-1 py-6 text-center">
          <span class="flex size-9 items-center justify-center rounded-full bg-elevated text-primary">
            <UIcon name="i-lucide-sparkles" class="size-4" />
          </span>
          <p class="text-[11px] text-dimmed">{{ t('community.feed.end') }}</p>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.feed-ghost {
  animation: feed-ghost-pulse 1.6s ease-in-out infinite;
}

@keyframes feed-ghost-pulse {
  0%,
  100% {
    opacity: 1;
  }
  50% {
    opacity: 0.55;
  }
}

/* Each card rises in once as it mounts — the first screen deals in with a short
   stagger, later pages without one. `backwards` so nothing is held afterwards. */
.feed-card-in {
  animation: feed-card-in 460ms cubic-bezier(0.22, 1, 0.36, 1) backwards;
  animation-delay: calc(var(--i, 0) * 55ms);
}

@keyframes feed-card-in {
  from {
    opacity: 0;
    transform: translateY(14px) scale(0.985);
  }
}

@media (prefers-reduced-motion: reduce) {
  .feed-ghost,
  .feed-card-in {
    animation: none;
  }
}
</style>

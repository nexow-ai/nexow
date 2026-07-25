<script setup lang="ts">
// Instagram-Explore-style mosaic over the Discover feed: a dense square grid
// mixing photos, videos, widgets and text posts, with a large feature tile
// woven in every few rows. Clicking a tile opens an endless vertical sub-feed
// inside Explore, starting at that post (cmd/middle-click still opens the
// permalink); a back bar returns to the grid. Both views page through the same
// feed instance via a bottom sentinel.
// Layout note: every tile is aspect-square, so a 2×2 feature tile's height
// (2 columns + gap) exactly equals two rows + gap — no explicit row sizing.
import { publicPostPath } from '~/utils/community/postUrl'
import type { CommunityFeedItem, ProfileFeedMedia } from '~/types/profileFeed'

const props = defineProps<{
  items: CommunityFeedItem[]
  loading: boolean
  loadingMore: boolean
  done: boolean
  emptyText: string
}>()

const emit = defineEmits<{
  (e: 'load-more'): void
  (e: 'follow', post: CommunityFeedItem): void
}>()

/** Id of the post the sub-feed is anchored on; null shows the grid. Exposed as
 *  a model so the parent can hide its own sticky chrome while it's open. */
const focused = defineModel<string | null>('focused', { default: null })

const { t } = useI18n({ useScope: 'global' })

const sentinel = useTemplateRef<HTMLElement>('sentinel')
let observer: IntersectionObserver | null = null

onMounted(() => {
  if (typeof IntersectionObserver === 'undefined') return
  observer = new IntersectionObserver((entries) => {
    if (entries.some((e) => e.isIntersecting) && !props.loading && !props.loadingMore && !props.done) {
      emit('load-more')
    }
  }, { rootMargin: '300px' })
  watch(sentinel, (el, prev) => {
    if (prev) observer?.unobserve(prev)
    if (el) observer?.observe(el)
  }, { immediate: true })
})

onBeforeUnmount(() => {
  unmounted = true
  if (scrollTimer) clearTimeout(scrollTimer)
  observer?.disconnect()
})

// Plain <a> + manual guard instead of NuxtLink: RouterLink's own click handler
// runs before fallthrough listeners, so `@click.prevent` can't stop its SPA
// navigation to the permalink. Modified clicks (cmd/ctrl/shift/alt) fall
// through to the browser; middle-click opens the href natively via auxclick.
function onTileClick(event: MouseEvent, item: CommunityFeedItem) {
  if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
  event.preventDefault()
  openPost(item)
}

// The anchored-post jump touches `document` on a delay, so it must not outlive
// the component: the unmount guard covers the nextTick landing after teardown,
// and the tracked timer is cleared alongside the observer.
let unmounted = false
let scrollTimer: ReturnType<typeof setTimeout> | null = null

function scrollToPost(postId: string) {
  // Wait for the sub-feed to render, then jump to the anchored post.
  void nextTick(() => {
    if (unmounted) return
    if (scrollTimer) clearTimeout(scrollTimer)
    scrollTimer = setTimeout(() => {
      scrollTimer = null
      document.querySelector(`a[href="${publicPostPath(postId)}"]`)
        ?.closest('article')
        ?.scrollIntoView({ block: 'start' })
    }, 60)
  })
}

function openPost(item: CommunityFeedItem) {
  focused.value = item.id
  scrollToPost(item.id)
}

// Restored anchor (deep link / coming back from a full page): the sub-feed
// mounts with `focused` already set, before the feed has loaded — scroll once
// the anchored post is actually in the window.
let restoredAnchor: string | null = null
watch(
  () => [focused.value, props.items] as const,
  ([id, items]) => {
    if (!id || restoredAnchor === id) return
    if (!items.some((item) => item.id === id)) return
    restoredAnchor = id
    scrollToPost(id)
  },
  { immediate: true }
)

function backToGrid() {
  focused.value = null
}

function cover(item: CommunityFeedItem): ProfileFeedMedia | null {
  return item.media[0] ?? null
}

/** A 2×2 feature tile every 8 tiles, offset so the grid doesn't open on one. */
function isFeature(index: number): boolean {
  return index % 8 === 4
}

function authorName(item: CommunityFeedItem): string {
  return item.author_display_name || item.author_username || t('community.post.unnamed')
}

function excerpt(body: string | null): string {
  return (body ?? '').replace(/\s+/g, ' ').trim()
}
</script>

<template>
  <!-- Sub-feed: the clicked post first, endless scroll through the rest -->
  <div v-if="focused" class="flex h-full min-h-0 flex-col">
    <div class="sticky top-0 z-20 shrink-0 border-b border-default bg-default/90 px-2 py-1.5 backdrop-blur">
      <UButton
        icon="i-lucide-arrow-left"
        :label="t('community.filters.discover')"
        color="neutral"
        variant="ghost"
        size="xs"
        @click="backToGrid"
      />
    </div>
    <div class="min-h-0 flex-1">
      <CommunityFeed
        :items="items"
        :loading="loading"
        :loading-more="loadingMore"
        :done="done"
        :error="null"
        :empty-text="emptyText"
        @load-more="emit('load-more')"
        @follow="emit('follow', $event)"
      />
    </div>
  </div>

  <!-- Mosaic -->
  <div v-else class="h-full overflow-y-auto">
    <div v-if="loading && !items.length" class="grid grid-cols-3 gap-0.5 p-0.5">
      <USkeleton v-for="n in 9" :key="n" class="aspect-square w-full rounded-none" />
    </div>

    <div v-else-if="!items.length" class="flex flex-col items-center justify-center gap-2 p-8 text-center">
      <UIcon name="i-lucide-layout-grid" class="size-8 text-dimmed" />
      <p class="text-sm text-muted">{{ emptyText }}</p>
    </div>

    <template v-else>
      <div class="grid grid-cols-3 gap-0.5 p-0.5 [grid-auto-flow:dense]">
        <a
          v-for="(item, index) in items"
          :key="item.id"
          :href="publicPostPath(item.id)"
          class="group relative block aspect-square overflow-hidden rounded-sm bg-elevated/40"
          :class="isFeature(index) ? 'col-span-2 row-span-2' : ''"
          @click="onTileClick($event, item)"
        >
          <!-- Photo / video cover -->
          <template v-if="cover(item)">
            <img
              v-if="cover(item)!.media_type === 'image'"
              :src="cover(item)!.url"
              :alt="excerpt(item.body) || authorName(item)"
              class="h-full w-full object-cover transition-transform duration-300 group-hover:scale-[1.03]"
              loading="lazy"
            >
            <video
              v-else
              :src="cover(item)!.url"
              class="h-full w-full bg-black object-cover"
              muted
              playsinline
              preload="metadata"
            />
            <UIcon
              v-if="cover(item)!.media_type === 'video'"
              name="i-lucide-play"
              class="absolute right-1.5 top-1.5 size-4 text-white drop-shadow"
            />
            <UIcon
              v-else-if="item.media.length > 1"
              name="i-lucide-copy"
              class="absolute right-1.5 top-1.5 size-3.5 text-white drop-shadow"
            />
          </template>

          <!-- Widget tile: live (non-interactive) preview, title banner on top -->
          <div
            v-else-if="item.kind === 'widget' && item.artifact"
            class="relative h-full w-full"
          >
            <CommunityWidgetPreview
              :post-id="item.id"
              :artifact="item.artifact"
              class="pointer-events-none h-full w-full"
            />
            <div class="absolute inset-x-0 bottom-0 flex items-center gap-1 bg-gradient-to-t from-black/60 via-black/30 to-transparent px-2 pb-1.5 pt-5">
              <UIcon name="i-lucide-box" class="size-3 shrink-0 text-white drop-shadow" />
              <p class="truncate text-[10px] font-medium text-white drop-shadow">{{ item.artifact.title }}</p>
              <p v-if="item.install_count" class="ml-auto shrink-0 text-[10px] tabular-nums text-white/80 drop-shadow">
                {{ t('community.artifact.installs', { n: item.install_count }) }}
              </p>
            </div>
          </div>

          <!-- Text tile: quote card -->
          <div
            v-else
            class="flex h-full w-full flex-col bg-gradient-to-br from-primary/12 via-elevated/50 to-elevated/80"
            :class="isFeature(index) ? 'p-5' : 'p-3'"
          >
            <UIcon
              name="i-lucide-quote"
              class="mb-1.5 shrink-0 text-primary/60"
              :class="isFeature(index) ? 'size-5' : 'size-3.5'"
            />
            <p
              class="min-h-0 flex-1 overflow-hidden font-medium text-highlighted"
              :class="isFeature(index) ? 'text-lg leading-7' : 'text-[13px] leading-5'"
            >{{ excerpt(item.body) }}</p>
            <div class="mt-2 flex min-w-0 items-center gap-1.5">
              <UAvatar
                :src="item.author_avatar_url ?? undefined"
                :alt="authorName(item)"
                size="3xs"
              />
              <p class="truncate text-[10px] font-medium text-muted">{{ authorName(item) }}</p>
            </div>
          </div>

          <!-- Hover overlay: counts -->
          <div class="absolute inset-0 flex items-center justify-center gap-3 bg-black/45 opacity-0 transition-opacity duration-150 group-hover:opacity-100">
            <span class="flex items-center gap-1 text-xs font-semibold text-white">
              <UIcon name="i-lucide-heart" class="size-3.5" />
              <span class="tabular-nums">{{ item.like_count }}</span>
            </span>
            <span class="flex items-center gap-1 text-xs font-semibold text-white">
              <UIcon name="i-lucide-message-circle" class="size-3.5" />
              <span class="tabular-nums">{{ item.comment_count }}</span>
            </span>
          </div>
        </a>
      </div>

      <div ref="sentinel" class="h-px" />
      <div v-if="loadingMore" class="flex justify-center py-4">
        <UIcon name="i-lucide-loader-circle" class="size-5 animate-spin text-dimmed" />
      </div>
      <p v-else-if="done" class="py-4 text-center text-[11px] text-dimmed">{{ $t('community.feed.end') }}</p>
    </template>
  </div>
</template>

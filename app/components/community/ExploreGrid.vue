<script setup lang="ts">
// Instagram-Explore-style mosaic over the Discover feed: a dense square grid
// mixing photos, videos, widgets and text posts, with a large feature tile
// woven in every few rows. Tiles link to the post permalink; the grid pages
// through the same feed instance as the list view via a bottom sentinel.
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

const emit = defineEmits<{ (e: 'load-more'): void }>()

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

onBeforeUnmount(() => observer?.disconnect())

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
  <div class="h-full overflow-y-auto">
    <div v-if="loading && !items.length" class="grid grid-cols-3 gap-0.5 p-0.5">
      <USkeleton v-for="n in 9" :key="n" class="aspect-square w-full rounded-none" />
    </div>

    <div v-else-if="!items.length" class="flex flex-col items-center justify-center gap-2 p-8 text-center">
      <UIcon name="i-lucide-layout-grid" class="size-8 text-dimmed" />
      <p class="text-sm text-muted">{{ emptyText }}</p>
    </div>

    <template v-else>
      <div class="grid grid-cols-3 gap-0.5 p-0.5 [grid-auto-flow:dense]">
        <NuxtLink
          v-for="(item, index) in items"
          :key="item.id"
          :to="publicPostPath(item.id)"
          class="group relative block aspect-square overflow-hidden rounded-sm bg-elevated/40"
          :class="isFeature(index) ? 'col-span-2 row-span-2' : ''"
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

          <!-- Text tile -->
          <div v-else class="flex h-full w-full flex-col justify-between p-2.5">
            <p
              class="min-h-0 flex-1 overflow-hidden whitespace-pre-wrap text-[11px] leading-4 text-default"
              :class="isFeature(index) ? 'text-sm leading-5' : ''"
            >{{ excerpt(item.body) }}</p>
            <p class="mt-1 truncate text-[10px] font-medium text-dimmed">@{{ item.author_username }}</p>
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
        </NuxtLink>
      </div>

      <div ref="sentinel" class="h-px" />
      <div v-if="loadingMore" class="flex justify-center py-4">
        <UIcon name="i-lucide-loader-circle" class="size-5 animate-spin text-dimmed" />
      </div>
      <p v-else-if="done" class="py-4 text-center text-[11px] text-dimmed">{{ $t('community.feed.end') }}</p>
    </template>
  </div>
</template>

<script setup lang="ts">
// Instagram-Explore-style mosaic over the Discover feed: a dense grid mixing
// photos, videos, widgets and text posts, with a large feature tile woven in
// every few rows. Tiles are user-resizable: a corner grip drags a tile between
// 1×1 / 2×1 / 1×2 / 2×2 spans (live reflow while dragging, committed to a
// local per-post store on release). The hover overlay carries live quick
// actions — like, react, comment. Clicking a tile opens an endless vertical
// sub-feed inside Explore, starting at that post (cmd/middle-click still opens
// the permalink); a back bar returns to the grid. Both views page through the
// same feed instance via a bottom sentinel.
// Layout note: rows come from grid-auto-rows in container-query units (one row
// = one column track), so any span combination keeps tile edges aligned.
import { notify } from '~/utils/notify'
import { publicPostPath } from '~/utils/community/postUrl'
import type { TileSpan } from '~/utils/community/tileSpan'
import { PROFILE_POST_INTERACTIONS_KEY, PROFILE_REACTION_EMOJIS } from '~/composables/account/useProfilePostInteractions'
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
const interactions = inject(PROFILE_POST_INTERACTIONS_KEY, null)
const { spanFor, setSpan } = useExploreTileSpans()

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
  if (settleTimer) clearTimeout(settleTimer)
  if (likePopTimer) clearTimeout(likePopTimer)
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

// --- Tile resize: live span preview while dragging (the dense grid reflows in
// place), committed to the local per-post span store on release. -------------

const GRID_GAP_PX = 2 // gap-0.5

const resizing = ref<{ id: string, preview: TileSpan } | null>(null)
const justResized = ref<string | null>(null)
let settleTimer: ReturnType<typeof setTimeout> | null = null
let dragUnit: TileUnit = { w: 0, h: 0 }
let dragBase = { w: 0, h: 0 }

function tileSpan(item: CommunityFeedItem, index: number): TileSpan {
  if (resizing.value?.id === item.id) return resizing.value.preview
  return spanFor(item.id, index)
}

function isLarge(item: CommunityFeedItem, index: number): boolean {
  const span = tileSpan(item, index)
  return span.x === 2 && span.y === 2
}

function tileClass(item: CommunityFeedItem, index: number): string[] {
  const span = tileSpan(item, index)
  return [
    span.x === 2 ? 'col-span-2' : '',
    span.y === 2 ? 'row-span-2' : '',
    resizing.value?.id === item.id ? 'tile-resizing' : '',
    justResized.value === item.id ? 'tile-settle' : ''
  ]
}

function onResizeStart(item: CommunityFeedItem, index: number, origin: HTMLElement) {
  const tile = origin.closest('a')
  if (!(tile instanceof HTMLElement)) return
  const rect = tile.getBoundingClientRect()
  const span = spanFor(item.id, index)
  dragUnit = {
    w: (rect.width - (span.x - 1) * GRID_GAP_PX) / span.x,
    h: (rect.height - (span.y - 1) * GRID_GAP_PX) / span.y
  }
  dragBase = { w: rect.width, h: rect.height }
  resizing.value = { id: item.id, preview: span }
}

function onResizeMove(delta: { dx: number, dy: number }) {
  const current = resizing.value
  if (!current) return
  const preview = snapSpan(dragBase.w + delta.dx, dragBase.h + delta.dy, dragUnit, GRID_GAP_PX)
  if (!sameSpan(preview, current.preview)) resizing.value = { id: current.id, preview }
}

function onResizeEnd(item: CommunityFeedItem, index: number, commit: boolean) {
  const current = resizing.value
  resizing.value = null
  if (!current || !commit) return
  if (sameSpan(current.preview, spanFor(item.id, index))) return
  setSpan(item.id, current.preview)
  justResized.value = item.id
  if (settleTimer) clearTimeout(settleTimer)
  settleTimer = setTimeout(() => {
    justResized.value = null
    settleTimer = null
  }, 500)
}

// --- Overlay quick actions ---------------------------------------------------

const likePop = ref<string | null>(null)
let likePopTimer: ReturnType<typeof setTimeout> | null = null
const reactionPickerFor = ref<string | null>(null)

async function onTileLike(item: CommunityFeedItem) {
  if (!interactions) return
  const willLike = !interactions.isLiked(item.id)
  const { error } = await interactions.toggleLike(item)
  if (error && error !== 'notSignedIn') {
    notify({ level: 'error', title: t('community.actions.likeFailed') })
    return
  }
  if (!willLike || error) return
  likePop.value = item.id
  if (likePopTimer) clearTimeout(likePopTimer)
  likePopTimer = setTimeout(() => {
    likePop.value = null
    likePopTimer = null
  }, 450)
}

async function onTileReaction(item: CommunityFeedItem, emoji: string) {
  if (!interactions) return
  const { error } = await interactions.toggleReaction(item.id, emoji)
  if (error && error !== 'notSignedIn') {
    notify({ level: 'error', title: t('account.profile.reactFailed') })
  }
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
  <div v-else class="explore-scroller h-full overflow-y-auto">
    <div v-if="loading && !items.length" class="grid grid-cols-3 gap-0.5 p-0.5">
      <USkeleton v-for="n in 9" :key="n" class="aspect-square w-full rounded-none" />
    </div>

    <div v-else-if="!items.length" class="flex flex-col items-center justify-center gap-2 p-8 text-center">
      <UIcon name="i-lucide-layout-grid" class="size-8 text-dimmed" />
      <p class="text-sm text-muted">{{ emptyText }}</p>
    </div>

    <template v-else>
      <div class="explore-grid grid grid-cols-3 gap-0.5 p-0.5 [grid-auto-flow:dense]">
        <a
          v-for="(item, index) in items"
          :key="item.id"
          :href="publicPostPath(item.id)"
          class="group relative block overflow-hidden rounded-sm bg-elevated/40"
          :class="tileClass(item, index)"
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
            :class="isLarge(item, index) ? 'p-5' : 'p-3'"
          >
            <UIcon
              name="i-lucide-quote"
              class="mb-1.5 shrink-0 text-primary/60"
              :class="isLarge(item, index) ? 'size-5' : 'size-3.5'"
            />
            <p
              class="min-h-0 flex-1 overflow-hidden font-medium text-highlighted"
              :class="isLarge(item, index) ? 'text-lg leading-7' : 'text-[13px] leading-5'"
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

          <!-- Hover/focus overlay: live quick actions (like / comment / react) -->
          <div
            class="absolute inset-0 flex items-center justify-center gap-1 bg-black/45 opacity-0 transition-opacity duration-150 group-hover:opacity-100 group-focus-within:opacity-100"
            :class="resizing?.id === item.id ? '!opacity-0' : ''"
          >
            <template v-if="interactions">
              <button
                type="button"
                class="tile-action tile-like flex items-center gap-1 rounded-full px-2 py-1.5 text-xs font-semibold text-white"
                :class="{ 'is-liked': interactions.isLiked(item.id), 'tile-like--pop': likePop === item.id }"
                :aria-label="interactions.isLiked(item.id) ? t('community.actions.unlike') : t('community.actions.like')"
                @click.stop.prevent="onTileLike(item)"
              >
                <UIcon name="i-lucide-heart" class="tile-like-heart size-3.5" />
                <span class="tabular-nums">{{ item.like_count }}</span>
              </button>
              <button
                type="button"
                class="tile-action flex items-center gap-1 rounded-full px-2 py-1.5 text-xs font-semibold text-white"
                :aria-label="t('account.profile.comment')"
                @click.stop.prevent="openPost(item)"
              >
                <UIcon name="i-lucide-message-circle" class="size-3.5" />
                <span class="tabular-nums">{{ item.comment_count }}</span>
              </button>
              <UPopover
                :open="reactionPickerFor === item.id"
                :content="{ side: 'top', align: 'center' }"
                @update:open="reactionPickerFor = $event ? item.id : null"
              >
                <button
                  type="button"
                  class="tile-action flex items-center rounded-full px-2 py-1.5 text-xs font-semibold text-white"
                  :aria-label="t('account.profile.react')"
                  @click.stop.prevent
                >
                  <UIcon name="i-lucide-smile-plus" class="size-3.5" />
                </button>
                <template #content>
                  <div class="flex gap-0.5 p-1">
                    <button
                      v-for="emoji in PROFILE_REACTION_EMOJIS"
                      :key="emoji"
                      type="button"
                      class="flex size-8 items-center justify-center rounded-md text-lg transition-colors hover:bg-elevated"
                      :class="interactions.hasViewerReaction(item.id, emoji) ? 'bg-primary/15 ring-1 ring-primary/30' : ''"
                      :aria-label="t('account.profile.reactWith', { emoji })"
                      @click="onTileReaction(item, emoji); reactionPickerFor = null"
                    >
                      {{ emoji }}
                    </button>
                  </div>
                </template>
              </UPopover>
            </template>
            <template v-else>
              <span class="flex items-center gap-1 text-xs font-semibold text-white">
                <UIcon name="i-lucide-heart" class="size-3.5" />
                <span class="tabular-nums">{{ item.like_count }}</span>
              </span>
              <span class="flex items-center gap-1 text-xs font-semibold text-white">
                <UIcon name="i-lucide-message-circle" class="size-3.5" />
                <span class="tabular-nums">{{ item.comment_count }}</span>
              </span>
            </template>
          </div>

          <!-- Resize grip: drag to snap the tile between 1×1 / 2×1 / 1×2 / 2×2 -->
          <CommunityTileResizeGrip
            class="absolute bottom-1 right-1 z-10 opacity-0 group-hover:opacity-100 group-focus-within:opacity-100"
            @resize-start="onResizeStart(item, index, $event)"
            @resize="onResizeMove($event)"
            @resize-end="onResizeEnd(item, index, $event)"
          />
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

<style scoped>
.explore-scroller {
  container-type: inline-size;
}

/* One row = one column track: 3 columns inside 2px padding + 2 × 2px gaps
   (0.5rem total), so every span combination keeps tile edges aligned and a
   1×1 tile stays square. */
.explore-grid {
  grid-auto-rows: calc((100cqw - 0.5rem) / 3);
}

.tile-resizing {
  z-index: 10;
  outline: 2px solid var(--ui-primary);
  outline-offset: -2px;
}

.tile-settle {
  animation: tile-settle 420ms cubic-bezier(0.2, 1.7, 0.36, 1);
}

.tile-action {
  transition: transform 140ms ease, background-color 140ms ease;
}

.tile-action:hover {
  transform: scale(1.12);
  background-color: rgb(255 255 255 / 0.14);
}

.tile-action:active {
  transform: scale(0.94);
}

.tile-like.is-liked .tile-like-heart {
  color: var(--ui-error);
  fill: currentColor;
}

.tile-like--pop .tile-like-heart {
  animation: tile-heart-pop 420ms cubic-bezier(0.2, 1.7, 0.36, 1);
}

@keyframes tile-settle {
  0% {
    transform: scale(1);
  }
  40% {
    transform: scale(1.02);
  }
  100% {
    transform: scale(1);
  }
}

@keyframes tile-heart-pop {
  0% {
    transform: scale(1);
  }
  42% {
    transform: scale(1.5) rotate(-8deg);
  }
  68% {
    transform: scale(0.85) rotate(5deg);
  }
  100% {
    transform: scale(1) rotate(0deg);
  }
}

@media (prefers-reduced-motion: reduce) {
  .tile-settle,
  .tile-like--pop .tile-like-heart {
    animation: none;
  }

  .tile-action,
  .tile-action:hover,
  .tile-action:active {
    transition: none;
    transform: none;
  }
}
</style>

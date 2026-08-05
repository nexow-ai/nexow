<script setup lang="ts">
// Instagram-Explore-style mosaic over the Discover feed: a dense grid mixing
// photos, videos, widgets and text posts, with a large feature tile woven in
// every few rows. Tiles are user-resizable: a corner grip drags a tile between
// 1×1 and 3×3 spans (live reflow while dragging, committed to a local per-post
// store on release), and TAPS through small → medium → large for tiles sitting
// against the panel edge, where there is no room to drag. The hover overlay carries live quick
// actions — like, react, comment. Clicking a tile opens the FULL POST in a
// big modal over the grid (media carousel, live widget, reactions, comments);
// cmd/middle-click still opens the permalink. The grid pages through the feed
// via a bottom sentinel.
// Layout note: rows come from grid-auto-rows in container-query units (one row
// = one column track), so any span combination keeps tile edges aligned.
import { notify } from '~/utils/notify'
import { publicPostPath } from '~/utils/community/postUrl'
import { linkArtifactDomain, parsePostLinkArtifact } from '~/utils/community/postLink'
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

/** Id of the post open in the big modal; null = closed. Exposed as a model so
 *  the parent can mirror it into the URL (?post=<id> deep links). */
const focused = defineModel<string | null>('focused', { default: null })

const { t } = useI18n({ useScope: 'global' })
const { isPhone } = usePhoneLayout()
const interactions = inject(PROFILE_POST_INTERACTIONS_KEY, null)
const { spanFor, setSpan } = useExploreTileSpans()

/** Grid = the resizable mosaic; reels = the one-post-at-a-time swipe viewer
 *  (ExploreReelsView), best for phones but available anywhere. Purely a local
 *  view toggle — both modes browse the same `items` window. */
const mode = ref<'grid' | 'reels'>('grid')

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
  if (likePopTimer) clearTimeout(likePopTimer)
  resize.dispose()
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

function openPost(item: CommunityFeedItem) {
  if (isPhone.value) {
    void navigateTo({ path: publicPostPath(item.id), query: { from: 'discover' } })
    return
  }
  focused.value = item.id
}

watch(focused, (id) => {
  if (!id || !isPhone.value) return
  focused.value = null
  void navigateTo({ path: publicPostPath(id), query: { from: 'discover' } })
})

// The post open in the modal. A deep-linked `focused` id simply waits until
// the feed window contains it (the modal opens once it loads).
const focusedItem = computed(() =>
  focused.value ? props.items.find((item) => item.id === focused.value) ?? null : null
)

function cover(item: CommunityFeedItem): ProfileFeedMedia | null {
  return item.media[0] ?? null
}

// --- Tile resize: live span preview while dragging (the dense grid reflows in
// place), committed to the local per-post span store on release. Indexes feed
// the feature-tile default, so the shared drag state is wired per render pass
// through `indexOf`. -----------------------------------------------------------

const indexById = computed(() => new Map(props.items.map((item, index) => [item.id, index])))

const resize = useTileResize({
  spanOf: (id) => spanFor(id, indexById.value.get(id) ?? 0),
  commit: (id, span) => setSpan(id, span),
  tileSelector: 'a'
})
const { resizing, justResized } = resize

function tileSpan(item: CommunityFeedItem): TileSpan {
  return resize.spanFor(item.id)
}

function isLarge(item: CommunityFeedItem): boolean {
  const span = tileSpan(item)
  return span.x >= 2 && span.y >= 2
}

const COL_SPAN = { 1: '', 2: 'col-span-2', 3: 'col-span-3' } as const
const ROW_SPAN = { 1: '', 2: 'row-span-2', 3: 'row-span-3' } as const

function tileClass(item: CommunityFeedItem): string[] {
  const span = tileSpan(item)
  return [
    COL_SPAN[span.x],
    ROW_SPAN[span.y],
    resizing.value?.id === item.id ? 'tile-resizing' : '',
    justResized.value === item.id ? 'tile-settle' : ''
  ]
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

/** Link posts: the unfurled preview snapshot, so the tile shows the page's
 *  thumbnail + title instead of a raw URL quote. */
function linkTile(item: CommunityFeedItem) {
  return item.kind === 'link' ? parsePostLinkArtifact(item.artifact) : null
}
</script>

<template>
  <div class="relative h-full">
    <!-- Mosaic -->
    <div v-if="mode === 'grid'" class="explore-scroller h-full overflow-y-auto" data-explore-scroller>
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
            :class="tileClass(item)"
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

            <!-- Link tile: the unfurled page as the visual — thumbnail cover with a
                 title banner, or a card-styled tile when the page had no image. -->
            <template v-else-if="linkTile(item)">
              <div v-if="linkTile(item)!.thumbnailUrl" class="relative h-full w-full">
                <img
                  :src="linkTile(item)!.thumbnailUrl"
                  :alt="linkTile(item)!.title ?? ''"
                  class="h-full w-full object-cover transition-transform duration-300 group-hover:scale-[1.03]"
                  loading="lazy"
                  referrerpolicy="no-referrer"
                >
                <div class="absolute inset-x-0 bottom-0 flex items-center gap-1 bg-gradient-to-t from-black/60 via-black/30 to-transparent px-2 pb-1.5 pt-5">
                  <CommunityLinkProviderLogo
                    :provider="linkTile(item)!.provider"
                    :icon-url="linkTile(item)!.iconUrl"
                    size="xs"
                    tone="light"
                    class="drop-shadow"
                  />
                  <p class="truncate text-[10px] font-medium text-white drop-shadow">
                    {{ linkTile(item)!.title || linkArtifactDomain(linkTile(item)!) }}
                  </p>
                </div>
              </div>
              <div
                v-else
                class="flex h-full w-full flex-col bg-gradient-to-br from-primary/12 via-elevated/50 to-elevated/80"
                :class="isLarge(item) ? 'p-5' : 'p-3'"
              >
                <CommunityLinkProviderLogo
                  :provider="linkTile(item)!.provider"
                  :icon-url="linkTile(item)!.iconUrl"
                  :size="isLarge(item) ? 'lg' : 'sm'"
                  class="mb-1.5 text-primary/60"
                />
                <p
                  class="min-h-0 flex-1 overflow-hidden break-all font-medium text-highlighted"
                  :class="isLarge(item) ? 'text-lg leading-7' : 'text-[13px] leading-5'"
                >{{ linkTile(item)!.title || linkTile(item)!.url }}</p>
                <p class="truncate text-[10px] font-medium text-muted">{{ linkTile(item)!.siteName || linkArtifactDomain(linkTile(item)!) }}</p>
              </div>
            </template>

            <!-- Text tile: quote card -->
            <div
              v-else
              class="flex h-full w-full flex-col bg-gradient-to-br from-primary/12 via-elevated/50 to-elevated/80"
              :class="isLarge(item) ? 'p-5' : 'p-3'"
            >
              <UIcon
                name="i-lucide-quote"
                class="mb-1.5 shrink-0 text-primary/60"
                :class="isLarge(item) ? 'size-5' : 'size-3.5'"
              />
              <p
                class="min-h-0 flex-1 overflow-hidden font-medium text-highlighted"
                :class="isLarge(item) ? 'text-lg leading-7' : 'text-[13px] leading-5'"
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

            <!-- Sizing grip: drag to snap the tile anywhere between 1×1 and 3×3,
                 tap to cycle small → medium → large, arrow keys to nudge an axis
                 (the only options that work for a tile against the panel edge). -->
            <CommunityTileResizeGrip
              class="absolute bottom-1 right-1 z-10 opacity-80 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100"
              @resize-start="resize.start(item.id, $event)"
              @resize="resize.move($event)"
              @resize-end="resize.end(item.id, $event)"
              @tap="resize.cycle(item.id)"
              @step="resize.step(item.id, $event)"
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

    <!-- Reels: the same feed window, one post per screen. -->
    <CommunityExploreReelsView
      v-else
      :items="items"
      :loading="loading"
      :loading-more="loadingMore"
      :done="done"
      :empty-text="emptyText"
      @load-more="emit('load-more')"
      @follow="emit('follow', $event)"
      @open-post="openPost"
      @close="mode = 'grid'"
    />

    <button
      v-if="mode === 'grid' && items.length"
      type="button"
      class="absolute right-2 top-2 z-20 flex h-8 items-center gap-1.5 rounded-full bg-black/45 px-3 text-xs font-medium text-white backdrop-blur-sm transition-colors hover:bg-black/60"
      :aria-label="t('community.explore.reelsMode')"
      @click="mode = 'reels'"
    >
      <UIcon name="i-lucide-video" class="size-3.5" />
      <span>{{ t('community.explore.reelsMode') }}</span>
    </button>
  </div>

  <!-- Desktop: the clicked post IS the modal — full interactive card, wide
       viewport, minimal chrome. Mobile opens the permalink instead (see openPost). -->
  <UiModal
    v-if="!isPhone"
    :open="!!focusedItem"
    :ui="{
      content: 'max-w-[min(96vw,64rem)] w-full p-0 gap-0 overflow-hidden sm:max-w-[min(96vw,64rem)]',
      body: 'p-0 overflow-y-auto max-h-[min(92vh,920px)]'
    }"
    @update:open="(value: boolean) => { if (!value) focused = null }"
  >
    <template #body>
      <CommunityPostCard
        v-if="focusedItem"
        :key="focusedItem.id"
        :post="focusedItem"
        :author-name="authorName(focusedItem)"
        :author-username="focusedItem.author_username"
        :author-avatar="focusedItem.author_avatar_url"
        :author-country-code="focusedItem.author_country_code"
        :author-accent-color="focusedItem.author_accent_color"
        :author-profile-theme="focusedItem.author_profile_theme"
        variant="card"
        time-format="relative"
        interactive
        show-follow
        :following="focusedItem.following_author"
        class="rounded-none border-0 shadow-none"
        @follow="emit('follow', focusedItem)"
      />
    </template>
  </UiModal>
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

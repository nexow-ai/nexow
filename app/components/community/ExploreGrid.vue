<script setup lang="ts">
// Instagram-Explore-style mosaic over the Discover feed: a dense grid mixing
// photos, videos, widgets and text posts, with mixed square/rectangle feature
// tiles woven in. Tiles are user-resizable: a corner grip drags a tile between
// 1×1 and 3×3 spans (live reflow while dragging, committed to a local per-post
// store on release), and TAPS through the mixed size ladder for tiles sitting
// against the panel edge, where there is no room to drag. The hover overlay carries live quick
// actions — like, react, comment. Clicking a tile opens the FULL POST in a
// big modal over the grid (media carousel, live widget, reactions, comments);
// marketplace-backed widget/screen/workspace posts open the listing page instead
// so they match the catalogue. Cmd/middle-click still opens the permalink. The
// grid pages through the feed via a bottom sentinel.
// Layout note: rows come from grid-auto-rows in container-query units (one row
// = one column track), so any span combination keeps tile edges aligned.
import { notify } from '~/utils/notify'
import { publicPostPath } from '~/utils/community/postUrl'
import { postListingAssetId } from '~/utils/community/postAssetId'
import { linkArtifactDomain, parsePostLinkArtifact } from '~/utils/community/postLink'
import type { TileSpan } from '~/utils/community/tileSpan'
import { quoteDisplay, quoteMaxChars } from '~/utils/community/contentKindFilter'
import { getVenue } from '~/connections/connectionCatalog'
import { compactCount } from '~/marketplace/cardStats'
import { PROFILE_POST_INTERACTIONS_KEY, PROFILE_REACTION_EMOJIS } from '~/composables/account/useProfilePostInteractions'
import type { CommunityFeedItem, ProfileFeedMedia } from '~/types/profileFeed'

const props = defineProps<{
  items: CommunityFeedItem[]
  loading: boolean
  loadingMore: boolean
  done: boolean
  emptyText: string
  /** When set, the empty state offers this as a call to action (see `empty-action`). */
  emptyActionLabel?: string
}>()

const emit = defineEmits<{
  (e: 'load-more'): void
  (e: 'follow', post: CommunityFeedItem): void
  (e: 'empty-action'): void
}>()

/** Id of the post open in the big modal; null = closed. Exposed as a model so
 *  the parent can mirror it into the URL (?post=<id> deep links). */
const focused = defineModel<string | null>('focused', { default: null })

const { t } = useI18n({ useScope: 'global' })
const { isPhone } = usePhoneLayout()
const { openMarketItem } = useMarketplacePanel()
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
  // Same modal the Marketplace catalogue opens — taller live preview, install/
  // buy, room, activity. Legacy shares without a listing stay on the post modal.
  const listingId = postListingAssetId(item)
  if (listingId) {
    openMarketItem(listingId)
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

// Deep links (`?post=<id>`) set `focused` before we know whether the post is a
// marketplace listing. Once the feed row lands, hand listings to AssetPage.
watch(focusedItem, (item) => {
  if (!item || isPhone.value) return
  const listingId = postListingAssetId(item)
  if (!listingId) return
  focused.value = null
  openMarketItem(listingId)
})

function cover(item: CommunityFeedItem): ProfileFeedMedia | null {
  return item.media[0] ?? null
}

// A widget post of the viewer's OWN that predates thumbnail capture: this tile is
// the only place a picture for it can still be taken (rendering a widget needs a
// browser). Everyone else's posts, and any post that already has a picture, pass
// null — the preview then does nothing.
const { userId } = useAuth()
function backfillIdFor(item: CommunityFeedItem): string | null {
  if (item.artifact?.thumbnail || !userId.value) return null
  return item.profile_id === userId.value ? item.id : null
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

/** Quote-style text tile: length drives type size; overflow ends in … */
function textQuote(item: CommunityFeedItem) {
  return quoteDisplay(item.body, quoteMaxChars(tileSpan(item)))
}

// --- Widget connector badge: the live preview is only "live" for viewers who
// have the widget's data connectors connected — surface that dependency on the
// tile so the reader knows before clicking. ---------------------------------

/** First connector's catalog name (+N when the widget needs more). */
function connectorBadge(connectors: string[]): string {
  const name = getVenue(connectors[0]!)?.name ?? connectors[0]!
  return connectors.length > 1 ? `${name} +${connectors.length - 1}` : name
}

function connectorTooltip(connectors: string[]): string {
  return t('community.artifact.requiresLive', {
    names: connectors.map((id) => getVenue(id)?.name ?? id).join(', ')
  })
}

/** Link posts: the unfurled preview snapshot, so the tile shows the page's
 *  thumbnail + title instead of a raw URL quote. */
function linkTile(item: CommunityFeedItem) {
  return item.kind === 'link' ? parsePostLinkArtifact(item.artifact) : null
}
</script>

<template>
  <!-- Mosaic -->
  <div class="explore-scroller h-full overflow-y-auto" data-explore-scroller>
    <div v-if="loading && !items.length" class="explore-cols grid gap-0.5 p-0.5">
      <USkeleton v-for="n in 9" :key="n" class="aspect-square w-full rounded-none" />
    </div>

    <div v-else-if="!items.length" class="flex flex-col items-center justify-center gap-2 p-8 text-center">
      <UIcon name="i-lucide-layout-grid" class="size-8 text-dimmed" />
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
      <div class="explore-grid explore-cols grid gap-0.5 p-0.5 [grid-auto-flow:dense]">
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

          <!-- Widget tile: the author's captured screenshot wins when there is
               one — cheap to draw across a whole mosaic. Posts from before capture
               existed (or whose capture never landed) fall back to the widget
               itself, running non-interactively, so the tile always shows real
               content rather than a placeholder. -->
          <div
            v-else-if="item.kind === 'widget' && item.artifact"
            class="relative flex h-full w-full items-center justify-center bg-gradient-to-br from-primary/12 via-elevated/50 to-elevated/80"
          >
            <img
              v-if="item.artifact.thumbnail"
              :src="item.artifact.thumbnail"
              :alt="item.artifact.title"
              class="h-full w-full object-cover"
              loading="lazy"
            >
            <CommunityWidgetPreview
              v-else
              :post-id="item.id"
              :artifact="item.artifact"
              :backfill-post-id="backfillIdFor(item)"
              compact
              class="pointer-events-none h-full w-full"
            />
            <!-- Same affordance as video tiles: clicking runs the widget live. -->
            <UIcon
              name="i-lucide-play"
              class="absolute right-1.5 top-1.5 size-3.5 text-white drop-shadow"
            />
            <div class="absolute inset-x-0 bottom-0 flex items-center gap-1 bg-gradient-to-t from-black/60 via-black/30 to-transparent px-2 pb-1.5 pt-5">
              <UIcon name="i-lucide-box" class="size-3 shrink-0 text-white drop-shadow" />
              <p class="truncate text-[10px] font-medium text-white drop-shadow">{{ item.artifact.title }}</p>
              <div class="ml-auto flex shrink-0 items-center gap-1.5">
                <UTooltip
                  v-if="item.artifact.connectors?.length"
                  :text="connectorTooltip(item.artifact.connectors)"
                >
                  <span class="flex items-center gap-0.5 text-[10px] font-medium text-white/80 drop-shadow">
                    <UIcon name="i-lucide-plug" class="size-3" />
                    <span>{{ connectorBadge(item.artifact.connectors) }}</span>
                  </span>
                </UTooltip>
                <p v-if="item.install_count" class="text-[10px] tabular-nums text-white/80 drop-shadow">
                  {{ t('community.artifact.installs', { n: item.install_count }) }}
                </p>
              </div>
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

          <!-- Text tile: quote-style "text image" — shorter copy, bigger type. -->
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
              :class="textQuote(item).fontClass"
            >{{ textQuote(item).text }}</p>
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
              <span
                class="flex items-center gap-1 px-1 text-xs font-semibold text-white"
                :aria-label="t('community.stats.views', { n: compactCount(item.view_count) }, item.view_count)"
              >
                <UIcon name="i-lucide-eye" class="size-3.5" />
                <span class="tabular-nums">{{ compactCount(item.view_count) }}</span>
              </span>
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
                    <span class="mx-0.5 h-6 w-px bg-default" aria-hidden="true" />
                    <AccountMessagesEmojiPicker
                      :stickers="false"
                      side="top"
                      align="end"
                      @select="(value: string) => { onTileReaction(item, value); reactionPickerFor = null }"
                    >
                      <button
                        type="button"
                        class="flex size-8 items-center justify-center rounded-md text-muted transition-colors hover:bg-elevated hover:text-highlighted"
                        :aria-label="t('account.profile.reactMore')"
                      >
                        <UIcon name="i-lucide-plus" class="size-4" />
                      </button>
                    </AccountMessagesEmojiPicker>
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
              <span
                class="flex items-center gap-1 text-xs font-semibold text-white"
                :aria-label="t('community.stats.views', { n: compactCount(item.view_count) }, item.view_count)"
              >
                <UIcon name="i-lucide-eye" class="size-3.5" />
                <span class="tabular-nums">{{ compactCount(item.view_count) }}</span>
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

  <!-- Desktop: asset-first modal — widget/media fills the stage. Mobile opens
       the permalink instead (see openPost). -->
  <CommunityPostAssetModal
    v-if="!isPhone"
    :open="!!focusedItem"
    :post="focusedItem"
    :author-name="focusedItem ? authorName(focusedItem) : ''"
    :author-username="focusedItem?.author_username"
    :author-avatar="focusedItem?.author_avatar_url"
    :author-country-code="focusedItem?.author_country_code"
    :author-accent-color="focusedItem?.author_accent_color"
    :author-profile-theme="focusedItem?.author_profile_theme"
    show-follow
    :following="focusedItem?.following_author ?? false"
    @update:open="(value: boolean) => { if (!value) focused = null }"
    @follow="focusedItem && emit('follow', focusedItem)"
  />
</template>

<style scoped>
.explore-scroller {
  container-type: inline-size;
}

/* Column count tracks the scroller (panel strip vs expanded sheet). A 1×1
   tile stays square: one row = one column track after padding + (n-1) gaps. */
.explore-cols {
  --explore-cols: 3;
  grid-template-columns: repeat(var(--explore-cols), minmax(0, 1fr));
}

.explore-grid {
  grid-auto-rows: calc((100cqw - 0.25rem - (var(--explore-cols) - 1) * 0.125rem) / var(--explore-cols));
}

@container (min-width: 28rem) {
  .explore-cols { --explore-cols: 4; }
}

@container (min-width: 40rem) {
  .explore-cols { --explore-cols: 5; }
}

@container (min-width: 56rem) {
  .explore-cols { --explore-cols: 6; }
}

@container (min-width: 72rem) {
  .explore-cols { --explore-cols: 7; }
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
  background-color: color-mix(in oklch, var(--ui-color-neutral-400) 22%, transparent);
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

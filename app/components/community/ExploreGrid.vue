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
//
// Live: every tile carries a ReactionBurst (listening only while on screen), so a
// reaction anywhere floats up on the tile everyone else is looking at; tiles that
// just arrived from the "new posts" pill scale in with a glow; trending posts wear
// a flame. Full-width bands (trending on top, people to follow after the first
// dozen tiles) come in through slots.
import { notify } from '~/utils/notify'
import { publicPostPath } from '~/utils/community/postUrl'
import { postListingAssetId } from '~/utils/community/postAssetId'
import { linkArtifactDomain, parsePostLinkArtifact } from '~/utils/community/postLink'
import type { TileSpan } from '~/utils/community/tileSpan'
import { quoteDisplay, quoteMaxChars } from '~/utils/community/contentKindFilter'
import { getVenue } from '~/connections/connectionCatalog'
import { compactCount } from '~/marketplace/cardStats'
import { PROFILE_POST_INTERACTIONS_KEY } from '~/composables/account/useProfilePostInteractions'
import { useCommunityLive } from '~/composables/community/useCommunityLive'
import { useCommunityTrending } from '~/composables/community/useCommunityTrending'
import { textTileBackground } from '~/utils/community/postVisual'
import type { CommunityFeedItem, ProfileFeedMedia } from '~/types/profileFeed'

const props = withDefaults(defineProps<{
  items: CommunityFeedItem[]
  loading: boolean
  loadingMore: boolean
  done: boolean
  emptyText: string
  /** When set, the empty state offers this as a call to action (see `empty-action`). */
  emptyActionLabel?: string
  /** Posts that just arrived live — their tiles scale in with a glow. */
  freshIds?: ReadonlySet<string> | null
  /** The `band` slot renders as a full-width row after this many tiles. */
  bandAfter?: number
}>(), {
  emptyActionLabel: undefined,
  freshIds: null,
  bandAfter: 12
})

const slots = useSlots()
const live = useCommunityLive()
const { posts: trendingPosts } = useCommunityTrending()
const trendingIds = computed(() => new Set(trendingPosts.value.slice(0, 10).map((p) => p.id)))

/** The grid splits around the full-width band so dense packing never pulls a tile
 *  across it (a band in the same grid would also be held to one row's height). */
const segments = computed(() => {
  const at = props.bandAfter
  if (!slots.band || props.items.length <= at) return [{ key: 'all', items: props.items }]
  return [
    { key: 'head', items: props.items.slice(0, at) },
    { key: 'band', items: [] as CommunityFeedItem[] },
    { key: 'tail', items: props.items.slice(at) }
  ]
})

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

/** Big enough (2 tracks on either axis) for always-on meta and the full overlay. */
function isRoomy(item: CommunityFeedItem): boolean {
  const span = tileSpan(item)
  return span.x >= 2 || span.y >= 2
}

/** The most-used reaction on a post (from the live store when it has the post). */
function topEmoji(item: CommunityFeedItem): string | null {
  const top = interactions?.topReactions(item.id)[0]
  return top?.emoji ?? null
}

// --- Video tiles: a real first frame, a muted preview on hover, and the duration.
const durations = ref(new Map<string, number>())

function videoSrc(url: string): string {
  return url.includes('#') ? url : `${url}#t=0.1`
}

function onVideoMeta(item: CommunityFeedItem, event: Event) {
  const video = event.target as HTMLVideoElement
  if (!Number.isFinite(video.duration) || video.duration <= 0) return
  durations.value = new Map(durations.value).set(item.id, video.duration)
}

function formatDuration(seconds: number): string {
  const s = Math.round(seconds)
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`
}

function previewVideo(event: MouseEvent, play: boolean) {
  const video = (event.currentTarget as HTMLElement).querySelector('video')
  if (!video) return
  if (play) {
    if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return
    video.muted = true
    void video.play().catch(() => {})
  } else {
    video.pause()
  }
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
  live.burst(item.id, 'like', '❤️', 'center')
  likePop.value = item.id
  if (likePopTimer) clearTimeout(likePopTimer)
  likePopTimer = setTimeout(() => {
    likePop.value = null
    likePopTimer = null
  }, 450)
}

async function onTileReaction(item: CommunityFeedItem, emoji: string) {
  if (!interactions) return
  const had = interactions.hasViewerReaction(item.id, emoji)
  const { error } = await interactions.toggleReaction(item.id, emoji)
  if (error && error !== 'notSignedIn') {
    notify({ level: 'error', title: t('account.profile.reactFailed') })
    return
  }
  if (!error && !had) live.burst(item.id, 'react', emoji, 'center')
}

function authorName(item: CommunityFeedItem): string {
  return item.author_display_name || item.author_username || t('community.post.unnamed')
}

function excerpt(body: string | null): string {
  return (body ?? '').replace(/\s+/g, ' ').trim()
}

/** Quote-style text tile: length drives type size; overflow ends in … */
function textQuote(item: CommunityFeedItem) {
  const span = tileSpan(item)
  return quoteDisplay(item.body, quoteMaxChars(span), span.x * span.y)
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
  <div class="explore-scroller h-full overflow-y-auto overscroll-contain" data-explore-scroller>
    <slot name="top" />

    <div v-if="loading && !items.length" class="explore-cols grid gap-1 p-1">
      <USkeleton
        v-for="n in 9"
        :key="n"
        class="tile-ghost aspect-square w-full rounded-xl"
        :style="{ animationDelay: `${(n % 3) * 120 + Math.floor(n / 3) * 80}ms` }"
      />
    </div>

    <div v-else-if="!items.length" class="flex flex-col items-center justify-center gap-2 px-8 py-12 text-center">
      <span class="flex size-14 items-center justify-center rounded-2xl bg-gradient-to-br from-primary/20 to-primary/5 text-primary">
        <UIcon name="i-lucide-layout-grid" class="size-7" />
      </span>
      <p class="max-w-64 text-sm text-muted">{{ emptyText }}</p>
      <UButton
        v-if="emptyActionLabel"
        icon="i-lucide-user-search"
        color="primary"
        variant="soft"
        size="xs"
        class="mt-1 rounded-full"
        @click="emit('empty-action')"
      >
        {{ emptyActionLabel }}
      </UButton>
    </div>

    <template v-else>
      <template v-for="segment in segments" :key="segment.key">
        <div v-if="segment.key === 'band'" class="py-2">
          <slot name="band" />
        </div>
        <div v-else class="explore-grid explore-cols grid gap-1 px-1 [grid-auto-flow:dense]" :class="segment.key === 'tail' ? 'pb-1' : 'py-1'">
          <a
            v-for="(item, index) in segment.items"
            :key="item.id"
            :href="publicPostPath(item.id)"
            class="explore-tile group relative block overflow-hidden rounded-xl bg-elevated/40 ring-1 ring-inset ring-black/5"
            :class="[tileClass(item), freshIds?.has(item.id) ? 'tile-fresh' : '']"
            :style="{ '--d': `${Math.min(index, 11) * 35}ms` }"
            @click="onTileClick($event, item)"
            @mouseenter="cover(item)?.media_type === 'video' && previewVideo($event, true)"
            @mouseleave="cover(item)?.media_type === 'video' && previewVideo($event, false)"
          >
            <!-- Photo / video cover -->
            <template v-if="cover(item)">
              <img
                v-if="cover(item)!.media_type === 'image'"
                :src="cover(item)!.url"
                :alt="excerpt(item.body) || authorName(item)"
                class="h-full w-full object-cover transition-transform duration-500 ease-out group-hover:scale-[1.04] motion-reduce:transition-none"
                loading="lazy"
                decoding="async"
              >
              <video
                v-else
                :src="videoSrc(cover(item)!.url)"
                class="h-full w-full bg-black object-cover"
                muted
                loop
                playsinline
                preload="metadata"
                @loadedmetadata="onVideoMeta(item, $event)"
              />
              <span
                v-if="cover(item)!.media_type === 'video'"
                class="absolute right-1.5 top-1.5 flex items-center gap-0.5 rounded-full bg-black/50 px-1.5 py-0.5 text-[10px] font-semibold text-white backdrop-blur-sm"
              >
                <UIcon name="i-lucide-play" class="size-2.5" />
                <span v-if="durations.get(item.id)" class="tabular-nums">{{ formatDuration(durations.get(item.id)!) }}</span>
              </span>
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
              class="relative flex h-full w-full items-center justify-center"
              :style="item.artifact.thumbnail ? undefined : { background: textTileBackground(item.id, item.author_accent_color) }"
            >
              <img
                v-if="item.artifact.thumbnail"
                :src="item.artifact.thumbnail"
                :alt="item.artifact.title"
                class="h-full w-full object-cover transition-transform duration-500 ease-out group-hover:scale-[1.04] motion-reduce:transition-none"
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
              <span class="absolute right-1.5 top-1.5 flex size-5 items-center justify-center rounded-full bg-black/45 text-white backdrop-blur-sm">
                <UIcon name="i-lucide-box" class="size-3" />
              </span>
              <div class="absolute inset-x-0 bottom-0 flex items-center gap-1 bg-gradient-to-t from-black/70 via-black/30 to-transparent px-2 pb-1.5 pt-6">
                <p class="truncate text-[11px] font-semibold text-white drop-shadow">{{ item.artifact.title }}</p>
                <div class="ml-auto flex shrink-0 items-center gap-1.5">
                  <UTooltip
                    v-if="item.artifact.connectors?.length && isRoomy(item)"
                    :text="connectorTooltip(item.artifact.connectors)"
                  >
                    <span class="flex items-center gap-0.5 text-[10px] font-medium text-white/80 drop-shadow">
                      <UIcon name="i-lucide-plug" class="size-3" />
                      <span>{{ connectorBadge(item.artifact.connectors) }}</span>
                    </span>
                  </UTooltip>
                  <p v-if="item.install_count && isRoomy(item)" class="text-[10px] tabular-nums text-white/80 drop-shadow">
                    {{ t('community.artifact.installs', { n: item.install_count }) }}
                  </p>
                </div>
              </div>
            </div>

            <!-- Link tile: the unfurled page as the visual — thumbnail cover with a
                 title banner, or a palette card when the page had no image. -->
            <template v-else-if="linkTile(item)">
              <div v-if="linkTile(item)!.thumbnailUrl" class="relative h-full w-full">
                <img
                  :src="linkTile(item)!.thumbnailUrl"
                  :alt="linkTile(item)!.title ?? ''"
                  class="h-full w-full object-cover transition-transform duration-500 ease-out group-hover:scale-[1.04] motion-reduce:transition-none"
                  loading="lazy"
                  referrerpolicy="no-referrer"
                >
                <div class="absolute inset-x-0 bottom-0 flex items-center gap-1 bg-gradient-to-t from-black/70 via-black/30 to-transparent px-2 pb-1.5 pt-6">
                  <CommunityLinkProviderLogo
                    :provider="linkTile(item)!.provider"
                    :icon-url="linkTile(item)!.iconUrl"
                    size="xs"
                    tone="light"
                    class="drop-shadow"
                  />
                  <p class="truncate text-[11px] font-semibold text-white drop-shadow">
                    {{ linkTile(item)!.title || linkArtifactDomain(linkTile(item)!) }}
                  </p>
                </div>
              </div>
              <div
                v-else
                class="flex h-full w-full flex-col text-white"
                :class="isLarge(item) ? 'p-5' : 'p-3'"
                :style="{ background: textTileBackground(item.id, item.author_accent_color) }"
              >
                <CommunityLinkProviderLogo
                  :provider="linkTile(item)!.provider"
                  :icon-url="linkTile(item)!.iconUrl"
                  :size="isLarge(item) ? 'lg' : 'sm'"
                  tone="light"
                  class="mb-1.5"
                />
                <p
                  class="min-h-0 flex-1 overflow-hidden break-all font-semibold drop-shadow-sm"
                  :class="isLarge(item) ? 'text-lg leading-7' : 'text-[13px] leading-5'"
                >{{ linkTile(item)!.title || linkTile(item)!.url }}</p>
                <p class="truncate text-[10px] font-medium text-white/75">{{ linkTile(item)!.siteName || linkArtifactDomain(linkTile(item)!) }}</p>
              </div>
            </template>

            <!-- Text tile: a quote on its own colour — shorter copy, bigger type. -->
            <div
              v-else
              class="flex h-full w-full flex-col text-white"
              :class="isLarge(item) ? 'p-5' : 'p-3'"
              :style="{ background: textTileBackground(item.id, item.author_accent_color) }"
            >
              <UIcon
                name="i-lucide-quote"
                class="mb-1.5 shrink-0 text-white/60"
                :class="isLarge(item) ? 'size-5' : 'size-3.5'"
              />
              <p
                class="min-h-0 flex-1 overflow-hidden font-semibold drop-shadow-sm"
                :class="textQuote(item).fontClass"
              >{{ textQuote(item).text }}</p>
              <div class="mt-2 flex min-w-0 items-center gap-1.5">
                <UAvatar
                  :src="item.author_avatar_url ?? undefined"
                  :alt="authorName(item)"
                  size="3xs"
                  class="ring-1 ring-white/40"
                />
                <p class="truncate text-[10px] font-medium text-white/85">{{ authorName(item) }}</p>
              </div>
            </div>

            <!-- Always-on badges: trending flame + (roomy tiles) the post's pulse. -->
            <span
              v-if="trendingIds.has(item.id) || (isRoomy(item) && (item.like_count || topEmoji(item)))"
              class="pointer-events-none absolute left-1.5 top-1.5 flex items-center gap-1 rounded-full bg-black/45 px-1.5 py-0.5 text-[10px] font-semibold text-white backdrop-blur-sm"
            >
              <span v-if="trendingIds.has(item.id)" aria-hidden="true">🔥</span>
              <template v-if="isRoomy(item)">
                <span v-if="topEmoji(item)">{{ topEmoji(item) }}</span>
                <span v-if="item.like_count" class="inline-flex items-center gap-0.5">
                  <UIcon name="i-lucide-heart" class="size-2.5" />
                  <CommunityAnimatedCount :value="item.like_count" />
                </span>
              </template>
            </span>

            <!-- Hover/focus overlay: live quick actions. A 1×1 tile gets the heart
                 (hover it for the reaction tray) and comments; roomier tiles add
                 views and the react button. Nothing is clipped at ~120px. -->
            <div
              class="absolute inset-0 flex items-center justify-center gap-1 bg-gradient-to-t from-black/60 via-black/35 to-black/20 opacity-0 transition-opacity duration-150 group-hover:opacity-100 group-focus-within:opacity-100"
              :class="resizing?.id === item.id ? '!opacity-0' : ''"
            >
              <template v-if="interactions">
                <CommunityQuickReactTray
                  :post-id="item.id"
                  tone="dark"
                  align="center"
                  @select="(emoji: string) => onTileReaction(item, emoji)"
                >
                  <button
                    type="button"
                    class="tile-action tile-like flex items-center gap-1 rounded-full px-2 py-1.5 text-xs font-semibold text-white"
                    :class="{ 'is-liked': interactions.isLiked(item.id), 'tile-like--pop': likePop === item.id }"
                    :aria-label="interactions.isLiked(item.id) ? t('community.actions.unlike') : t('community.actions.like')"
                    @click.stop.prevent="onTileLike(item)"
                  >
                    <UIcon name="i-lucide-heart" class="tile-like-heart size-4" />
                    <CommunityAnimatedCount :value="item.like_count" />
                  </button>
                </CommunityQuickReactTray>
                <button
                  type="button"
                  class="tile-action flex items-center gap-1 rounded-full px-2 py-1.5 text-xs font-semibold text-white"
                  :aria-label="t('account.profile.comment')"
                  @click.stop.prevent="openPost(item)"
                >
                  <UIcon name="i-lucide-message-circle" class="size-4" />
                  <CommunityAnimatedCount :value="item.comment_count" />
                </button>
                <span
                  v-if="isRoomy(item)"
                  class="flex items-center gap-1 px-1 text-xs font-semibold text-white"
                  :aria-label="t('community.stats.views', { n: compactCount(item.view_count) }, item.view_count)"
                >
                  <UIcon name="i-lucide-eye" class="size-4" />
                  <span class="tabular-nums">{{ compactCount(item.view_count) }}</span>
                </span>
                <UPopover
                  v-if="isRoomy(item)"
                  :open="reactionPickerFor === item.id"
                  :content="{ side: 'top', align: 'center' }"
                  :ui="{ content: 'rounded-full' }"
                  @update:open="reactionPickerFor = $event ? item.id : null"
                >
                  <button
                    type="button"
                    class="tile-action flex items-center rounded-full px-2 py-1.5 text-xs font-semibold text-white"
                    :aria-label="t('account.profile.react')"
                    @click.stop.prevent
                  >
                    <UIcon name="i-lucide-smile-plus" class="size-4" />
                  </button>
                  <template #content>
                    <CommunityReactionTray
                      :post-id="item.id"
                      @select="(emoji: string) => { onTileReaction(item, emoji); reactionPickerFor = null }"
                    />
                  </template>
                </UPopover>
              </template>
              <template v-else>
                <span class="flex items-center gap-1 text-xs font-semibold text-white">
                  <UIcon name="i-lucide-heart" class="size-4" />
                  <span class="tabular-nums">{{ item.like_count }}</span>
                </span>
                <span class="flex items-center gap-1 text-xs font-semibold text-white">
                  <UIcon name="i-lucide-message-circle" class="size-4" />
                  <span class="tabular-nums">{{ item.comment_count }}</span>
                </span>
                <span
                  class="flex items-center gap-1 text-xs font-semibold text-white"
                  :aria-label="t('community.stats.views', { n: compactCount(item.view_count) }, item.view_count)"
                >
                  <UIcon name="i-lucide-eye" class="size-4" />
                  <span class="tabular-nums">{{ compactCount(item.view_count) }}</span>
                </span>
              </template>
            </div>

            <!-- Live reactions from everyone looking at this post. -->
            <CommunityReactionBurst :post-id="item.id" origin="center" scale="sm" :show-comments="false" />

            <!-- Sizing grip: drag to snap the tile anywhere between 1×1 and 3×3,
                 tap to cycle small → medium → large, arrow keys to nudge an axis
                 (the only options that work for a tile against the panel edge).
                 Shown on hover/focus only — a grip on every tile was clutter. -->
            <CommunityTileResizeGrip
              class="absolute bottom-1 right-1 z-20 opacity-0 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100 focus-visible:opacity-100"
              @resize-start="resize.start(item.id, $event)"
              @resize="resize.move($event)"
              @resize-end="resize.end(item.id, $event)"
              @tap="resize.cycle(item.id)"
              @step="resize.step(item.id, $event)"
            />
          </a>
        </div>
      </template>

      <div ref="sentinel" class="h-px" />
      <div v-if="loadingMore" class="flex justify-center py-4">
        <UIcon name="i-lucide-loader-circle" class="size-5 animate-spin text-dimmed" />
      </div>
      <div v-else-if="done" class="flex flex-col items-center gap-1 py-6 text-center">
        <span class="flex size-9 items-center justify-center rounded-full bg-elevated text-primary">
          <UIcon name="i-lucide-sparkles" class="size-4" />
        </span>
        <p class="text-[11px] text-dimmed">{{ t('community.feed.end') }}</p>
      </div>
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
  grid-auto-rows: calc((100cqw - 0.5rem - (var(--explore-cols) - 1) * 0.25rem) / var(--explore-cols));
}

.explore-tile {
  transition:
    transform 220ms cubic-bezier(0.22, 1, 0.36, 1),
    box-shadow 220ms ease,
    opacity 380ms ease var(--d, 0ms),
    translate 480ms cubic-bezier(0.22, 1, 0.36, 1) var(--d, 0ms),
    scale 480ms cubic-bezier(0.22, 1, 0.36, 1) var(--d, 0ms);
}

/* Tiles deal in once, the first time they render (and never again: a resize's
   settle animation would replay a keyframe entrance). Separate translate/scale
   properties keep the hover lift (transform) instant. */
@starting-style {
  .explore-tile {
    opacity: 0;
    translate: 0 12px;
    scale: 0.94;
  }
}

.explore-tile:hover {
  transform: translateY(-1px);
  box-shadow: 0 6px 18px -8px rgb(0 0 0 / 0.45);
}

/* Arrived from the "new posts" pill. */
.tile-fresh {
  animation: tile-fresh 900ms cubic-bezier(0.34, 1.4, 0.64, 1);
  box-shadow: 0 0 0 2px color-mix(in oklch, var(--ui-primary) 55%, transparent);
}

@keyframes tile-fresh {
  0% {
    transform: scale(0.85);
    opacity: 0;
  }
  60% {
    transform: scale(1.02);
    opacity: 1;
  }
  100% {
    transform: scale(1);
  }
}

.tile-ghost {
  animation: tile-ghost 1.4s ease-in-out infinite;
}

@keyframes tile-ghost {
  0%,
  100% {
    opacity: 1;
  }
  50% {
    opacity: 0.5;
  }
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
  .tile-like--pop .tile-like-heart,
  .tile-fresh,
  .tile-ghost {
    animation: none;
  }

  .explore-tile,
  .explore-tile:hover {
    transition: none;
    transform: none;
  }

  .tile-action,
  .tile-action:hover,
  .tile-action:active {
    transition: none;
    transform: none;
  }
}
</style>

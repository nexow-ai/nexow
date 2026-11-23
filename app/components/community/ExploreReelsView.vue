<script setup lang="ts">
// TikTok-style one-post-at-a-time viewer: a vertical scroll-snap stack, full-
// bleed media, one post per screen. Scoped to posts that actually have
// something to show full-bleed — images, videos, carousels (multi-image/video
// posts) and widgets — text and link posts stay mosaic/list-only, they don't
// carry visual content. A post with multiple media items gets its own
// horizontal swipe-through carousel nested inside the vertical slide (dot
// progress bar at top), independent of which post is active.
//
// An IntersectionObserver tracks which slide is on screen (`activeId`) so
// exactly one video plays at a time (muted by default, browsers refuse
// unmuted autoplay); within a slide, the carousel's own scroll position picks
// which media index plays. A second observer on the trailing sentinel pages
// the feed the same way ExploreGrid's own sentinel does. Comment taps and the
// follow button bubble straight back to the host — this component holds no
// opinion on desktop-modal vs. mobile-permalink.
//
// Moving between posts: swipe/scroll (snap), the ↑/↓ buttons on the right edge, or
// the arrow / Page keys — all three land on the same one-post step.
//
// Preloading (utils/community/reelsWindow): the stills of the next three slides are
// fetched and decoded while the reader looks at this one, the next two slides'
// widgets are mounted and load their data (held: no animation, no sound) and their
// videos buffer, and slides far behind or ahead drop to a bare still — no <video>, no
// sandbox — so a long session stays light. With Data Saver or on 2G only the next
// slide is mounted, its data paused (usePrefetchAhead).
import { notify } from '~/utils/notify'
import { publicPostUrl } from '~/utils/community/postUrl'
import { compactCount } from '~/marketplace/cardStats'
import { PROFILE_POST_INTERACTIONS_KEY } from '~/composables/account/useProfilePostInteractions'
import { useCommunityLive } from '~/composables/community/useCommunityLive'
import { postCategory } from '~/utils/community/feedFilter'
import { categoryLabelKey, categoryStyle } from '~/widgets/categoryStyle'
import type { CommunityFeedItem, ProfileFeedMedia } from '~/types/profileFeed'
import { firstFrameSrc, mediaPosterUrl } from '~/utils/community/postVideoPoster'
import { REEL_MOUNT_AHEAD, reelStage, reelStill, reelsToWarm, reelVideoPreload, type ReelStage } from '~/utils/community/reelsWindow'
import { usePrefetchAhead } from '~/composables/network/usePrefetchAhead'
import { usePostVideoPosters } from '~/composables/community/usePostVideoPosters'

const props = withDefaults(defineProps<{
  items: CommunityFeedItem[]
  loading: boolean
  loadingMore: boolean
  done: boolean
  emptyText: string
  /** When set, the empty state offers this as a call to action (see `empty-action`). */
  emptyActionLabel?: string
  /** The top-left "back to the mosaic" button — for a full-screen host with no other
   *  way out (/community). In the panel, the toolbar's view switch is the way back. */
  showClose?: boolean
}>(), {
  emptyActionLabel: undefined,
  showClose: false
})

const emit = defineEmits<{
  (e: 'load-more'): void
  (e: 'follow', post: CommunityFeedItem): void
  (e: 'open-post', post: CommunityFeedItem): void
  (e: 'close'): void
  (e: 'empty-action'): void
}>()

const { t } = useI18n({ useScope: 'global' })
const interactions = inject(PROFILE_POST_INTERACTIONS_KEY, null)

/** Reels are a visual medium: only posts with media (single, or a carousel)
 *  or a live widget preview belong here. */
function isReelable(item: CommunityFeedItem): boolean {
  return item.media.length > 0 || (item.kind === 'widget' && !!item.artifact)
}
const reelItems = computed(() => props.items.filter(isReelable))

const scroller = useTemplateRef<HTMLElement>('scroller')
const sentinel = useTemplateRef<HTMLElement>('sentinel')

const activeId = ref<string | null>(null)
const muted = ref(true)
/** Current carousel media index per post (multi-media posts only). */
const carouselIndex = new Map<string, number>()

const slideEls = new Map<string, HTMLElement>()
const videoEls = new Map<string, HTMLVideoElement>()
const carouselScrollTimers = new Map<string, number>()
let slideObserver: IntersectionObserver | null = null
let sentinelObserver: IntersectionObserver | null = null

function mediaKey(postId: string, index: number): string {
  return `${postId}:${index}`
}

function setSlideRef(id: string, el: Element | null) {
  if (el) {
    slideEls.set(id, el as HTMLElement)
    slideObserver?.observe(el)
  } else {
    slideEls.delete(id)
  }
}

function setVideoRef(key: string, el: Element | null) {
  if (el) videoEls.set(key, el as HTMLVideoElement)
  else videoEls.delete(key)
}

function syncVideoPlayback() {
  for (const [key, video] of videoEls) {
    const sep = key.lastIndexOf(':')
    const postId = key.slice(0, sep)
    const index = Number(key.slice(sep + 1))
    video.muted = muted.value
    const shouldPlay = postId === activeId.value && index === (carouselIndex.get(postId) ?? 0)
    if (shouldPlay) void video.play().catch(() => {})
    else video.pause()
  }
}

watch(activeId, syncVideoPlayback)
watch(muted, syncVideoPlayback)

function toggleMuted() {
  muted.value = !muted.value
}

/** Debounced: only settle on a carousel index once the swipe/scroll stops. */
function onCarouselScroll(postId: string, event: Event) {
  const el = event.currentTarget as HTMLElement
  const existing = carouselScrollTimers.get(postId)
  if (existing) window.clearTimeout(existing)
  carouselScrollTimers.set(postId, window.setTimeout(() => {
    carouselScrollTimers.delete(postId)
    const index = Math.round(el.scrollLeft / Math.max(1, el.clientWidth))
    if (carouselIndex.get(postId) !== index) {
      carouselIndex.set(postId, index)
      syncVideoPlayback()
    }
  }, 100))
}

/** Where the reel on screen sits in the list (0 before the observer has spoken). */
const activeIndex = computed(() => {
  const ids = reelItems.value.map((item) => item.id)
  const index = activeId.value ? ids.indexOf(activeId.value) : 0
  return Math.max(0, index)
})
const canGoBack = computed(() => activeIndex.value > 0)

const prefetch = usePrefetchAhead()
const stages = computed(() => {
  const active = activeIndex.value
  const ahead = prefetch.value ? REEL_MOUNT_AHEAD : 1
  return new Map(reelItems.value.map((item, index) => [item.id, reelStage(index, active, ahead)]))
})
function stageOf(id: string): ReelStage {
  return stages.value.get(id) ?? 'far'
}

function videoSrc(media: ProfileFeedMedia): string {
  return mediaPosterUrl(media) ? media.url : firstFrameSrc(media.url)
}
function videoPreload(id: string, media: ProfileFeedMedia) {
  return reelVideoPreload(stageOf(id), !!mediaPosterUrl(media))
}

// Fetch + decode the next slides' stills ahead of the swipe. Once per URL: the
// browser cache holds them after that.
const warmed = new Set<string>()
function warm(urls: string[]) {
  if (!import.meta.client || typeof Image === 'undefined') return
  for (const url of urls) {
    if (warmed.has(url)) continue
    warmed.add(url)
    const img = new Image()
    img.decoding = 'async'
    img.src = url
    void img.decode?.().catch(() => {})
  }
}
watch([activeIndex, reelItems], () => warm(reelsToWarm(reelItems.value, activeIndex.value)), { immediate: true })

// The viewer's own older videos get their poster made the first time they come up.
const auth = useAuth()
const posters = usePostVideoPosters()
watch([activeIndex, reelItems], () => {
  const item = reelItems.value[activeIndex.value]
  if (item) posters.repairPosters(item.media, item.profile_id, auth.userId.value)
}, { immediate: true })
const canGoForward = computed(() => activeIndex.value < reelItems.value.length - 1)

/** One post up (-1) or down (+1). */
function step(delta: 1 | -1) {
  const nextId = reelItems.value[activeIndex.value + delta]?.id
  if (!nextId) return
  const reduce = typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
  slideEls.get(nextId)?.scrollIntoView({ behavior: reduce ? 'auto' : 'smooth', block: 'start' })
}

/** Keys belong to whatever the reader is typing in — never steal them from a field. */
function isTypingTarget(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null
  if (!el || typeof el.closest !== 'function') return false
  return !!el.closest('input, textarea, select, [contenteditable=""], [contenteditable="true"]')
}

function onKeydown(event: KeyboardEvent) {
  if (event.defaultPrevented || isTypingTarget(event.target)) return
  // A reels view that isn't on screen (its panel closed, a tab behind) keeps quiet.
  const host = scroller.value
  if (!host || !host.offsetParent) return
  if (event.key === 'Escape') {
    if (props.showClose) emit('close')
    return
  }
  const forward = event.key === 'ArrowDown' || event.key === 'PageDown'
  const backward = event.key === 'ArrowUp' || event.key === 'PageUp'
  if (!forward && !backward) return
  event.preventDefault()
  step(forward ? 1 : -1)
}

function slideCategory(item: CommunityFeedItem) {
  const slug = postCategory(item)
  // 'other' tells the viewer nothing; only a real category earns a chip.
  if (!slug || slug === 'other') return null
  const style = categoryStyle(slug)
  return { icon: style.icon, hue: style.hue, label: t(categoryLabelKey(slug), slug) }
}

// The observers hang off the scroller, which only exists once there is something
// to scroll: on /community the feed usually arrives AFTER this mounts, so they are
// (re)attached whenever the scroller element appears — attaching them once in
// onMounted left a late feed with no active slide (no playback, no preloading).
function disconnectObservers() {
  slideObserver?.disconnect()
  sentinelObserver?.disconnect()
  slideObserver = null
  sentinelObserver = null
}

function connectObservers(root: HTMLElement) {
  disconnectObservers()
  if (typeof IntersectionObserver === 'undefined') return
  slideObserver = new IntersectionObserver((entries) => {
    const mostVisible = entries
      .filter((entry) => entry.isIntersecting)
      .sort((a, b) => b.intersectionRatio - a.intersectionRatio)[0]
    if (mostVisible) activeId.value = (mostVisible.target as HTMLElement).dataset.postId ?? null
  }, { root, threshold: [0.6] })
  for (const el of slideEls.values()) slideObserver.observe(el)

  sentinelObserver = new IntersectionObserver((entries) => {
    if (entries.some((entry) => entry.isIntersecting) && !props.loading && !props.loadingMore && !props.done) {
      emit('load-more')
    }
  }, { root, rootMargin: '400px' })
  if (sentinel.value) sentinelObserver.observe(sentinel.value)
}

onMounted(() => {
  window.addEventListener('keydown', onKeydown)
  watch(scroller, (el) => {
    if (el) connectObservers(el)
    else disconnectObservers()
  }, { immediate: true, flush: 'post' })
  watch(sentinel, (el, prev) => {
    if (prev) sentinelObserver?.unobserve(prev)
    if (el) sentinelObserver?.observe(el)
  }, { flush: 'post' })
})

onBeforeUnmount(() => {
  window.removeEventListener('keydown', onKeydown)
  disconnectObservers()
  for (const timer of carouselScrollTimers.values()) window.clearTimeout(timer)
  for (const video of videoEls.values()) video.pause()
})

function authorName(item: CommunityFeedItem): string {
  return item.author_display_name || item.author_username || t('community.post.unnamed')
}

function excerpt(body: string | null): string {
  return (body ?? '').replace(/\s+/g, ' ').trim()
}

function sharePayload(item: CommunityFeedItem) {
  const body = item.body?.trim()
  const title = t('community.share.postTitle', { name: authorName(item) })
  return {
    url: publicPostUrl(item.id),
    text: body ? (body.length > 140 ? `${body.slice(0, 137)}…` : body) : title,
    title
  }
}

const live = useCommunityLive()

async function onLike(item: CommunityFeedItem) {
  if (!interactions) return
  const willLike = !interactions.isLiked(item.id)
  const { error } = await interactions.toggleLike(item)
  if (error && error !== 'notSignedIn') {
    notify({ level: 'error', title: t('community.actions.likeFailed') })
    return
  }
  if (willLike && !error) live.burst(item.id, 'like', '❤️')
}

async function onReact(item: CommunityFeedItem, emoji: string) {
  if (!interactions) return
  const had = interactions.hasViewerReaction(item.id, emoji)
  const { error } = await interactions.toggleReaction(item.id, emoji)
  if (error && error !== 'notSignedIn') {
    notify({ level: 'error', title: t('account.profile.reactFailed') })
    return
  }
  if (!error && !had) live.burst(item.id, 'react', emoji)
}

// Double-tap anywhere on the reel: like it (never unlike) with a big heart in the
// middle — the gesture everyone already knows.
let lastTap = { id: '', at: 0 }
async function onReelTap(item: CommunityFeedItem, event: MouseEvent) {
  const target = event.target as HTMLElement | null
  if (target?.closest('button, a, video[controls]')) return
  const now = Date.now()
  if (lastTap.id === item.id && now - lastTap.at < 300) {
    lastTap = { id: '', at: 0 }
    if (interactions && !interactions.isLiked(item.id)) {
      const { error } = await interactions.toggleLike(item)
      if (error) {
        if (error !== 'notSignedIn') notify({ level: 'error', title: t('community.actions.likeFailed') })
        return
      }
    }
    live.burst(item.id, 'like', '❤️', 'center')
    return
  }
  lastTap = { id: item.id, at: now }
}
</script>

<template>
  <div class="relative h-full w-full bg-black">
    <button
      v-if="showClose"
      type="button"
      class="absolute left-2 top-2 z-20 flex size-9 items-center justify-center rounded-full bg-black/40 text-white backdrop-blur-sm transition-colors hover:bg-black/60"
      :aria-label="t('community.explore.backToGrid')"
      @click="emit('close')"
    >
      <UIcon name="i-lucide-layout-grid" class="size-5" />
    </button>
    <button
      v-if="reelItems.length"
      type="button"
      class="absolute right-2 top-2 z-20 flex size-9 items-center justify-center rounded-full bg-black/40 text-white backdrop-blur-sm transition-colors hover:bg-black/60"
      :aria-label="muted ? t('community.explore.unmute') : t('community.explore.mute')"
      @click="toggleMuted"
    >
      <UIcon :name="muted ? 'i-lucide-volume-x' : 'i-lucide-volume-2'" class="size-5" />
    </button>

    <!-- Previous / next post: the same one-post step as a swipe or the arrow keys. -->
    <div
      v-if="reelItems.length > 1"
      class="reel-steps absolute right-2 top-14 z-20 flex flex-col gap-2"
    >
      <button
        type="button"
        class="reel-step flex size-9 items-center justify-center rounded-full bg-black/40 text-white ring-1 ring-white/10 backdrop-blur-md transition-colors hover:bg-black/60 disabled:pointer-events-none disabled:opacity-30"
        :disabled="!canGoBack"
        :aria-label="t('community.explore.previous')"
        data-testid="reels-prev"
        @click="step(-1)"
      >
        <UIcon name="i-lucide-chevron-up" class="size-5" />
      </button>
      <button
        type="button"
        class="reel-step flex size-9 items-center justify-center rounded-full bg-black/40 text-white ring-1 ring-white/10 backdrop-blur-md transition-colors hover:bg-black/60 disabled:pointer-events-none disabled:opacity-30"
        :disabled="!canGoForward && done"
        :aria-label="t('community.explore.next')"
        data-testid="reels-next"
        @click="step(1)"
      >
        <UIcon name="i-lucide-chevron-down" class="size-5" />
      </button>
    </div>

    <div v-if="loading && !reelItems.length" class="flex h-full items-center justify-center p-2" aria-busy="true">
      <USkeleton class="h-full w-full rounded-2xl" />
    </div>

    <div v-else-if="!reelItems.length && done" class="flex h-full flex-col items-center justify-center gap-2 p-8 text-center">
      <UIcon name="i-lucide-video" class="size-8 text-white/40" />
      <p class="text-sm text-white/70">{{ emptyText }}</p>
      <!-- Reels paint on black, so the CTA carries its own light-on-dark skin
           rather than the themed soft variant used by the other empty states. -->
      <button
        v-if="emptyActionLabel"
        type="button"
        class="mt-1 flex items-center gap-1.5 rounded-full bg-white/10 px-3 py-1.5 text-xs font-medium text-white transition-colors hover:bg-white/20"
        @click="emit('empty-action')"
      >
        <UIcon name="i-lucide-user-search" class="size-4" />
        {{ emptyActionLabel }}
      </button>
    </div>

    <div v-else ref="scroller" class="reels-scroller h-full w-full snap-y snap-mandatory overflow-y-scroll overscroll-y-contain">
      <section
        v-for="item in reelItems"
        :key="item.id"
        :ref="(el) => setSlideRef(item.id, el as Element | null)"
        :data-post-id="item.id"
        :data-reel-stage="stageOf(item.id)"
        class="relative flex h-full w-full snap-start snap-always items-center justify-center"
        @click="onReelTap(item, $event)"
      >
        <!-- Photo / video cover, or a horizontal carousel when there's more than one.
             Far from the reader: the still alone. -->
        <template v-if="item.media.length && stageOf(item.id) === 'far'">
          <img
            v-if="reelStill(item)"
            :src="reelStill(item)!"
            alt=""
            class="absolute inset-0 h-full w-full object-cover"
            loading="lazy"
            decoding="async"
            data-testid="reels-still"
          >
        </template>
        <template v-else-if="item.media.length">
          <div
            v-if="item.media.length > 1"
            class="absolute inset-0 flex snap-x snap-mandatory overflow-x-auto"
            @scroll="onCarouselScroll(item.id, $event)"
          >
            <div v-for="(m, mIndex) in item.media" :key="m.id" class="h-full w-full shrink-0 snap-start snap-always">
              <img
                v-if="m.media_type === 'image'"
                :src="m.url"
                :alt="excerpt(item.body) || authorName(item)"
                class="h-full w-full object-cover"
                decoding="async"
              >
              <video
                v-else
                :ref="(el) => setVideoRef(mediaKey(item.id, mIndex), el as Element | null)"
                :src="videoSrc(m)"
                :poster="mediaPosterUrl(m)"
                class="h-full w-full bg-black object-cover"
                :muted="muted"
                loop
                playsinline
                :preload="videoPreload(item.id, m)"
                @click="toggleMuted"
              />
            </div>
          </div>
          <template v-else>
            <img
              v-if="item.media[0]!.media_type === 'image'"
              :src="item.media[0]!.url"
              :alt="excerpt(item.body) || authorName(item)"
              class="absolute inset-0 h-full w-full object-cover"
              decoding="async"
            >
            <video
              v-else
              :ref="(el) => setVideoRef(mediaKey(item.id, 0), el as Element | null)"
              :src="videoSrc(item.media[0]!)"
              :poster="mediaPosterUrl(item.media[0]!)"
              class="absolute inset-0 h-full w-full bg-black object-cover"
              :muted="muted"
              loop
              playsinline
              :preload="videoPreload(item.id, item.media[0]!)"
              @click="toggleMuted"
            />
          </template>
          <div v-if="item.media.length > 1" class="absolute inset-x-3 top-3 z-10 flex gap-1">
            <span
              v-for="(m, mIndex) in item.media"
              :key="m.id"
              class="h-0.5 flex-1 rounded-full bg-white/30"
              :class="{ 'bg-white': mIndex === (carouselIndex.get(item.id) ?? 0) }"
            />
          </div>
        </template>

        <!-- Widget tile: live (non-interactive) preview, title banner up top
             (the bottom is already the author/caption overlay). -->
        <div v-else class="absolute inset-0">
          <img
            v-if="stageOf(item.id) === 'far' && reelStill(item)"
            :src="reelStill(item)!"
            :alt="item.artifact!.title"
            class="h-full w-full object-cover"
            loading="lazy"
            decoding="async"
            data-testid="reels-still"
          >
          <CommunityWidgetPreview
            v-else
            :post-id="item.id"
            :artifact="item.artifact!"
            :preload="stageOf(item.id) === 'next'"
            :preload-data="prefetch"
            :release="stageOf(item.id) === 'near' || stageOf(item.id) === 'far'"
            class="pointer-events-none h-full w-full"
          />
          <div class="absolute left-3 right-14 top-14 z-10 flex items-center gap-1.5">
            <div class="flex min-w-0 items-center gap-1.5 rounded-full bg-black/50 px-2.5 py-1 backdrop-blur-sm">
              <UIcon name="i-lucide-box" class="size-3.5 shrink-0 text-white" />
              <p class="truncate text-xs font-medium text-white">{{ item.artifact!.title }}</p>
            </div>
            <span
              v-if="slideCategory(item)"
              class="flex shrink-0 items-center gap-1 rounded-full bg-black/50 px-2 py-1 text-[11px] font-semibold text-white backdrop-blur-sm"
              :style="{ '--chip-hue': String(slideCategory(item)!.hue) }"
              data-testid="reels-category"
            >
              <UIcon :name="slideCategory(item)!.icon" class="reel-category-icon size-3" />
              {{ slideCategory(item)!.label }}
            </span>
          </div>
        </div>

        <!-- Author + caption. The scrim starts well above the text: a widget's live
             preview is often white, and a short gradient left the name on bare UI. -->
        <div class="absolute inset-x-0 bottom-0 z-10 bg-gradient-to-t from-black/85 via-black/55 to-transparent p-4 pb-6 pr-20 pt-16">
          <div class="flex items-center gap-2">
            <UAvatar :src="item.author_avatar_url ?? undefined" :alt="authorName(item)" size="sm" />
            <p class="min-w-0 flex-1 truncate text-sm font-semibold text-white">{{ authorName(item) }}</p>
            <UButton
              v-if="!item.following_author"
              :label="t('community.actions.follow')"
              color="primary"
              variant="solid"
              size="3xs"
              @click="emit('follow', item)"
            />
          </div>
          <p v-if="excerpt(item.body)" class="mt-1.5 line-clamp-2 text-sm text-white/90">
            {{ excerpt(item.body) }}
          </p>
        </div>

        <!-- Everyone's reactions stream up the right side, live-broadcast style. -->
        <CommunityReactionBurst :post-id="item.id" origin="rail" scale="lg" />

        <!-- Action rail, on its own frosted pill so it reads over light widgets too
             (white icons with only a drop shadow vanished on a white preview). -->
        <div class="absolute bottom-24 right-2 z-10 flex flex-col items-center gap-3.5 rounded-full bg-black/40 px-1.5 py-3 ring-1 ring-white/10 backdrop-blur-md">
          <CommunityQuickReactTray
            v-if="interactions"
            :post-id="item.id"
            tone="dark"
            side="left"
            align="center"
            @select="(emoji: string) => onReact(item, emoji)"
          >
            <button
              type="button"
              class="reel-action reel-like flex flex-col items-center gap-1 text-white"
              :class="{ 'is-liked': interactions.isLiked(item.id) }"
              :aria-label="interactions.isLiked(item.id) ? t('community.actions.unlike') : t('community.actions.like')"
              @click="onLike(item)"
            >
              <UIcon name="i-lucide-heart" class="reel-like-heart size-7 drop-shadow" />
              <CommunityAnimatedCount :value="item.like_count" class="text-xs font-medium drop-shadow" />
            </button>
          </CommunityQuickReactTray>
          <button
            type="button"
            class="reel-action flex flex-col items-center gap-1 text-white"
            :aria-label="t('account.profile.comment')"
            @click="emit('open-post', item)"
          >
            <UIcon name="i-lucide-message-circle" class="size-7 drop-shadow" />
            <CommunityAnimatedCount :value="item.comment_count" class="text-xs font-medium drop-shadow" />
          </button>
          <CommunityReactionSummary v-if="interactions" :post-id="item.id" tone="dark" size="sm" />
          <!-- Read-only: swiping past a reel is not an open, so there is nothing
               here to press — it just reports what the post has earned elsewhere. -->
          <span
            class="flex flex-col items-center gap-1 text-white"
            :aria-label="t('community.stats.views', { n: compactCount(item.view_count) }, item.view_count)"
          >
            <UIcon name="i-lucide-eye" class="size-7 drop-shadow" />
            <span class="text-xs font-medium tabular-nums drop-shadow">{{ compactCount(item.view_count) }}</span>
          </span>
          <CommunityShareMenu :url="sharePayload(item).url" :text="sharePayload(item).text" :title="sharePayload(item).title">
            <button type="button" class="reel-action flex flex-col items-center gap-1 text-white" :aria-label="t('community.share.share')">
              <UIcon name="i-lucide-share-2" class="size-7 drop-shadow" />
            </button>
          </CommunityShareMenu>
        </div>
      </section>

      <div v-if="!reelItems.length" class="flex h-full items-center justify-center p-2" aria-busy="true">
        <USkeleton class="h-full w-full rounded-2xl" />
      </div>
      <div ref="sentinel" class="h-px" />
      <div v-if="loadingMore" class="flex h-24 items-center justify-center p-2" aria-busy="true">
        <USkeleton class="h-full w-full rounded-2xl" />
      </div>
    </div>
  </div>
</template>

<style scoped>
.reels-scroller {
  scrollbar-width: none;
}

.reels-scroller::-webkit-scrollbar {
  display: none;
}

.reel-category-icon {
  color: oklch(0.82 0.14 var(--chip-hue, 250));
}

/* The step buttons sit under the mute button; on a touch screen a swipe is the way. */
@media (pointer: coarse) {
  .reel-steps {
    display: none;
  }
}

.reel-action {
  transition: transform 140ms ease;
}

.reel-action:hover {
  transform: scale(1.08);
}

.reel-action:active {
  transform: scale(0.94);
}

.reel-like.is-liked .reel-like-heart {
  color: var(--ui-error);
  fill: currentColor;
  animation: reel-heart-pop 420ms cubic-bezier(0.2, 1.7, 0.36, 1);
}

@keyframes reel-heart-pop {
  0% {
    transform: scale(1);
  }
  42% {
    transform: scale(1.4) rotate(-8deg);
  }
  100% {
    transform: scale(1);
  }
}

@media (prefers-reduced-motion: reduce) {
  .reel-like.is-liked .reel-like-heart {
    animation: none;
  }

  .reel-action,
  .reel-action:hover,
  .reel-action:active {
    transition: none;
    transform: none;
  }
}
</style>

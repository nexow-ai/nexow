<script setup lang="ts">
// One card in the Discover mosaic: a PHONE-SHAPED tile (9:16) that the post fills
// edge to edge — a photo or a video's frames, the widget's own picture (fitted over a
// blurred copy of itself, so a landscape capture isn't cropped away) or the widget
// itself running at phone size, a link's preview, or a quote on its own colour.
//
// What the post is (category, title or caption, author, likes / comments / views and
// the heart) sits on a frosted-glass panel that fades in on hover or keyboard focus.
// On touch screens, which have no hover, a slim version of it stays visible.
//
// No hover MOTION — no zoom, lift or tilt (see the no-hover-motion note): the glass
// fades, nothing moves. What moves is activity: live reactions float up the card, a
// post that just arrived glows in, a liked heart pops.
import { notify } from '~/utils/notify'
import { publicPostPath } from '~/utils/community/postUrl'
import { linkArtifactDomain, parsePostLinkArtifact } from '~/utils/community/postLink'
import { quoteDisplay, textTileBackground } from '~/utils/community/postVisual'
import { postCategory } from '~/utils/community/feedFilter'
import { categoryLabelKey, categoryStyle } from '~/widgets/categoryStyle'
import { compactCount } from '~/marketplace/cardStats'
import { parseAssetPreview, type ScreenAssetPreview, type WorkspaceAssetPreview } from '~/marketplace/assetTypes'
import { PROFILE_POST_INTERACTIONS_KEY } from '~/composables/account/useProfilePostInteractions'
import { useCommunityLive } from '~/composables/community/useCommunityLive'
import type { CommunityFeedItem } from '~/types/profileFeed'
import { firstFrameSrc, mediaPosterUrl } from '~/utils/community/postVideoPoster'

const props = withDefaults(defineProps<{
  item: CommunityFeedItem
  /** Arrived live from the "new posts" pill a moment ago. */
  fresh?: boolean
  /** In the trending top ten. */
  trending?: boolean
  /** A widget post of the viewer's own with no picture yet (see CommunityWidgetPreview). */
  backfillPostId?: string | null
  /** Position in the feed, for the staggered first entrance. */
  index?: number
  /** `phone` = 9:16 tiles; `desktop` = wide 16:9 tiles. */
  shape?: 'phone' | 'desktop'
}>(), {
  shape: 'phone',
  fresh: false,
  trending: false,
  backfillPostId: null,
  index: 0
})

const emit = defineEmits<{
  open: [event: MouseEvent]
  comment: []
}>()

const { t } = useI18n({ useScope: 'global' })
const interactions = inject(PROFILE_POST_INTERACTIONS_KEY, null)
const live = useCommunityLive()

const cover = computed(() => props.item.media[0] ?? null)
const widget = computed(() => (props.item.kind === 'widget' && props.item.artifact ? props.item.artifact : null))
const link = computed(() => (props.item.kind === 'link' ? parsePostLinkArtifact(props.item.artifact) : null))
/** A screen / workspace listing post: its name, and the picture its publisher shipped
 *  (migration 0213; older listings have none and stay a quote tile). */
const listing = computed(() => {
  const kind = props.item.kind
  if (kind !== 'screen' && kind !== 'workspace') return null
  const preview = parseAssetPreview(kind, props.item.artifact) as ScreenAssetPreview | WorkspaceAssetPreview | null
  return preview?.thumbnail ? { title: preview.title, picture: preview.thumbnail } : null
})
/** A picture that is not ours to crop (widget capture, link preview, screen shot): fitted,
 *  on a blur of itself. */
const fittedPicture = computed(() =>
  widget.value?.thumbnail || link.value?.thumbnailUrl || listing.value?.picture || null
)

const category = computed(() => postCategory(props.item))
// 'other' says nothing about the widget — and most older posts were filed there — so
// the card only wears a category that actually tells the reader something.
const categoryChip = computed(() => {
  if (!category.value || category.value === 'other') return null
  const style = categoryStyle(category.value)
  return { icon: style.icon, hue: style.hue, label: t(categoryLabelKey(category.value), category.value) }
})

const authorName = computed(() =>
  props.item.author_display_name || props.item.author_username || t('community.post.unnamed')
)

function excerpt(body: string | null): string {
  return (body ?? '').replace(/\s+/g, ' ').trim()
}

/** The glass panel's headline: a widget's / link's title, else the post's own words
 *  (a quote card already shows those big, so it has none). */
const headline = computed(() => {
  if (widget.value) return widget.value.title
  if (link.value) return link.value.title || linkArtifactDomain(link.value)
  if (listing.value) return listing.value.title
  if (cover.value) return excerpt(props.item.body)
  return ''
})

/** A widget / link post's caption, under its title on the glass. */
const caption = computed(() => {
  if (!widget.value && !link.value && !listing.value) return ''
  return excerpt(props.item.body) || (widget.value?.description ?? '')
})

// A tall card holds a generous quote; short copy reads big.
const quote = computed(() => quoteDisplay(props.item.body, 220, 4))

// In Desktop shape a portrait photo / video would be cropped to a thin slice of itself:
// once its real size is known it is fitted instead, on a blur of itself (like widget
// captures), so the whole post still shows.
const portrait = ref(false)
function noteSize(w: number, h: number) {
  portrait.value = w > 0 && h > w * 1.1
}
const fitMedia = computed(() => props.shape === 'desktop' && portrait.value)

// --- Video: a real first frame, a muted preview while pointed at, the duration. ---
const duration = ref<number | null>(null)

function onVideoMeta(event: Event) {
  const video = event.target as HTMLVideoElement
  if (Number.isFinite(video.duration) && video.duration > 0) duration.value = video.duration
  noteSize(video.videoWidth, video.videoHeight)
}

function formatDuration(seconds: number): string {
  const s = Math.round(seconds)
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`
}

const videoEl = ref<HTMLVideoElement | null>(null)
function previewVideo(play: boolean) {
  const video = videoEl.value
  if (!video) return
  if (play) {
    if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return
    video.muted = true
    void video.play().catch(() => {})
  } else {
    video.pause()
  }
}

// --- The heart ---------------------------------------------------------------------
const likePop = ref(false)
let likePopTimer: ReturnType<typeof setTimeout> | null = null
onBeforeUnmount(() => {
  if (likePopTimer) clearTimeout(likePopTimer)
})

const liked = computed(() => interactions?.isLiked(props.item.id) ?? false)

async function onLike() {
  if (!interactions) return
  const willLike = !interactions.isLiked(props.item.id)
  const { error } = await interactions.toggleLike(props.item)
  if (error && error !== 'notSignedIn') {
    notify({ level: 'error', title: t('community.actions.likeFailed') })
    return
  }
  if (!willLike || error) return
  live.burst(props.item.id, 'like', '❤️', 'center')
  likePop.value = true
  if (likePopTimer) clearTimeout(likePopTimer)
  likePopTimer = setTimeout(() => {
    likePop.value = false
    likePopTimer = null
  }, 450)
}

async function onReaction(emoji: string) {
  if (!interactions) return
  const had = interactions.hasViewerReaction(props.item.id, emoji)
  const { error } = await interactions.toggleReaction(props.item.id, emoji)
  if (error && error !== 'notSignedIn') {
    notify({ level: 'error', title: t('account.profile.reactFailed') })
    return
  }
  if (!error && !had) live.burst(props.item.id, 'react', emoji, 'center')
}

function onClick(event: MouseEvent) {
  // Modified clicks (new tab / window) fall through to the browser; middle-click
  // opens the href natively.
  if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
  event.preventDefault()
  emit('open', event)
}
</script>

<template>
  <a
    :href="publicPostPath(item.id)"
    class="mosaic-card phone-card group relative block w-full overflow-hidden rounded-2xl bg-elevated ring-1 ring-default focus:outline-none focus-visible:ring-2 focus-visible:ring-primary"
    :class="[shape === 'desktop' ? 'aspect-video' : 'aspect-[9/16]', { 'mosaic-card--fresh': fresh }]"
    :style="{ '--d': `${Math.min(index, 11) * 35}ms` }"
    :data-post-id="item.id"
    data-testid="mosaic-card"
    @click="onClick"
    @mouseenter="cover?.media_type === 'video' && previewVideo(true)"
    @mouseleave="cover?.media_type === 'video' && previewVideo(false)"
  >
    <!-- ── The post, edge to edge ─────────────────────────────────────────── -->
    <template v-if="cover">
      <img
        v-if="cover.media_type === 'image' && fitMedia"
        :src="cover.url"
        alt=""
        aria-hidden="true"
        class="mosaic-backdrop phone-backdrop absolute inset-0 h-full w-full object-cover"
        loading="lazy"
      >
      <img
        v-if="cover.media_type === 'image'"
        :src="cover.url"
        :alt="excerpt(item.body) || authorName"
        class="absolute inset-0 h-full w-full"
        :class="fitMedia ? 'object-contain' : 'object-cover'"
        loading="lazy"
        decoding="async"
        @load="(e: Event) => noteSize((e.target as HTMLImageElement).naturalWidth, (e.target as HTMLImageElement).naturalHeight)"
      >
      <video
        v-else
        ref="videoEl"
        :src="mediaPosterUrl(cover) ? cover.url : firstFrameSrc(cover.url)"
        :poster="mediaPosterUrl(cover)"
        class="absolute inset-0 h-full w-full bg-black"
        :class="fitMedia ? 'object-contain' : 'object-cover'"
        muted
        loop
        playsinline
        preload="metadata"
        @loadedmetadata="onVideoMeta"
      />
    </template>

    <!-- A captured widget / link picture: fitted, on a blur of itself — never cropped. -->
    <template v-else-if="fittedPicture">
      <img
        :src="fittedPicture"
        alt=""
        aria-hidden="true"
        class="mosaic-backdrop phone-backdrop absolute inset-0 h-full w-full object-cover"
        loading="lazy"
        referrerpolicy="no-referrer"
      >
      <img
        :src="fittedPicture"
        :alt="headline"
        class="absolute inset-0 h-full w-full object-contain"
        loading="lazy"
        referrerpolicy="no-referrer"
      >
    </template>

    <!-- A widget with no picture yet: the widget itself, running at phone size. -->
    <CommunityWidgetPreview
      v-else-if="widget"
      :post-id="item.id"
      :artifact="widget"
      :backfill-post-id="backfillPostId"
      compact
      class="pointer-events-none absolute inset-0 h-full w-full"
    />

    <!-- A link with no picture: its logo and title on a colour of its own. -->
    <div
      v-else-if="link"
      class="absolute inset-0 flex flex-col justify-center gap-3 p-5 text-white"
      :style="{ background: textTileBackground(item.id, item.author_accent_color) }"
    >
      <CommunityLinkProviderLogo :provider="link.provider" :icon-url="link.iconUrl" size="lg" tone="light" />
      <p class="line-clamp-6 break-words text-lg font-semibold leading-6 drop-shadow-sm">{{ link.title || link.url }}</p>
      <p class="truncate text-xs font-medium text-white/75">{{ link.siteName || linkArtifactDomain(link) }}</p>
    </div>

    <!-- Text: the quote is the picture. -->
    <div
      v-else
      class="absolute inset-0 flex flex-col justify-center p-5 text-white"
      :style="{ background: textTileBackground(item.id, item.author_accent_color) }"
    >
      <UIcon name="i-lucide-quote" class="mb-2 size-6 shrink-0 text-white/60" />
      <p class="overflow-hidden font-semibold drop-shadow-sm" :class="quote.fontClass">{{ quote.text }}</p>
    </div>

    <!-- ── Always-on corner badges ────────────────────────────────────────── -->
    <div class="pointer-events-none absolute inset-x-2 top-2 flex items-start justify-between gap-2">
      <span class="flex items-center gap-1">
        <!-- Only a profile's own mosaic knows a post is pinned (the feed RPC does not). -->
        <span v-if="item.pinned_at" class="phone-badge" :aria-label="t('account.profile.feed.pinned')" data-testid="mosaic-card-pinned">
          <UIcon name="i-lucide-pin" class="size-2.5" />
        </span>
        <span v-if="trending" class="phone-badge" :aria-label="t('community.trending.title')">
          <span aria-hidden="true">🔥</span>
        </span>
      </span>
      <span v-if="cover?.media_type === 'video'" class="phone-badge">
        <UIcon name="i-lucide-play" class="size-2.5" />
        <span v-if="duration" class="tabular-nums">{{ formatDuration(duration) }}</span>
      </span>
      <span v-else-if="item.media.length > 1" class="phone-badge">
        <UIcon name="i-lucide-copy" class="size-2.5" />
        <span class="tabular-nums">{{ item.media.length }}</span>
      </span>
    </div>

    <!-- Live reactions from everyone looking at this post. -->
    <CommunityReactionBurst :post-id="item.id" origin="center" scale="sm" :show-comments="false" />

    <!-- ── The glass: what this post is, on hover / focus ─────────────────── -->
    <div class="phone-glass phone-glass--hover absolute inset-x-2 bottom-2 flex flex-col gap-1.5 rounded-xl p-2.5 text-white" data-testid="mosaic-card-glass">
      <span
        v-if="categoryChip"
        class="phone-glass-extra flex w-fit items-center gap-1 rounded-full bg-white/15 px-2 py-0.5 text-[10px] font-semibold"
        :style="{ '--chip-hue': String(categoryChip.hue) }"
        data-testid="mosaic-card-category"
      >
        <UIcon :name="categoryChip.icon" class="mosaic-category-icon size-3" />
        {{ categoryChip.label }}
      </span>

      <p v-if="headline" class="text-[13px] font-semibold leading-4 drop-shadow-sm" :class="shape === 'desktop' ? 'line-clamp-3' : 'line-clamp-2'">{{ headline }}</p>
      <p v-if="caption" class="phone-glass-extra text-[11px] leading-4 text-white/80" :class="shape === 'desktop' ? 'line-clamp-4' : 'line-clamp-2'">{{ caption }}</p>

      <div class="flex min-w-0 items-center gap-1.5">
        <UAvatar :src="item.author_avatar_url ?? undefined" :alt="authorName" size="3xs" class="ring-1 ring-white/40" />
        <span class="min-w-0 flex-1 truncate text-[11px] font-medium text-white/90">{{ authorName }}</span>

        <template v-if="interactions">
          <CommunityQuickReactTray :post-id="item.id" tone="dark" align="end" @select="onReaction">
            <button
              type="button"
              class="mosaic-like flex shrink-0 items-center gap-1 rounded-full px-1.5 py-0.5 text-[11px] font-semibold text-white transition-colors hover:bg-white/20"
              :class="{ 'is-liked': liked, 'mosaic-like--pop': likePop }"
              :aria-label="liked ? t('community.actions.unlike') : t('community.actions.like')"
              :aria-pressed="liked"
              data-testid="mosaic-card-like"
              @click.stop.prevent="onLike"
            >
              <UIcon name="i-lucide-heart" class="mosaic-like-heart size-3.5" />
              <CommunityAnimatedCount v-if="item.like_count" :value="item.like_count" />
            </button>
          </CommunityQuickReactTray>
        </template>
        <span v-else-if="item.like_count" class="flex shrink-0 items-center gap-1 text-[11px] font-semibold">
          <UIcon name="i-lucide-heart" class="size-3.5" />
          <span class="tabular-nums">{{ compactCount(item.like_count) }}</span>
        </span>
      </div>

      <div class="phone-glass-extra flex items-center gap-3 text-[11px] font-medium text-white/80">
        <button
          type="button"
          class="flex items-center gap-1 rounded-full transition-colors hover:text-white"
          :aria-label="t('account.profile.comment')"
          @click.stop.prevent="emit('comment')"
        >
          <UIcon name="i-lucide-message-circle" class="size-3.5" />
          <span class="tabular-nums">{{ compactCount(item.comment_count) }}</span>
        </button>
        <span class="flex items-center gap-1" :aria-label="t('community.stats.views', { n: compactCount(item.view_count) }, item.view_count)">
          <UIcon name="i-lucide-eye" class="size-3.5" />
          <span class="tabular-nums">{{ compactCount(item.view_count) }}</span>
        </span>
        <span v-if="widget && item.install_count" class="flex items-center gap-1">
          <UIcon name="i-lucide-download" class="size-3.5" />
          <span class="tabular-nums">{{ compactCount(item.install_count) }}</span>
        </span>
      </div>
    </div>
  </a>
</template>

<style scoped>
/* The card, its glass, badges and blurred backdrop are the shared phone card
   (main.css → "Phone cards"); what is left here is the mosaic's own activity. */

/* Arrived from the "new posts" pill. */
.mosaic-card--fresh {
  animation: mosaic-fresh 900ms cubic-bezier(0.34, 1.4, 0.64, 1);
  box-shadow: 0 0 0 2px color-mix(in oklch, var(--ui-primary) 55%, transparent);
}

@keyframes mosaic-fresh {
  0% {
    opacity: 0;
    transform: scale(0.92);
  }
  60% {
    opacity: 1;
    transform: scale(1.01);
  }
  100% {
    transform: scale(1);
  }
}

.mosaic-category-icon {
  color: oklch(0.85 0.13 var(--chip-hue, 250));
}

.mosaic-like.is-liked .mosaic-like-heart {
  color: var(--ui-error);
  fill: currentColor;
}

.mosaic-like--pop .mosaic-like-heart {
  animation: mosaic-heart-pop 420ms cubic-bezier(0.2, 1.7, 0.36, 1);
}

@keyframes mosaic-heart-pop {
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
  .mosaic-card--fresh,
  .mosaic-like--pop .mosaic-like-heart {
    animation: none;
  }
}
</style>

<script setup lang="ts">
// One card in the Discover masonry: the post's picture in a box of fixed aspect
// (photo, video's first frame, the widget's captured picture — or the widget itself,
// running — a link's preview, or a quote on its own colour), and a caption strip
// under it: what it is, who posted it, and a heart.
//
// Hover adds no motion (no zoom, lift or tilt — see the no-hover-motion note); what
// moves is activity: live reactions float up the picture, a post that just arrived
// glows in, a liked heart pops.
import { notify } from '~/utils/notify'
import { publicPostPath } from '~/utils/community/postUrl'
import { linkArtifactDomain, parsePostLinkArtifact } from '~/utils/community/postLink'
import { quoteDisplay, textTileBackground } from '~/utils/community/postVisual'
import { cardAspect } from '~/utils/community/masonry'
import { postCategory } from '~/utils/community/feedFilter'
import { categoryLabelKey, categoryStyle } from '~/widgets/categoryStyle'
import { compactCount } from '~/marketplace/cardStats'
import { PROFILE_POST_INTERACTIONS_KEY } from '~/composables/account/useProfilePostInteractions'
import { useCommunityLive } from '~/composables/community/useCommunityLive'
import type { CommunityFeedItem } from '~/types/profileFeed'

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
}>(), {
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

const aspect = computed(() => cardAspect(props.item))
const cover = computed(() => props.item.media[0] ?? null)
const widget = computed(() => (props.item.kind === 'widget' && props.item.artifact ? props.item.artifact : null))
const link = computed(() => (props.item.kind === 'link' ? parsePostLinkArtifact(props.item.artifact) : null))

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

/** The caption's headline: a widget's / link's title, else the post's own words
 *  (a quote card already shows those, so it has none). */
const headline = computed(() => {
  if (widget.value) return widget.value.title
  if (link.value) return link.value.title || linkArtifactDomain(link.value)
  if (cover.value) return excerpt(props.item.body)
  return ''
})

const quote = computed(() => quoteDisplay(props.item.body, aspect.value >= 1 ? 90 : 150, 2))

// --- Video: a real first frame, a muted preview while pointed at, the duration. ---
const duration = ref<number | null>(null)

function videoSrc(url: string): string {
  return url.includes('#') ? url : `${url}#t=0.1`
}

function onVideoMeta(event: Event) {
  const video = event.target as HTMLVideoElement
  if (Number.isFinite(video.duration) && video.duration > 0) duration.value = video.duration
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
    class="mosaic-card group relative block overflow-hidden rounded-2xl bg-default ring-1 ring-default focus:outline-none focus-visible:ring-2 focus-visible:ring-primary"
    :class="{ 'mosaic-card--fresh': fresh }"
    :style="{ '--d': `${Math.min(index, 11) * 35}ms` }"
    :data-post-id="item.id"
    data-testid="mosaic-card"
    @click="onClick"
    @mouseenter="cover?.media_type === 'video' && previewVideo(true)"
    @mouseleave="cover?.media_type === 'video' && previewVideo(false)"
  >
    <!-- The picture, in a box of fixed aspect so nothing jumps as it loads. -->
    <div class="relative w-full overflow-hidden bg-elevated/60" :style="{ aspectRatio: String(aspect) }">
      <template v-if="cover">
        <img
          v-if="cover.media_type === 'image'"
          :src="cover.url"
          :alt="excerpt(item.body) || authorName"
          class="absolute inset-0 h-full w-full object-cover"
          loading="lazy"
          decoding="async"
        >
        <video
          v-else
          ref="videoEl"
          :src="videoSrc(cover.url)"
          class="absolute inset-0 h-full w-full bg-black object-cover"
          muted
          loop
          playsinline
          preload="metadata"
          @loadedmetadata="onVideoMeta"
        />
        <span
          v-if="cover.media_type === 'video'"
          class="mosaic-badge absolute right-2 top-2"
        >
          <UIcon name="i-lucide-play" class="size-2.5" />
          <span v-if="duration" class="tabular-nums">{{ formatDuration(duration) }}</span>
        </span>
        <span v-else-if="item.media.length > 1" class="mosaic-badge absolute right-2 top-2">
          <UIcon name="i-lucide-copy" class="size-2.5" />
          <span class="tabular-nums">{{ item.media.length }}</span>
        </span>
      </template>

      <!-- Widget: the author's captured picture when there is one (cheap across a whole
           mosaic); otherwise the widget itself, running non-interactively. -->
      <template v-else-if="widget">
        <img
          v-if="widget.thumbnail"
          :src="widget.thumbnail"
          :alt="widget.title"
          class="absolute inset-0 h-full w-full object-cover"
          loading="lazy"
        >
        <CommunityWidgetPreview
          v-else
          :post-id="item.id"
          :artifact="widget"
          :backfill-post-id="backfillPostId"
          compact
          class="pointer-events-none absolute inset-0 h-full w-full"
        />
      </template>

      <!-- Link: the unfurled page's picture, or a palette card with its logo + title. -->
      <template v-else-if="link">
        <img
          v-if="link.thumbnailUrl"
          :src="link.thumbnailUrl"
          :alt="link.title ?? ''"
          class="absolute inset-0 h-full w-full object-cover"
          loading="lazy"
          referrerpolicy="no-referrer"
        >
        <div
          v-else
          class="absolute inset-0 flex flex-col p-3 text-white"
          :style="{ background: textTileBackground(item.id, item.author_accent_color) }"
        >
          <CommunityLinkProviderLogo :provider="link.provider" :icon-url="link.iconUrl" size="sm" tone="light" class="mb-1.5" />
          <p class="min-h-0 flex-1 overflow-hidden break-all text-[13px] font-semibold leading-5 drop-shadow-sm">
            {{ link.title || link.url }}
          </p>
        </div>
        <span v-if="link.thumbnailUrl" class="mosaic-badge absolute left-2 top-2">
          <CommunityLinkProviderLogo :provider="link.provider" :icon-url="link.iconUrl" size="xs" tone="light" />
          <span class="max-w-28 truncate">{{ link.siteName || linkArtifactDomain(link) }}</span>
        </span>
      </template>

      <!-- Text: a quote on its own colour — shorter copy, bigger type. -->
      <div
        v-else
        class="absolute inset-0 flex flex-col p-3.5 text-white"
        :style="{ background: textTileBackground(item.id, item.author_accent_color) }"
      >
        <UIcon name="i-lucide-quote" class="mb-1.5 size-4 shrink-0 text-white/60" />
        <p class="min-h-0 flex-1 overflow-hidden font-semibold drop-shadow-sm" :class="quote.fontClass">{{ quote.text }}</p>
      </div>

      <!-- Where a widget is filed. -->
      <span
        v-if="categoryChip"
        class="mosaic-badge mosaic-category absolute left-2 top-2"
        :style="{ '--chip-hue': String(categoryChip.hue) }"
        data-testid="mosaic-card-category"
      >
        <UIcon :name="categoryChip.icon" class="mosaic-category-icon size-3" />
        <span class="max-w-28 truncate">{{ categoryChip.label }}</span>
      </span>
      <span v-if="trending" class="mosaic-badge absolute bottom-2 left-2" :aria-label="t('community.trending.title')">
        <span aria-hidden="true">🔥</span>
      </span>

      <!-- Live reactions from everyone looking at this post. -->
      <CommunityReactionBurst :post-id="item.id" origin="center" scale="sm" :show-comments="false" />
    </div>

    <!-- Caption: what it is, who posted it, and the heart. -->
    <div class="flex items-center gap-2 px-2.5 py-2">
      <div class="min-w-0 flex-1">
        <p v-if="headline" class="truncate text-[12px] font-semibold leading-4 text-highlighted">{{ headline }}</p>
        <div class="flex min-w-0 items-center gap-1.5" :class="headline ? 'mt-0.5' : ''">
          <UAvatar :src="item.author_avatar_url ?? undefined" :alt="authorName" size="3xs" />
          <span class="truncate text-[11px] text-muted">{{ authorName }}</span>
          <span
            v-if="widget && item.install_count"
            class="shrink-0 text-[10px] tabular-nums text-dimmed"
          >· {{ t('community.artifact.installs', { n: compactCount(item.install_count) }) }}</span>
        </div>
      </div>

      <template v-if="interactions">
        <CommunityQuickReactTray :post-id="item.id" align="end" @select="onReaction">
          <button
            type="button"
            class="mosaic-like flex shrink-0 items-center gap-1 rounded-full px-1.5 py-1 text-[11px] font-semibold text-muted transition-colors hover:bg-elevated hover:text-highlighted"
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
        <button
          v-if="item.comment_count"
          type="button"
          class="flex shrink-0 items-center gap-1 rounded-full px-1.5 py-1 text-[11px] font-semibold text-muted transition-colors hover:bg-elevated hover:text-highlighted"
          :aria-label="t('account.profile.comment')"
          @click.stop.prevent="emit('comment')"
        >
          <UIcon name="i-lucide-message-circle" class="size-3.5" />
          <CommunityAnimatedCount :value="item.comment_count" />
        </button>
      </template>
      <span v-else-if="item.like_count" class="flex shrink-0 items-center gap-1 text-[11px] font-semibold text-muted">
        <UIcon name="i-lucide-heart" class="size-3.5" />
        <span class="tabular-nums">{{ compactCount(item.like_count) }}</span>
      </span>
    </div>
  </a>
</template>

<style scoped>
.mosaic-card {
  box-shadow: 0 1px 2px rgb(0 0 0 / 0.04);
  transition:
    box-shadow 200ms ease,
    opacity 380ms ease var(--d, 0ms),
    translate 480ms cubic-bezier(0.22, 1, 0.36, 1) var(--d, 0ms);
}

/* Static hover: a slightly stronger ring/shadow, no movement. */
.mosaic-card:hover {
  box-shadow:
    0 0 0 1px var(--ui-border-accented),
    0 6px 18px -10px rgb(0 0 0 / 0.35);
}

/* Cards deal in once, the first time they render. */
@starting-style {
  .mosaic-card {
    opacity: 0;
    translate: 0 10px;
  }
}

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

.mosaic-badge {
  display: inline-flex;
  align-items: center;
  gap: 0.25rem;
  height: 1.25rem;
  padding: 0 0.45rem;
  border-radius: 9999px;
  font-size: 10px;
  font-weight: 600;
  color: white;
  background: rgb(0 0 0 / 0.5);
  backdrop-filter: blur(6px);
  pointer-events: none;
}

.mosaic-category-icon {
  color: oklch(0.82 0.14 var(--chip-hue, 250));
}

.mosaic-like.is-liked {
  color: var(--ui-error);
}

.mosaic-like.is-liked .mosaic-like-heart {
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
  .mosaic-card {
    transition: none;
  }

  .mosaic-card--fresh,
  .mosaic-like--pop .mosaic-like-heart {
    animation: none;
  }
}
</style>

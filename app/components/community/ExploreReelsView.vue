<script setup lang="ts">
// TikTok-style one-post-at-a-time viewer over the same feed window the Explore
// mosaic renders — a vertical scroll-snap stack, full-bleed media, one post per
// screen. An IntersectionObserver tracks which slide is on screen (`activeId`)
// so exactly one video plays at a time (muted by default, browsers refuse
// unmuted autoplay); a second observer on the trailing sentinel pages the feed
// the same way ExploreGrid's own sentinel does. Comment taps and the follow
// button bubble straight back to the host (ExploreGrid already owns the
// desktop-modal / mobile-permalink split via `openPost`).
import { notify } from '~/utils/notify'
import { publicPostUrl } from '~/utils/community/postUrl'
import { linkArtifactDomain, parsePostLinkArtifact } from '~/utils/community/postLink'
import { PROFILE_POST_INTERACTIONS_KEY } from '~/composables/account/useProfilePostInteractions'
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
  (e: 'open-post', post: CommunityFeedItem): void
  (e: 'close'): void
}>()

const { t } = useI18n({ useScope: 'global' })
const interactions = inject(PROFILE_POST_INTERACTIONS_KEY, null)

const scroller = useTemplateRef<HTMLElement>('scroller')
const sentinel = useTemplateRef<HTMLElement>('sentinel')

const activeId = ref<string | null>(null)
const muted = ref(true)

const slideEls = new Map<string, HTMLElement>()
const videoEls = new Map<string, HTMLVideoElement>()
let slideObserver: IntersectionObserver | null = null
let sentinelObserver: IntersectionObserver | null = null

function setSlideRef(id: string, el: Element | null) {
  if (el) {
    slideEls.set(id, el as HTMLElement)
    slideObserver?.observe(el)
  } else {
    slideEls.delete(id)
  }
}

function setVideoRef(id: string, el: Element | null) {
  if (el) videoEls.set(id, el as HTMLVideoElement)
  else videoEls.delete(id)
}

function syncVideoPlayback() {
  for (const [id, video] of videoEls) {
    video.muted = muted.value
    if (id === activeId.value) void video.play().catch(() => {})
    else video.pause()
  }
}

watch(activeId, syncVideoPlayback)
watch(muted, syncVideoPlayback)

function toggleMuted() {
  muted.value = !muted.value
}

function onKeydown(event: KeyboardEvent) {
  if (event.key === 'Escape') {
    emit('close')
    return
  }
  const forward = event.key === 'ArrowDown' || event.key === 'PageDown'
  const backward = event.key === 'ArrowUp' || event.key === 'PageUp'
  if (!forward && !backward) return
  event.preventDefault()
  const ids = props.items.map((item) => item.id)
  const index = activeId.value ? ids.indexOf(activeId.value) : 0
  const nextId = ids[index + (forward ? 1 : -1)]
  if (nextId) slideEls.get(nextId)?.scrollIntoView({ behavior: 'smooth', block: 'start' })
}

onMounted(() => {
  window.addEventListener('keydown', onKeydown)
  if (!scroller.value || typeof IntersectionObserver === 'undefined') return

  slideObserver = new IntersectionObserver((entries) => {
    const mostVisible = entries
      .filter((entry) => entry.isIntersecting)
      .sort((a, b) => b.intersectionRatio - a.intersectionRatio)[0]
    if (mostVisible) activeId.value = (mostVisible.target as HTMLElement).dataset.postId ?? null
  }, { root: scroller.value, threshold: [0.6] })
  for (const el of slideEls.values()) slideObserver.observe(el)

  sentinelObserver = new IntersectionObserver((entries) => {
    if (entries.some((entry) => entry.isIntersecting) && !props.loading && !props.loadingMore && !props.done) {
      emit('load-more')
    }
  }, { root: scroller.value, rootMargin: '400px' })
  watch(sentinel, (el, prev) => {
    if (prev) sentinelObserver?.unobserve(prev)
    if (el) sentinelObserver?.observe(el)
  }, { immediate: true })
})

onBeforeUnmount(() => {
  window.removeEventListener('keydown', onKeydown)
  slideObserver?.disconnect()
  sentinelObserver?.disconnect()
  for (const video of videoEls.values()) video.pause()
})

function authorName(item: CommunityFeedItem): string {
  return item.author_display_name || item.author_username || t('community.post.unnamed')
}

function excerpt(body: string | null): string {
  return (body ?? '').replace(/\s+/g, ' ').trim()
}

function cover(item: CommunityFeedItem): ProfileFeedMedia | null {
  return item.media[0] ?? null
}

function linkTile(item: CommunityFeedItem) {
  return item.kind === 'link' ? parsePostLinkArtifact(item.artifact) : null
}

function hasCaption(item: CommunityFeedItem): boolean {
  return !!cover(item) || !!linkTile(item)?.thumbnailUrl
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

async function onLike(item: CommunityFeedItem) {
  if (!interactions) return
  const { error } = await interactions.toggleLike(item)
  if (error && error !== 'notSignedIn') {
    notify({ level: 'error', title: t('community.actions.likeFailed') })
  }
}
</script>

<template>
  <div class="relative h-full w-full bg-black">
    <button
      type="button"
      class="absolute left-2 top-2 z-20 flex size-9 items-center justify-center rounded-full bg-black/40 text-white backdrop-blur-sm transition-colors hover:bg-black/60"
      :aria-label="t('community.explore.backToGrid')"
      @click="emit('close')"
    >
      <UIcon name="i-lucide-chevron-left" class="size-5" />
    </button>
    <button
      v-if="items.length"
      type="button"
      class="absolute right-2 top-2 z-20 flex size-9 items-center justify-center rounded-full bg-black/40 text-white backdrop-blur-sm transition-colors hover:bg-black/60"
      :aria-label="muted ? t('community.explore.unmute') : t('community.explore.mute')"
      @click="toggleMuted"
    >
      <UIcon :name="muted ? 'i-lucide-volume-x' : 'i-lucide-volume-2'" class="size-5" />
    </button>

    <div v-if="loading && !items.length" class="flex h-full items-center justify-center">
      <UIcon name="i-lucide-loader-circle" class="size-8 animate-spin text-white/60" />
    </div>

    <div v-else-if="!items.length" class="flex h-full flex-col items-center justify-center gap-2 p-8 text-center">
      <UIcon name="i-lucide-video" class="size-8 text-white/40" />
      <p class="text-sm text-white/70">{{ emptyText }}</p>
    </div>

    <div v-else ref="scroller" class="reels-scroller h-full w-full snap-y snap-mandatory overflow-y-scroll overscroll-y-contain">
      <section
        v-for="item in items"
        :key="item.id"
        :ref="(el) => setSlideRef(item.id, el as Element | null)"
        :data-post-id="item.id"
        class="relative flex h-full w-full snap-start snap-always items-center justify-center"
      >
        <!-- Photo / video cover -->
        <template v-if="cover(item)">
          <img
            v-if="cover(item)!.media_type === 'image'"
            :src="cover(item)!.url"
            :alt="excerpt(item.body) || authorName(item)"
            class="absolute inset-0 h-full w-full object-cover"
          >
          <video
            v-else
            :ref="(el) => setVideoRef(item.id, el as Element | null)"
            :src="cover(item)!.url"
            class="absolute inset-0 h-full w-full bg-black object-cover"
            :muted="muted"
            loop
            playsinline
            preload="metadata"
            @click="toggleMuted"
          />
        </template>

        <!-- Widget tile: live (non-interactive) preview -->
        <div v-else-if="item.kind === 'widget' && item.artifact" class="absolute inset-0">
          <CommunityWidgetPreview :post-id="item.id" :artifact="item.artifact" class="pointer-events-none h-full w-full" />
        </div>

        <!-- Link tile -->
        <template v-else-if="linkTile(item)">
          <img
            v-if="linkTile(item)!.thumbnailUrl"
            :src="linkTile(item)!.thumbnailUrl"
            :alt="linkTile(item)!.title ?? ''"
            class="absolute inset-0 h-full w-full object-cover"
            referrerpolicy="no-referrer"
          >
          <div v-else class="absolute inset-0 flex flex-col items-center justify-center gap-3 bg-gradient-to-br from-primary/25 via-neutral-900 to-black p-10 text-center">
            <CommunityLinkProviderLogo
              :provider="linkTile(item)!.provider"
              :icon-url="linkTile(item)!.iconUrl"
              size="lg"
              tone="light"
            />
            <p class="max-w-sm text-xl font-medium leading-8 text-white">{{ linkTile(item)!.title || linkTile(item)!.url }}</p>
            <p class="text-xs text-white/60">{{ linkTile(item)!.siteName || linkArtifactDomain(linkTile(item)!) }}</p>
          </div>
        </template>

        <!-- Text tile -->
        <div v-else class="absolute inset-0 flex flex-col items-center justify-center gap-3 bg-gradient-to-br from-primary/25 via-neutral-900 to-black p-10 text-center">
          <UIcon name="i-lucide-quote" class="size-6 text-white/50" />
          <p class="max-w-sm text-xl font-medium leading-8 text-white">{{ excerpt(item.body) }}</p>
        </div>

        <!-- Author + caption -->
        <div class="absolute inset-x-0 bottom-0 z-10 bg-gradient-to-t from-black/80 via-black/30 to-transparent p-4 pb-6 pr-20">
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
          <p v-if="hasCaption(item) && excerpt(item.body)" class="mt-1.5 line-clamp-2 text-sm text-white/90">
            {{ excerpt(item.body) }}
          </p>
        </div>

        <!-- Action rail -->
        <div class="absolute bottom-24 right-2 z-10 flex flex-col items-center gap-4">
          <button
            v-if="interactions"
            type="button"
            class="reel-action reel-like flex flex-col items-center gap-1 text-white"
            :class="{ 'is-liked': interactions.isLiked(item.id) }"
            :aria-label="interactions.isLiked(item.id) ? t('community.actions.unlike') : t('community.actions.like')"
            @click="onLike(item)"
          >
            <UIcon name="i-lucide-heart" class="reel-like-heart size-7 drop-shadow" />
            <span class="text-xs font-medium tabular-nums drop-shadow">{{ item.like_count }}</span>
          </button>
          <button
            type="button"
            class="reel-action flex flex-col items-center gap-1 text-white"
            :aria-label="t('account.profile.comment')"
            @click="emit('open-post', item)"
          >
            <UIcon name="i-lucide-message-circle" class="size-7 drop-shadow" />
            <span class="text-xs font-medium tabular-nums drop-shadow">{{ item.comment_count }}</span>
          </button>
          <CommunityShareMenu :url="sharePayload(item).url" :text="sharePayload(item).text" :title="sharePayload(item).title">
            <button type="button" class="reel-action flex flex-col items-center gap-1 text-white" :aria-label="t('community.share.share')">
              <UIcon name="i-lucide-share-2" class="size-7 drop-shadow" />
            </button>
          </CommunityShareMenu>
        </div>
      </section>

      <div ref="sentinel" class="h-px" />
      <div v-if="loadingMore" class="flex h-24 items-center justify-center">
        <UIcon name="i-lucide-loader-circle" class="size-5 animate-spin text-white/60" />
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
}

@media (prefers-reduced-motion: reduce) {
  .reel-action,
  .reel-action:hover,
  .reel-action:active {
    transition: none;
    transform: none;
  }
}
</style>

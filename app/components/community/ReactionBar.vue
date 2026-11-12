<script setup lang="ts">
// The shared like / comment / reaction row — the post card, the profile activity
// tile, the asset page.
//
//  - Heart: tap to like (the heart pops and a little trio of hearts flies off; the
//    card's ReactionBurst plays the big flourish). Hover it for a beat — or
//    long-press on touch — and the quick-reaction tray floats up.
//  - Comment toggle with its live count.
//  - The reaction summary: top three emoji stacked + the total, rolling as it
//    changes; tap for every reaction and who left it.
//  - React button (smile-plus): the same tray on click, for anyone who never hovers.
//
// Reads/writes through the injected interactions store — writes are auth-gated
// there (signed-out taps open the signup modal).
import { notify } from '~/utils/notify'
import { compactCount } from '~/marketplace/cardStats'
import { PROFILE_POST_INTERACTIONS_KEY, type InteractionPost } from '~/composables/account/useProfilePostInteractions'
import { useCommunityLive } from '~/composables/community/useCommunityLive'

const props = withDefaults(defineProps<{
  /** Mutable post reference — toggleLike bumps its like_count in place. */
  post: InteractionPost
  /** Renders the comment toggle when set (null hides it). */
  commentCount?: number | null
  /** Distinct viewers who opened the post. Read-only. Rendered whenever supplied,
   *  0 included (a chip that appears only past a threshold reads as a glitch);
   *  null means "this surface has no count to show" and hides it. */
  viewCount?: number | null
  commentsActive?: boolean
  size?: 'xs' | '3xs'
  /** Inline the like count in the button. The post card shows it through the
   *  likers popover in the after-like slot instead. */
  showLikeCount?: boolean
  /** The reaction summary (stack + total). */
  showChips?: boolean
}>(), {
  commentCount: null,
  viewCount: null,
  commentsActive: false,
  size: 'xs',
  showLikeCount: false,
  showChips: true
})

const emit = defineEmits<{ comments: [] }>()

const { t } = useI18n({ useScope: 'global' })
const interactions = inject(PROFILE_POST_INTERACTIONS_KEY, null)
const live = useCommunityLive()

const reactionPickerOpen = ref(false)
const heartBursts = ref<Array<{ id: number, offset: string, delay: string, rotate: string }>>([])
let heartBurstSeq = 0

const likedByViewer = computed(() => interactions?.isLiked(props.post.id) ?? false)

function playHeartBurst() {
  const burst = [
    { id: ++heartBurstSeq, offset: '-0.35rem', delay: '0ms', rotate: '-14deg' },
    { id: ++heartBurstSeq, offset: '0.15rem', delay: '45ms', rotate: '10deg' },
    { id: ++heartBurstSeq, offset: '0.55rem', delay: '85ms', rotate: '22deg' }
  ]
  const ids = new Set(burst.map((entry) => entry.id))
  heartBursts.value.push(...burst)
  window.setTimeout(() => {
    heartBursts.value = heartBursts.value.filter((entry) => !ids.has(entry.id))
  }, 900)
}

async function onLikeClick() {
  if (!interactions) return
  const willLike = !likedByViewer.value
  const { error } = await interactions.toggleLike(props.post)
  if (error && error !== 'notSignedIn') {
    notify({ level: 'error', title: t('community.actions.likeFailed') })
    return
  }
  if (!willLike || error) return
  playHeartBurst()
  live.burst(props.post.id, 'like', '❤️')
}

async function onReactionClick(emoji: string) {
  if (!interactions) return
  const had = interactions.hasViewerReaction(props.post.id, emoji)
  const { error } = await interactions.toggleReaction(props.post.id, emoji)
  if (error && error !== 'notSignedIn') {
    notify({ level: 'error', title: t('account.profile.reactFailed') })
    return
  }
  if (!error && !had) live.burst(props.post.id, 'react', emoji)
}

/** A double-tap on the media: like (never unlike) through the same path, with
 *  the heart bursting from the middle of the post. */
async function likeOnce() {
  if (!interactions) return
  if (!likedByViewer.value) {
    const { error } = await interactions.toggleLike(props.post)
    if (error) {
      if (error !== 'notSignedIn') notify({ level: 'error', title: t('community.actions.likeFailed') })
      return
    }
    playHeartBurst()
  }
  live.burst(props.post.id, 'like', '❤️', 'center')
}

defineExpose({ likeOnce })
</script>

<template>
  <div class="reaction-bar flex flex-wrap items-center gap-0.5">
    <CommunityQuickReactTray :post-id="post.id" @select="onReactionClick">
      <UButton
        :color="likedByViewer ? 'error' : 'neutral'"
        variant="ghost"
        :size="size"
        class="like-button relative overflow-visible rounded-full"
        :class="{ 'is-liked': likedByViewer }"
        :aria-label="likedByViewer ? t('community.actions.unlike') : t('community.actions.like')"
        @click="onLikeClick"
      >
        <span class="heart-burst-layer" aria-hidden="true">
          <!-- A shockwave from the heart, once per tap (keyed to the burst). -->
          <span
            v-for="burst in heartBursts.slice(0, 1)"
            :key="`ring-${burst.id}`"
            class="like-ring"
            :class="size === 'xs' ? 'size-[1.125rem]' : 'size-3.5'"
          />
          <UIcon
            v-for="burst in heartBursts"
            :key="burst.id"
            name="i-lucide-heart"
            class="heart-burst"
            :class="size === 'xs' ? 'size-3.5' : 'size-3'"
            :style="{ '--heart-offset': burst.offset, '--heart-rotate': burst.rotate, animationDelay: burst.delay }"
          />
        </span>
        <UIcon name="i-lucide-heart" class="like-heart" :class="size === 'xs' ? 'size-[1.125rem]' : 'size-3.5'" />
        <CommunityAnimatedCount v-if="showLikeCount" :value="post.like_count" :class="size === 'xs' ? 'text-xs' : ''" />
      </UButton>
    </CommunityQuickReactTray>
    <slot name="after-like" />
    <UButton
      v-if="commentCount != null"
      icon="i-lucide-message-circle"
      :color="commentsActive ? 'primary' : 'neutral'"
      variant="ghost"
      :size="size"
      class="rounded-full"
      :aria-label="t('account.profile.comment')"
      @click="emit('comments')"
    >
      <CommunityAnimatedCount :value="commentCount" :class="size === 'xs' ? 'text-xs' : ''" />
    </UButton>
    <UPopover v-model:open="reactionPickerOpen" :content="{ side: 'top', align: 'start' }" :ui="{ content: 'rounded-full' }">
      <UButton
        icon="i-lucide-smile-plus"
        color="neutral"
        variant="ghost"
        :size="size"
        class="rounded-full"
        :aria-label="t('account.profile.react')"
      />
      <template #content>
        <CommunityReactionTray
          :post-id="post.id"
          @select="(emoji: string) => { reactionPickerOpen = false; onReactionClick(emoji) }"
        />
      </template>
    </UPopover>
    <CommunityReactionSummary v-if="showChips" :post-id="post.id" :size="size === 'xs' ? 'xs' : 'sm'" />
    <UTooltip v-if="viewCount != null" :text="t('community.stats.viewsHint')">
      <span
        class="flex items-center gap-1 px-1.5 text-dimmed"
        :class="size === 'xs' ? 'text-xs' : 'text-[11px]'"
        :aria-label="t('community.stats.views', { n: compactCount(viewCount) }, viewCount)"
      >
        <UIcon name="i-lucide-eye" :class="size === 'xs' ? 'size-4' : 'size-3.5'" />
        <span class="tabular-nums">{{ compactCount(viewCount) }}</span>
      </span>
    </UTooltip>
    <slot name="trailing" />
  </div>
</template>

<style scoped>
.like-button {
  transition: color 160ms ease, transform 160ms ease;
}

.like-button:active {
  transform: scale(0.9);
}

.like-button.is-liked .like-heart {
  animation: heart-pop 420ms cubic-bezier(0.2, 1.7, 0.36, 1);
  fill: currentColor;
}

.heart-burst-layer {
  pointer-events: none;
  position: absolute;
  inset: 0;
}

.heart-burst {
  position: absolute;
  left: 0.55rem;
  top: 0.35rem;
  color: var(--ui-error);
  fill: currentColor;
  opacity: 0;
  transform: translateY(0) scale(0.4) rotate(0deg);
  animation: heart-fly 820ms ease-out forwards;
}

.like-ring {
  position: absolute;
  left: 0.55rem;
  top: 0.35rem;
  border-radius: 9999px;
  border: 2px solid var(--ui-error);
  opacity: 0;
  animation: like-ring 600ms cubic-bezier(0.22, 1, 0.36, 1) forwards;
}

@keyframes like-ring {
  0% {
    opacity: 0.9;
    transform: scale(0.4);
  }
  100% {
    opacity: 0;
    transform: scale(2.4);
    border-width: 0.5px;
  }
}

@keyframes heart-pop {
  0% {
    transform: scale(1);
  }
  42% {
    transform: scale(1.45) rotate(-8deg);
  }
  68% {
    transform: scale(0.88) rotate(5deg);
  }
  100% {
    transform: scale(1) rotate(0deg);
  }
}

@keyframes heart-fly {
  0% {
    opacity: 0;
    transform: translate(0, 0) scale(0.4) rotate(-12deg);
  }
  18% {
    opacity: 1;
  }
  100% {
    opacity: 0;
    transform: translate(var(--heart-offset), -2.25rem) scale(1.25) rotate(var(--heart-rotate));
  }
}

@media (prefers-reduced-motion: reduce) {
  .like-button.is-liked .like-heart {
    animation: none;
  }

  .heart-burst,
  .like-ring {
    animation: none;
  }
}
</style>

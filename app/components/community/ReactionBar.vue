<script setup lang="ts">
// The shared like / comment / emoji-reaction row. One implementation for the
// feed post card and the profile activity tile (previously duplicated in both):
// like button with the heart-pop + 3-heart burst animation, optional comment
// toggle, the PROFILE_REACTION_EMOJIS popover, and the aggregate reaction
// chips. Reads/writes through the injected interactions store — writes are
// auth-gated there (signed-out taps open the signup modal).
import { notify } from '~/utils/notify'
import { compactCount } from '~/marketplace/cardStats'
import {
  PROFILE_POST_INTERACTIONS_KEY,
  PROFILE_REACTION_EMOJIS,
  type InteractionPost
} from '~/composables/account/useProfilePostInteractions'

const props = withDefaults(defineProps<{
  /** Mutable post reference — toggleLike bumps its like_count in place. */
  post: InteractionPost
  /** Renders the comment toggle when set (null hides it). */
  commentCount?: number | null
  /** Distinct viewers who opened the post. Read-only — there is nothing to click.
   *  Rendered whenever it is supplied, 0 included: it sits beside the like and
   *  comment counts, which have always shown their zeroes, and a chip that
   *  appears only past some threshold reads as a glitch rather than as a fact.
   *  null means "this surface has no count to show" and hides it. */
  viewCount?: number | null
  commentsActive?: boolean
  size?: 'xs' | '3xs'
  /** Inline the like count in the button (the activity-tile look; the post
   *  card shows the count via the likers popover in the after-like slot). */
  showLikeCount?: boolean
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

const reactionPickerOpen = ref(false)
// Nested popover: the quick row opens the full catalogue rather than replacing it,
// so the common case stays one click and the long tail is two.
const fullPickerOpen = ref(false)
const heartBursts = ref<Array<{ id: number, offset: string, delay: string, rotate: string }>>([])
let heartBurstSeq = 0

const likedByViewer = computed(() => interactions?.isLiked(props.post.id) ?? false)
const reactionChips = computed(() => interactions?.topReactions(props.post.id) ?? [])

async function onLikeClick() {
  if (!interactions) return
  const willLike = !likedByViewer.value
  const { error } = await interactions.toggleLike(props.post)
  if (error && error !== 'notSignedIn') {
    notify({ level: 'error', title: t('community.actions.likeFailed') })
    return
  }
  if (!willLike || error) return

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

async function onReactionClick(emoji: string) {
  if (!interactions) return
  const { error } = await interactions.toggleReaction(props.post.id, emoji)
  if (error && error !== 'notSignedIn') {
    notify({ level: 'error', title: t('account.profile.reactFailed') })
  }
}
</script>

<template>
  <div class="flex flex-wrap items-center gap-1">
    <UButton
      :color="likedByViewer ? 'error' : 'neutral'"
      variant="ghost"
      :size="size"
      class="like-button relative overflow-visible"
      :class="{ 'is-liked': likedByViewer }"
      :aria-label="likedByViewer ? t('community.actions.unlike') : t('community.actions.like')"
      @click="onLikeClick"
    >
      <span class="heart-burst-layer" aria-hidden="true">
        <UIcon
          v-for="burst in heartBursts"
          :key="burst.id"
          name="i-lucide-heart"
          class="heart-burst"
          :class="size === 'xs' ? 'size-3.5' : 'size-3'"
          :style="{ '--heart-offset': burst.offset, '--heart-rotate': burst.rotate, animationDelay: burst.delay }"
        />
      </span>
      <UIcon name="i-lucide-heart" class="like-heart" :class="size === 'xs' ? 'size-4' : 'size-3.5'" />
      <span v-if="showLikeCount" class="tabular-nums">{{ post.like_count }}</span>
    </UButton>
    <slot name="after-like" />
    <UButton
      v-if="commentCount != null"
      icon="i-lucide-message-circle"
      :color="commentsActive ? 'primary' : 'neutral'"
      variant="ghost"
      :size="size"
      :aria-label="t('account.profile.comment')"
      @click="emit('comments')"
    >
      <span class="tabular-nums" :class="size === 'xs' ? 'text-xs' : ''">{{ commentCount }}</span>
    </UButton>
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
    <UPopover v-model:open="reactionPickerOpen" :content="{ side: 'top', align: 'start' }">
      <UButton
        icon="i-lucide-smile-plus"
        color="neutral"
        variant="ghost"
        :size="size"
        :aria-label="t('account.profile.react')"
      />
      <template #content>
        <!-- The handful people actually reach for, then the whole catalogue. Six
             emoji was a menu, not a vocabulary: anything you wanted to say that
             wasn't 👍❤️🔥😂😮🎉 simply could not be said. The full picker is the DM
             one (grouped, with per-device recents) — reactions are reactions, and a
             second implementation of "pick an emoji" would drift from the first. -->
        <div class="flex items-center gap-0.5 p-1">
          <button
            v-for="emoji in PROFILE_REACTION_EMOJIS"
            :key="emoji"
            type="button"
            class="flex size-8 items-center justify-center rounded-md text-lg transition-colors hover:bg-elevated"
            :class="interactions?.hasViewerReaction(post.id, emoji) ? 'bg-primary/15 ring-1 ring-primary/30' : ''"
            :aria-label="t('account.profile.reactWith', { emoji })"
            @click="onReactionClick(emoji); reactionPickerOpen = false"
          >
            {{ emoji }}
          </button>
          <span class="mx-0.5 h-6 w-px bg-default" aria-hidden="true" />
          <AccountMessagesEmojiPicker
            v-model:open="fullPickerOpen"
            :stickers="false"
            side="top"
            align="end"
            @select="(value: string) => { onReactionClick(value); fullPickerOpen = false; reactionPickerOpen = false }"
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
    <div v-if="showChips && reactionChips.length" class="ml-1 flex flex-wrap items-center gap-1">
      <!-- Hover a chip to see WHO reacted; clicking keeps its toggle role. -->
      <CommunityReactionPeople
        v-for="chip in reactionChips"
        :key="chip.emoji"
        :post-id="post.id"
        :emoji="chip.emoji"
        :count="chip.count"
      >
        <button
          type="button"
          class="inline-flex items-center gap-0.5 rounded-full border border-default bg-elevated/40 px-1.5 py-0.5 text-[11px] transition-colors hover:bg-elevated"
          :class="interactions?.hasViewerReaction(post.id, chip.emoji) ? 'border-primary/40 bg-primary/10' : ''"
          @click="onReactionClick(chip.emoji)"
        >
          <span>{{ chip.emoji }}</span>
          <span class="tabular-nums text-dimmed">{{ chip.count }}</span>
        </button>
      </CommunityReactionPeople>
    </div>
    <slot name="trailing" />
  </div>
</template>

<style scoped>
.like-button {
  transition: color 160ms ease, transform 160ms ease;
}

.like-button:active {
  transform: scale(0.92);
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

  .heart-burst {
    animation: none;
  }
}
</style>

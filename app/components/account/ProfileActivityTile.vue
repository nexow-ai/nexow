<script setup lang="ts">
// A single tile in the public-profile "Community" mosaic. Renders one activity —
// a post the profile shared, a comment they wrote, or a post they liked — with a
// snapshot of the target post so it reads standalone. The actor (avatar + name in
// the header) is always the profile being viewed; the target post's author is
// linked out when it's someone else's post.
import { notify } from '~/utils/notify'
import { countryFlagEmoji } from '~/utils/profile/country'
import { profileAccentRingStyle } from '~/utils/profile/accent'
import {
  PROFILE_POST_INTERACTIONS_KEY,
  PROFILE_REACTION_EMOJIS
} from '~/composables/account/useProfilePostInteractions'
import { scopedThemeVarsFromSnapshot } from '~/utils/appearance/scopedTheme'
import type { ProfileActivityItem, ProfileFeedMedia } from '~/types/profileFeed'

const props = withDefaults(defineProps<{
  item: ProfileActivityItem
  ownerName: string
  ownerUsername?: string | null
  ownerAvatar?: string | null
  ownerAccentColor?: string | null
  interactive?: boolean
}>(), {
  ownerUsername: null,
  ownerAvatar: null,
  ownerAccentColor: null,
  interactive: false
})

const { t } = useI18n({ useScope: 'global' })
const interactions = inject(PROFILE_POST_INTERACTIONS_KEY, null)

const showComments = ref(false)
const reactionPickerOpen = ref(false)
const heartBursts = ref<Array<{ id: number, offset: string, delay: string, rotate: string }>>([])
let heartBurstSeq = 0

const showInteractions = computed(() => props.interactive && !!interactions)
const likedByViewer = computed(() => interactions?.isLiked(props.item.post_id) ?? false)
const reactionChips = computed(() => interactions?.topReactions(props.item.post_id) ?? [])

const ownerAccentStyle = computed(() => profileAccentRingStyle(props.ownerAccentColor))
const ownerPath = computed(() => props.ownerUsername ? `/${props.ownerUsername}` : '')
const authorAccentStyle = computed(() => profileAccentRingStyle(props.item.author_accent_color))
const authorCountryEmoji = computed(() => countryFlagEmoji(props.item.author_country_code))
// Tile renders in the target post author's profile theme (viewer's mode half).
const { activeKey } = useAppearance()
const tileThemeVars = computed(() => scopedThemeVarsFromSnapshot(props.item.author_profile_theme, activeKey.value, { surface: 'profile' }))

const authorName = computed(() =>
  props.item.author_display_name || props.item.author_username || t('account.profile.community.someone')
)
const authorPath = computed(() =>
  props.item.author_username ? `/${props.item.author_username}` : ''
)

const cover = computed<ProfileFeedMedia | null>(() => props.item.media[0] ?? null)
const extraMedia = computed(() => Math.max(0, props.item.media.length - 1))
const isWidget = computed(() => props.item.post_kind === 'widget')

const typeMeta = computed(() => {
  switch (props.item.activity_type) {
    case 'comment':
      return { icon: 'i-lucide-message-circle', color: 'text-primary' }
    case 'like':
      return { icon: 'i-lucide-heart', color: 'text-error' }
    default:
      return { icon: 'i-lucide-square-pen', color: 'text-success' }
  }
})

const actionText = computed(() => {
  const name = authorName.value
  switch (props.item.activity_type) {
    case 'comment':
      return props.item.is_own_post
        ? t('account.profile.community.action.commentOwn')
        : t('account.profile.community.action.commentOn', { name })
    case 'like':
      return props.item.is_own_post
        ? t('account.profile.community.action.likeOwn')
        : t('account.profile.community.action.like', { name })
    default:
      return t('account.profile.community.action.post')
  }
})

// Show the target post as a quoted reference on comment tiles, and on like tiles
// for someone else's post — i.e. whenever the post itself isn't the headline.
const showPostQuote = computed(() =>
  props.item.activity_type === 'comment'
  || (props.item.activity_type === 'like' && !props.item.is_own_post)
)

function relativeTime(value: string): string {
  const then = Date.parse(value)
  if (Number.isNaN(then)) return ''
  const secs = Math.max(0, Math.round((Date.now() - then) / 1000))
  if (secs < 60) return t('community.time.now')
  const mins = Math.floor(secs / 60)
  if (mins < 60) return `${mins}m`
  const hours = Math.floor(mins / 60)
  if (hours < 24) return `${hours}h`
  const days = Math.floor(hours / 24)
  if (days < 7) return `${days}d`
  return new Date(then).toLocaleDateString()
}

async function onLikeClick() {
  if (!interactions) return
  const willLike = !likedByViewer.value
  const target = { id: props.item.post_id, like_count: props.item.like_count }
  const { error } = await interactions.toggleLike(target)
  props.item.like_count = target.like_count
  if (error && error !== 'notSignedIn') {
    notify({ level: 'error', title: t('community.actions.likeFailed') })
    return
  }
  if (!willLike) return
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
  const { error } = await interactions.toggleReaction(props.item.post_id, emoji)
  if (error && error !== 'notSignedIn') {
    notify({ level: 'error', title: t('account.profile.reactFailed') })
  }
}
</script>

<template>
  <article
    class="mb-3 break-inside-avoid overflow-hidden rounded-lg border border-default bg-elevated/25 transition-colors hover:border-primary/40"
    :style="tileThemeVars"
  >
    <div class="flex items-center gap-2 px-3 pt-3">
      <component
        :is="ownerPath ? 'NuxtLink' : 'span'"
        :to="ownerPath || undefined"
        class="shrink-0 rounded-full"
        :style="ownerAccentStyle"
      >
        <UAvatar
          :src="ownerAvatar ?? undefined"
          :alt="ownerName"
          size="2xs"
          class="rounded-full"
        />
      </component>
      <div class="flex min-w-0 flex-1 items-center gap-1 text-[11px] leading-tight text-dimmed">
        <UIcon :name="typeMeta.icon" class="size-3.5 shrink-0" :class="typeMeta.color" />
        <span class="min-w-0 truncate">
          <component
            :is="ownerPath ? 'NuxtLink' : 'span'"
            :to="ownerPath || undefined"
            class="font-medium text-muted hover:underline"
          >
            {{ ownerName }}
          </component>
          {{ ' ' }}
          <template v-if="showPostQuote && authorPath && !item.is_own_post">
            {{ item.activity_type === 'comment' ? $t('account.profile.community.action.commentPrefix') : $t('account.profile.community.action.likePrefix') }}
            <NuxtLink :to="authorPath" class="font-medium text-primary hover:underline">@{{ item.author_username }}</NuxtLink>
          </template>
          <template v-else>{{ actionText }}</template>
        </span>
        <span class="shrink-0">· {{ relativeTime(item.activity_at) }}</span>
      </div>
    </div>

    <!-- Comment the profile wrote -->
    <p
      v-if="item.activity_type === 'comment' && item.comment_body"
      class="whitespace-pre-wrap px-3 pt-2 text-sm leading-6 text-default"
    >
      {{ item.comment_body }}
    </p>

    <!-- Headline post body (post tiles + own-post likes) -->
    <p
      v-if="!showPostQuote && item.post_body"
      class="whitespace-pre-wrap px-3 pt-2 text-sm leading-6 text-default"
      :class="{ 'line-clamp-6': item.activity_type !== 'post' }"
    >
      {{ item.post_body }}
    </p>

    <!-- Quoted target post (comment tiles + others' likes) -->
    <div
      v-if="showPostQuote"
      class="mx-3 mt-2 rounded-lg border border-default bg-default/60 px-2.5 py-2"
    >
      <div class="mb-1 flex items-center gap-1 text-[11px] text-dimmed">
        <NuxtLink v-if="authorPath" :to="authorPath" class="shrink-0 rounded-full" :style="authorAccentStyle">
          <UAvatar :src="item.author_avatar_url ?? undefined" :alt="authorName" size="3xs" class="rounded-full" />
        </NuxtLink>
        <UAvatar v-else :src="item.author_avatar_url ?? undefined" :alt="authorName" size="3xs" class="rounded-full" :style="authorAccentStyle" />
        <NuxtLink v-if="authorPath" :to="authorPath" class="min-w-0 truncate font-medium text-muted hover:underline">{{ authorName }}</NuxtLink>
        <span v-else class="min-w-0 truncate font-medium text-muted">{{ authorName }}</span>
        <span class="shrink-0">{{ authorCountryEmoji }}</span>
      </div>
      <p v-if="item.post_body" class="line-clamp-3 whitespace-pre-wrap text-xs leading-5 text-muted">{{ item.post_body }}</p>
      <p v-else-if="isWidget" class="flex items-center gap-1 text-xs text-muted">
        <UIcon name="i-lucide-box" class="size-3.5 text-primary" />{{ $t('account.profile.community.widget') }}
      </p>
    </div>

    <!-- Media cover -->
    <div v-if="cover" class="relative mt-2.5">
      <img
        v-if="cover.media_type === 'image'"
        :src="cover.url"
        :alt="`${ownerName} media`"
        class="max-h-72 w-full object-cover"
        loading="lazy"
      >
      <div v-else class="relative">
        <video :src="cover.url" class="max-h-72 w-full bg-black object-cover" preload="metadata" muted playsinline />
        <span class="absolute inset-0 flex items-center justify-center">
          <UIcon name="i-lucide-play" class="size-8 text-white/90 drop-shadow" />
        </span>
      </div>
      <span
        v-if="extraMedia"
        class="absolute bottom-1.5 right-1.5 rounded-full bg-black/60 px-1.5 py-0.5 text-[10px] font-medium text-white"
      >+{{ extraMedia }}</span>
    </div>

    <!-- Widget chip for headline widget posts with no media -->
    <div
      v-else-if="isWidget && !showPostQuote"
      class="mx-3 mt-2.5 flex items-center gap-1.5 rounded-lg border border-default bg-elevated/40 px-2.5 py-2 text-xs text-muted"
    >
      <UIcon name="i-lucide-box" class="size-4 shrink-0 text-primary" />
      <span class="truncate">{{ $t('account.profile.community.widget') }}</span>
    </div>

    <!-- Interaction counts -->
    <div class="flex flex-wrap items-center gap-1 px-3 pb-3 pt-2 text-[11px] text-dimmed">
      <template v-if="showInteractions">
        <UButton
          :color="likedByViewer ? 'error' : 'neutral'"
          variant="ghost"
          size="3xs"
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
              class="heart-burst size-3"
              :style="{ '--heart-offset': burst.offset, '--heart-rotate': burst.rotate, animationDelay: burst.delay }"
            />
          </span>
          <UIcon name="i-lucide-heart" class="like-heart size-3.5" />
          <span class="tabular-nums">{{ item.like_count }}</span>
        </UButton>
        <UButton
          icon="i-lucide-message-circle"
          :color="showComments ? 'primary' : 'neutral'"
          variant="ghost"
          size="3xs"
          :aria-label="t('account.profile.comment')"
          @click="showComments = !showComments"
        >
          <span class="tabular-nums">{{ item.comment_count }}</span>
        </UButton>
        <UPopover v-model:open="reactionPickerOpen" :content="{ side: 'top', align: 'start' }">
          <UButton
            icon="i-lucide-smile-plus"
            color="neutral"
            variant="ghost"
            size="3xs"
            :aria-label="t('account.profile.react')"
          />
          <template #content>
            <div class="flex gap-0.5 p-1">
              <button
                v-for="emoji in PROFILE_REACTION_EMOJIS"
                :key="emoji"
                type="button"
                class="flex size-8 items-center justify-center rounded-md text-lg transition-colors hover:bg-elevated"
                :class="interactions?.hasViewerReaction(item.post_id, emoji) ? 'bg-primary/15 ring-1 ring-primary/30' : ''"
                @click="onReactionClick(emoji); reactionPickerOpen = false"
              >
                {{ emoji }}
              </button>
            </div>
          </template>
        </UPopover>
        <button
          v-for="chip in reactionChips"
          :key="chip.emoji"
          type="button"
          class="inline-flex items-center gap-0.5 rounded-full border border-default bg-elevated/40 px-1.5 py-0.5 text-[11px] transition-colors hover:bg-elevated"
          :class="interactions?.hasViewerReaction(item.post_id, chip.emoji) ? 'border-primary/40 bg-primary/10' : ''"
          @click="onReactionClick(chip.emoji)"
        >
          <span>{{ chip.emoji }}</span>
          <span class="tabular-nums">{{ chip.count }}</span>
        </button>
      </template>
      <template v-else>
        <span class="flex items-center gap-1" :class="{ 'text-error': item.activity_type === 'like' }">
          <UIcon name="i-lucide-heart" class="size-3.5" />
          <span class="tabular-nums">{{ item.like_count }}</span>
        </span>
        <span class="flex items-center gap-1">
          <UIcon name="i-lucide-message-circle" class="size-3.5" />
          <span class="tabular-nums">{{ item.comment_count }}</span>
        </span>
      </template>
    </div>

    <CommunityComments v-if="showInteractions && showComments" :post-id="item.post_id" class="border-t border-default px-3 pb-3" />
  </article>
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
  0% { transform: scale(1); }
  42% { transform: scale(1.45) rotate(-8deg); }
  68% { transform: scale(0.88) rotate(5deg); }
  100% { transform: scale(1) rotate(0deg); }
}

@keyframes heart-fly {
  0% { opacity: 0; transform: translate(0, 0) scale(0.4) rotate(-12deg); }
  18% { opacity: 1; }
  100% { opacity: 0; transform: translate(var(--heart-offset), -2.25rem) scale(1.25) rotate(var(--heart-rotate)); }
}
</style>

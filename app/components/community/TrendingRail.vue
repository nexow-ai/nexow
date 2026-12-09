<script setup lang="ts">
// "Trending now": the posts drawing the most likes, comments, reactions and installs
// over the last few days, as a swipeable row of small PHONE-SHAPED cards (the Discover
// mosaic's 9:16 card, details on its frosted glass) with their rank. The
// feed's newest-first order buries a great post after an hour; this is where it
// stays findable. Hidden when there's nothing trending (or no RPC yet).
//
// Made to feel like a showcase: the top three wear gold / silver / bronze, the row
// deals itself in on arrival and the #1 card catches one sweep of light. Every motion
// is one-shot — nothing loops behind a closed panel, and nothing moves on hover.
import type { CommunityFeedItem } from '~/types/profileFeed'
import { useCommunityTrending } from '~/composables/community/useCommunityTrending'
import { compactCount } from '~/marketplace/cardStats'
import { postCover, postIcon, postTitle, textTileBackground } from '~/utils/community/postVisual'
import { reactionCountsMap } from '~/utils/community/liveActivity'

const props = withDefaults(defineProps<{
  /** Card width; the panel is narrow, a page can afford more. */
  size?: 'sm' | 'md'
  /** 'rail': the swipeable row of phone cards. 'list': one post a line (rank,
   *  thumbnail, title, author, likes), for a narrow column — where a row of cards is
   *  cut off mid-card and leaves half the column empty. */
  layout?: 'rail' | 'list'
  /** How many posts the list shows. */
  limit?: number
}>(), { size: 'sm', layout: 'rail', limit: 5 })

const emit = defineEmits<{ open: [post: CommunityFeedItem] }>()

const { t } = useI18n({ useScope: 'global' })
const { posts } = useCommunityTrending()

function topEmoji(post: CommunityFeedItem): string | null {
  const counts = reactionCountsMap(post.reaction_counts)
  let best: [string, number] | null = null
  for (const entry of counts) if (!best || entry[1] > best[1]) best = entry
  return best?.[0] ?? null
}

const MEDALS = ['gold', 'silver', 'bronze'] as const

const cards = computed(() => posts.value.slice(0, 10).map((post, index) => ({
  post,
  rank: index + 1,
  medal: MEDALS[index] ?? null,
  cover: postCover(post),
  // A widget's capture or a link's preview is not ours to crop: it is fitted over a
  // blur of itself, the way the mosaic's phone cards show it. Photos fill the card.
  fitted: !post.media.length && (post.kind === 'widget' || post.kind === 'link'),
  icon: postIcon(post),
  title: postTitle(post, 48) || t('community.pulse.aPost'),
  author: post.author_display_name || post.author_username || '',
  emoji: topEmoji(post)
})))
</script>

<template>
  <section v-if="cards.length" class="trending-rail" :aria-label="t('community.trending.title')">
    <header class="flex items-center gap-1.5 px-3 pb-2 pt-1">
      <span class="trend-flame flex size-5 items-center justify-center rounded-full bg-gradient-to-br from-amber-400 to-rose-500 shadow-sm shadow-rose-500/30">
        <UIcon name="i-lucide-flame" class="size-3 text-white" />
      </span>
      <h3 class="text-xs font-semibold text-highlighted">{{ t('community.trending.title') }}</h3>
      <span class="text-[11px] text-dimmed">· {{ t('community.trending.window') }}</span>
    </header>
    <ol v-if="props.layout === 'list'" class="flex flex-col px-1.5" data-testid="trending-list">
      <li v-for="card in cards.slice(0, props.limit)" :key="card.post.id">
        <button
          type="button"
          class="flex w-full items-center gap-2.5 rounded-xl px-1.5 py-1.5 text-left outline-none transition-colors hover:bg-elevated/50 focus-visible:ring-2 focus-visible:ring-primary"
          @click="emit('open', card.post)"
        >
          <span
            class="trend-rank flex size-5 shrink-0 items-center justify-center rounded-full text-[10px] font-bold"
            :class="card.medal ? `is-${card.medal} text-black/80` : 'bg-elevated text-muted'"
          >{{ card.rank }}</span>
          <span class="relative size-10 shrink-0 overflow-hidden rounded-lg bg-elevated ring-1 ring-inset ring-default">
            <img
              v-if="card.cover.kind === 'image' && card.cover.url"
              :src="card.cover.url"
              alt=""
              class="absolute inset-0 size-full object-cover"
              loading="lazy"
              referrerpolicy="no-referrer"
            >
            <video
              v-else-if="card.cover.kind === 'video' && card.cover.url"
              :src="`${card.cover.url}#t=0.1`"
              class="absolute inset-0 size-full object-cover"
              muted
              playsinline
              preload="metadata"
            />
            <img
              v-else-if="card.icon"
              :src="card.icon"
              alt=""
              class="absolute inset-0 size-full object-cover"
              loading="lazy"
            >
            <span
              v-else
              class="absolute inset-0"
              :style="{ background: textTileBackground(card.post.id, card.post.author_accent_color) }"
            />
          </span>
          <span class="flex min-w-0 flex-1 flex-col">
            <span class="truncate text-xs font-semibold text-highlighted">{{ card.title }}</span>
            <span class="truncate text-[11px] text-dimmed">{{ card.author }}</span>
          </span>
          <span class="flex shrink-0 items-center gap-0.5 text-[11px] font-medium tabular-nums text-muted">
            <UIcon name="i-lucide-heart" class="size-3" />{{ compactCount(card.post.like_count) }}
          </span>
        </button>
      </li>
    </ol>
    <div v-else class="rail-x flex snap-x snap-mandatory gap-2.5 overflow-x-auto scroll-px-3 px-3 pb-2 pt-1">
      <button
        v-for="(card, index) in cards"
        :key="card.post.id"
        type="button"
        class="trend-card relative aspect-[9/16] shrink-0 self-start snap-start overflow-hidden rounded-2xl bg-elevated text-left shadow-md shadow-black/10 ring-1 ring-inset ring-white/10 focus:outline-none focus-visible:ring-2 focus-visible:ring-primary/60"
        :class="[
          props.size === 'md' ? 'w-36' : 'w-[7.5rem]',
          card.medal ? `is-${card.medal}` : ''
        ]"
        :style="{ '--i': Math.min(index, 7) }"
        @click="emit('open', card.post)"
      >
        <template v-if="card.cover.kind === 'image' && card.cover.url && card.fitted">
          <img
            :src="card.cover.url"
            alt=""
            aria-hidden="true"
            class="phone-backdrop absolute inset-0 size-full object-cover"
            loading="lazy"
            referrerpolicy="no-referrer"
          >
          <img
            :src="card.cover.url"
            alt=""
            class="absolute inset-0 size-full object-contain"
            loading="lazy"
            referrerpolicy="no-referrer"
          >
        </template>
        <img
          v-else-if="card.cover.kind === 'image' && card.cover.url"
          :src="card.cover.url"
          alt=""
          class="absolute inset-0 size-full object-cover"
          loading="lazy"
        >
        <video
          v-else-if="card.cover.kind === 'video' && card.cover.url"
          :src="`${card.cover.url}#t=0.1`"
          class="absolute inset-0 size-full object-cover"
          muted
          playsinline
          preload="metadata"
        />
        <div
          v-else
          class="absolute inset-0 flex flex-col p-3 pb-16"
          :class="card.icon ? 'items-center justify-center gap-2' : 'items-start justify-center'"
          :style="{ background: textTileBackground(card.post.id, card.post.author_accent_color) }"
        >
          <span class="trend-light" aria-hidden="true" />
          <img
            v-if="card.icon"
            :src="card.icon"
            alt=""
            class="relative size-12 rounded-[22%] object-cover shadow-xl ring-1 ring-white/30"
            loading="lazy"
          >
          <p
            v-else
            class="relative line-clamp-5 text-[13px] font-semibold leading-snug text-white drop-shadow-sm"
          >{{ card.title }}</p>
        </div>
        <!-- One sweep of light across the #1 card as the row lands. -->
        <span v-if="card.rank === 1" class="trend-sweep" aria-hidden="true" />

        <span
          class="trend-rank absolute left-2 top-2 flex h-6 min-w-6 items-center justify-center rounded-full px-1.5 text-[11px] font-bold"
          :class="card.medal ? 'text-black/80' : 'bg-black/55 text-white backdrop-blur'"
        >
          {{ card.rank }}
        </span>
        <span v-if="card.emoji" class="absolute right-2 top-2 text-base drop-shadow">{{ card.emoji }}</span>
        <!-- The phone card's frosted glass (main.css → "Phone cards"), always on. -->
        <span class="phone-glass absolute inset-x-1.5 bottom-1.5 flex flex-col gap-1 rounded-xl p-2 text-white">
          <span
            v-if="card.cover.kind !== 'none' || card.icon"
            class="line-clamp-2 text-[12px] font-semibold leading-tight drop-shadow"
          >{{ card.title }}</span>
          <span class="flex items-center gap-1 text-[10px] text-white/80">
            <UAvatar :src="card.post.author_avatar_url ?? undefined" :alt="card.author" size="3xs" class="ring-1 ring-white/40" />
            <span class="truncate">{{ card.author }}</span>
          </span>
          <span class="flex items-center gap-2 text-[10px] font-medium text-white/90">
            <span class="inline-flex items-center gap-0.5"><UIcon name="i-lucide-heart" class="size-3" />{{ compactCount(card.post.like_count) }}</span>
            <span class="inline-flex items-center gap-0.5"><UIcon name="i-lucide-message-circle" class="size-3" />{{ compactCount(card.post.comment_count) }}</span>
            <span v-if="(card.post.reaction_total ?? 0) > 0" class="inline-flex items-center gap-0.5"><UIcon name="i-lucide-smile" class="size-3" />{{ compactCount(card.post.reaction_total ?? 0) }}</span>
          </span>
        </span>
      </button>
    </div>
  </section>
</template>

<style scoped>
.trend-card {
  animation: trend-deal 520ms cubic-bezier(0.22, 1, 0.36, 1) backwards;
  animation-delay: calc(var(--i, 0) * 55ms);
}

.trend-light {
  position: absolute;
  inset: 0;
  background:
    radial-gradient(70% 50% at 20% 10%, rgb(255 255 255 / 0.3), transparent 70%),
    radial-gradient(60% 50% at 90% 95%, rgb(0 0 0 / 0.25), transparent 70%);
  pointer-events: none;
}

.trend-sweep {
  position: absolute;
  inset: -20% auto -20% -60%;
  width: 45%;
  background: linear-gradient(100deg, transparent, rgb(255 255 255 / 0.45), transparent);
  transform: skewX(-18deg);
  animation: trend-sweep 1.1s cubic-bezier(0.4, 0, 0.2, 1) 0.65s both;
  pointer-events: none;
}

/* Medals: metal gradients with a soft glow; the rest stay neutral glass. */
.trend-card.is-gold .trend-rank,
.trend-rank.is-gold {
  background: linear-gradient(135deg, #fde68a, #f59e0b 55%, #b45309);
  box-shadow: 0 0 0 1px rgb(255 255 255 / 0.5) inset, 0 2px 10px rgb(245 158 11 / 0.55);
}

.trend-card.is-silver .trend-rank,
.trend-rank.is-silver {
  background: linear-gradient(135deg, #f8fafc, #cbd5e1 55%, #64748b);
  box-shadow: 0 0 0 1px rgb(255 255 255 / 0.55) inset, 0 2px 10px rgb(148 163 184 / 0.5);
}

.trend-card.is-bronze .trend-rank,
.trend-rank.is-bronze {
  background: linear-gradient(135deg, #fed7aa, #ea7c3c 55%, #9a3412);
  box-shadow: 0 0 0 1px rgb(255 255 255 / 0.45) inset, 0 2px 10px rgb(234 88 12 / 0.45);
}

.trend-card.is-gold {
  box-shadow: 0 0 0 1px rgb(251 191 36 / 0.55), 0 10px 26px -12px rgb(245 158 11 / 0.6);
}

@keyframes trend-deal {
  from {
    opacity: 0;
    transform: perspective(700px) translateX(18px) rotateY(-14deg) scale(0.94);
  }
  to {
    opacity: 1;
    transform: perspective(700px) rotateX(0deg) rotateY(0deg);
  }
}

@keyframes trend-sweep {
  from {
    left: -60%;
  }
  to {
    left: 130%;
  }
}

@media (prefers-reduced-motion: reduce) {
  .trend-card {
    animation: none;
  }

  .trend-sweep {
    display: none;
  }
}
</style>

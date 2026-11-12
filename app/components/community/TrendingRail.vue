<script setup lang="ts">
// "Trending now": the posts drawing the most likes, comments, reactions and installs
// over the last few days, as a swipeable row of small cards with their rank. The
// feed's newest-first order buries a great post after an hour; this is where it
// stays findable. Hidden when there's nothing trending (or no RPC yet).
//
// Made to feel like a showcase: the top three wear gold / silver / bronze, a card
// tilts toward the pointer with a light sheen that follows it, the row deals itself
// in on arrival and the #1 card catches one sweep of light. Every motion is one-shot
// or pointer-driven — nothing loops behind a closed panel.
import type { CommunityFeedItem } from '~/types/profileFeed'
import { useCommunityTrending } from '~/composables/community/useCommunityTrending'
import { compactCount } from '~/marketplace/cardStats'
import { postCover, postIcon, postTitle, textTileBackground } from '~/utils/community/postVisual'
import { reactionCountsMap } from '~/utils/community/liveActivity'

const props = withDefaults(defineProps<{
  /** Card width; the panel is narrow, a page can afford more. */
  size?: 'sm' | 'md'
}>(), { size: 'sm' })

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
  icon: postIcon(post),
  title: postTitle(post, 48) || t('community.pulse.aPost'),
  author: post.author_display_name || post.author_username || '',
  emoji: topEmoji(post)
})))

// Pointer tilt: a few degrees toward the cursor plus a sheen under it, written as
// CSS variables on the card so Vue doesn't re-render on every move.
const reduceMotion = typeof window !== 'undefined'
  && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches

function onTilt(event: PointerEvent) {
  if (reduceMotion || event.pointerType === 'touch') return
  const el = event.currentTarget as HTMLElement
  const r = el.getBoundingClientRect()
  const x = (event.clientX - r.left) / r.width
  const y = (event.clientY - r.top) / r.height
  el.style.setProperty('--rx', `${((0.5 - y) * 10).toFixed(2)}deg`)
  el.style.setProperty('--ry', `${((x - 0.5) * 12).toFixed(2)}deg`)
  el.style.setProperty('--mx', `${(x * 100).toFixed(1)}%`)
  el.style.setProperty('--my', `${(y * 100).toFixed(1)}%`)
  el.classList.add('is-tilting')
}

function endTilt(event: PointerEvent) {
  const el = event.currentTarget as HTMLElement
  el.classList.remove('is-tilting')
  el.style.removeProperty('--rx')
  el.style.removeProperty('--ry')
}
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
    <div class="rail-x flex snap-x snap-mandatory gap-2.5 overflow-x-auto scroll-px-3 px-3 pb-2 pt-1">
      <button
        v-for="(card, index) in cards"
        :key="card.post.id"
        type="button"
        class="trend-card group relative shrink-0 snap-start overflow-hidden rounded-2xl text-left shadow-md shadow-black/10 ring-1 ring-inset ring-white/10 focus:outline-none focus-visible:ring-2 focus-visible:ring-primary/60"
        :class="[
          props.size === 'md' ? 'h-52 w-40' : 'h-44 w-32',
          card.medal ? `is-${card.medal}` : ''
        ]"
        :style="{ '--i': Math.min(index, 7) }"
        @click="emit('open', card.post)"
        @pointermove="onTilt"
        @pointerleave="endTilt"
      >
        <img
          v-if="card.cover.kind === 'image' && card.cover.url"
          :src="card.cover.url"
          alt=""
          class="trend-cover absolute inset-0 size-full object-cover"
          loading="lazy"
        >
        <video
          v-else-if="card.cover.kind === 'video' && card.cover.url"
          :src="`${card.cover.url}#t=0.1`"
          class="trend-cover absolute inset-0 size-full object-cover"
          muted
          playsinline
          preload="metadata"
        />
        <div
          v-else
          class="absolute inset-0 flex flex-col p-3"
          :class="card.icon ? 'items-center justify-center gap-2' : 'items-start justify-center'"
          :style="{ background: textTileBackground(card.post.id, card.post.author_accent_color) }"
        >
          <span class="trend-light" aria-hidden="true" />
          <img
            v-if="card.icon"
            :src="card.icon"
            alt=""
            class="trend-icon relative size-12 rounded-[22%] object-cover shadow-xl ring-1 ring-white/30"
            loading="lazy"
          >
          <p
            v-else
            class="relative line-clamp-5 text-[13px] font-semibold leading-snug text-white drop-shadow-sm"
          >{{ card.title }}</p>
        </div>
        <span class="absolute inset-x-0 bottom-0 h-2/3 bg-gradient-to-t from-black/85 via-black/35 to-transparent" />
        <!-- Pointer sheen. -->
        <span class="trend-sheen" aria-hidden="true" />
        <!-- One sweep of light across the #1 card as the row lands. -->
        <span v-if="card.rank === 1" class="trend-sweep" aria-hidden="true" />

        <span
          class="trend-rank absolute left-2 top-2 flex h-6 min-w-6 items-center justify-center rounded-full px-1.5 text-[11px] font-bold"
          :class="card.medal ? 'text-black/80' : 'bg-black/55 text-white backdrop-blur'"
        >
          {{ card.rank }}
        </span>
        <span v-if="card.emoji" class="trend-emoji absolute right-2 top-2 text-base drop-shadow">{{ card.emoji }}</span>
        <span class="absolute inset-x-2 bottom-2 flex flex-col gap-1 text-white">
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
  transform: perspective(700px) rotateX(var(--rx, 0deg)) rotateY(var(--ry, 0deg));
  transition: transform 420ms cubic-bezier(0.22, 1, 0.36, 1), box-shadow 220ms ease;
  /* backwards, not both: a held end state would override the tilt transform. */
  animation: trend-deal 520ms cubic-bezier(0.22, 1, 0.36, 1) backwards;
  animation-delay: calc(var(--i, 0) * 55ms);
  will-change: transform;
}

.trend-card.is-tilting {
  transition: transform 90ms linear, box-shadow 220ms ease;
}

.trend-card:hover {
  box-shadow: 0 14px 30px -12px rgb(0 0 0 / 0.45);
}

.trend-cover {
  transition: transform 600ms cubic-bezier(0.22, 1, 0.36, 1);
}

.trend-card:hover .trend-cover,
.trend-card:hover .trend-icon {
  transform: scale(1.07);
}

.trend-icon {
  transition: transform 420ms cubic-bezier(0.34, 1.4, 0.64, 1);
}

.trend-light {
  position: absolute;
  inset: 0;
  background:
    radial-gradient(70% 50% at 20% 10%, rgb(255 255 255 / 0.3), transparent 70%),
    radial-gradient(60% 50% at 90% 95%, rgb(0 0 0 / 0.25), transparent 70%);
  pointer-events: none;
}

.trend-sheen {
  position: absolute;
  inset: 0;
  opacity: 0;
  background: radial-gradient(
    120px circle at var(--mx, 50%) var(--my, 30%),
    rgb(255 255 255 / 0.28),
    transparent 65%
  );
  mix-blend-mode: soft-light;
  transition: opacity 200ms ease;
  pointer-events: none;
}

.trend-card.is-tilting .trend-sheen {
  opacity: 1;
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
.trend-card.is-gold .trend-rank {
  background: linear-gradient(135deg, #fde68a, #f59e0b 55%, #b45309);
  box-shadow: 0 0 0 1px rgb(255 255 255 / 0.5) inset, 0 2px 10px rgb(245 158 11 / 0.55);
}

.trend-card.is-silver .trend-rank {
  background: linear-gradient(135deg, #f8fafc, #cbd5e1 55%, #64748b);
  box-shadow: 0 0 0 1px rgb(255 255 255 / 0.55) inset, 0 2px 10px rgb(148 163 184 / 0.5);
}

.trend-card.is-bronze .trend-rank {
  background: linear-gradient(135deg, #fed7aa, #ea7c3c 55%, #9a3412);
  box-shadow: 0 0 0 1px rgb(255 255 255 / 0.45) inset, 0 2px 10px rgb(234 88 12 / 0.45);
}

.trend-card.is-gold {
  box-shadow: 0 0 0 1px rgb(251 191 36 / 0.55), 0 10px 26px -12px rgb(245 158 11 / 0.6);
}

.trend-emoji {
  transition: transform 300ms cubic-bezier(0.34, 1.6, 0.64, 1);
}

.trend-card:hover .trend-emoji {
  transform: scale(1.25) rotate(-8deg);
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
  .trend-card,
  .trend-card.is-tilting {
    animation: none;
    transition: none;
    transform: none;
  }

  .trend-sweep {
    display: none;
  }

  .trend-cover,
  .trend-icon,
  .trend-emoji {
    transition: none;
  }
}
</style>

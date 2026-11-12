<script setup lang="ts">
// "Trending now": the posts drawing the most likes, comments, reactions and installs
// over the last few days, as a swipeable row of small cards with their rank. The
// feed's newest-first order buries a great post after an hour; this is where it
// stays findable. Hidden when there's nothing trending (or no RPC yet).
import type { CommunityFeedItem } from '~/types/profileFeed'
import { useCommunityTrending } from '~/composables/community/useCommunityTrending'
import { compactCount } from '~/marketplace/cardStats'
import { postCover, postTitle, textTileBackground } from '~/utils/community/postVisual'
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

const cards = computed(() => posts.value.slice(0, 10).map((post, index) => ({
  post,
  rank: index + 1,
  cover: postCover(post),
  title: postTitle(post, 48) || t('community.pulse.aPost'),
  author: post.author_display_name || post.author_username || '',
  emoji: topEmoji(post)
})))
</script>

<template>
  <section v-if="cards.length" class="trending-rail" :aria-label="t('community.trending.title')">
    <header class="flex items-center gap-1.5 px-3 pb-2 pt-1">
      <UIcon name="i-lucide-flame" class="size-4 text-orange-500" />
      <h3 class="text-xs font-semibold text-highlighted">{{ t('community.trending.title') }}</h3>
      <span class="text-[11px] text-dimmed">· {{ t('community.trending.window') }}</span>
    </header>
    <div class="rail-x flex snap-x snap-mandatory gap-2 overflow-x-auto scroll-px-3 px-3 pb-1">
      <button
        v-for="card in cards"
        :key="card.post.id"
        type="button"
        class="trend-card group relative shrink-0 snap-start overflow-hidden rounded-2xl text-left ring-1 ring-inset ring-default transition-transform duration-200 hover:-translate-y-0.5 focus:outline-none focus-visible:ring-2 focus-visible:ring-primary/60"
        :class="props.size === 'md' ? 'h-52 w-40' : 'h-44 w-32'"
        @click="emit('open', card.post)"
      >
        <img
          v-if="card.cover.kind === 'image' && card.cover.url"
          :src="card.cover.url"
          alt=""
          class="absolute inset-0 size-full object-cover transition-transform duration-500 group-hover:scale-105 motion-reduce:transition-none"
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
          class="absolute inset-0 flex items-center p-3"
          :style="{ background: textTileBackground(card.post.id, card.post.author_accent_color) }"
        >
          <p class="line-clamp-5 text-[13px] font-semibold leading-snug text-white drop-shadow-sm">{{ card.title }}</p>
        </div>
        <span class="absolute inset-x-0 bottom-0 h-2/3 bg-gradient-to-t from-black/80 via-black/30 to-transparent" />
        <span class="absolute left-2 top-2 flex h-6 min-w-6 items-center justify-center rounded-full bg-black/55 px-1.5 text-[11px] font-bold text-white backdrop-blur">
          {{ card.rank }}
        </span>
        <span v-if="card.emoji" class="absolute right-2 top-2 text-base drop-shadow">{{ card.emoji }}</span>
        <span class="absolute inset-x-2 bottom-2 flex flex-col gap-1 text-white">
          <span v-if="card.cover.kind !== 'none'" class="line-clamp-2 text-[12px] font-semibold leading-tight">{{ card.title }}</span>
          <span class="flex items-center gap-1 text-[10px] text-white/80">
            <UAvatar :src="card.post.author_avatar_url ?? undefined" :alt="card.author" size="3xs" />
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

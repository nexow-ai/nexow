<script setup lang="ts">
// A single post card in the aggregated Community feed. Read-only in Phase 1: the
// like / comment controls show counts but are not yet interactive (wired in later
// phases). Author links out to their public profile page (/<username>).
import type { CommunityFeedItem, ProfileFeedMedia } from '~/types/profileFeed'

const props = defineProps<{ post: CommunityFeedItem }>()

const { t } = useI18n()

const authorName = computed(() =>
  props.post.author_display_name || props.post.author_username || t('community.post.unnamed')
)
const profilePath = computed(() =>
  props.post.author_username ? `/${props.post.author_username}` : ''
)

function mediaAlt(item: ProfileFeedMedia, index: number): string {
  return `${authorName.value} media ${index + 1}: ${item.media_type}`
}

// Compact relative time ("5m", "2h", "3d"), falling back to a date past a week.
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
</script>

<template>
  <article class="border-b border-default px-3 py-3">
    <div class="mb-2 flex items-center gap-2">
      <NuxtLink v-if="profilePath" :to="profilePath" class="shrink-0">
        <UAvatar :src="post.author_avatar_url ?? undefined" :alt="authorName" size="sm" />
      </NuxtLink>
      <UAvatar v-else :src="post.author_avatar_url ?? undefined" :alt="authorName" size="sm" class="shrink-0" />
      <div class="min-w-0 flex-1">
        <component
          :is="profilePath ? 'NuxtLink' : 'span'"
          :to="profilePath || undefined"
          class="block truncate text-sm font-medium text-highlighted hover:underline"
        >
          {{ authorName }}
        </component>
        <p class="truncate text-[11px] text-dimmed">
          <span v-if="post.author_username">@{{ post.author_username }} · </span>{{ relativeTime(post.created_at) }}
        </p>
      </div>
    </div>

    <p v-if="post.body" class="whitespace-pre-wrap text-sm leading-6 text-default">{{ post.body }}</p>

    <div v-if="post.media.length" class="mt-2.5 flex snap-x gap-2 overflow-x-auto pb-1">
      <figure
        v-for="(item, index) in post.media"
        :key="item.id"
        class="min-w-full snap-start overflow-hidden rounded-lg border border-default bg-default"
        :class="post.media.length === 1 ? '' : 'sm:min-w-[85%]'"
      >
        <img
          v-if="item.media_type === 'image'"
          :src="item.url"
          :alt="mediaAlt(item, index)"
          class="max-h-[420px] w-full object-cover"
          loading="lazy"
        >
        <video v-else :src="item.url" class="max-h-[420px] w-full bg-black" controls playsinline />
      </figure>
    </div>

    <div class="mt-2.5 flex items-center gap-4 text-dimmed">
      <span class="flex items-center gap-1 text-xs" :aria-label="$t('community.post.likes')">
        <UIcon :name="post.liked_by_viewer ? 'i-lucide-heart' : 'i-lucide-heart'" class="size-4" :class="post.liked_by_viewer ? 'text-error' : ''" />
        {{ post.like_count }}
      </span>
      <span class="flex items-center gap-1 text-xs" :aria-label="$t('community.post.comments')">
        <UIcon name="i-lucide-message-circle" class="size-4" />
        {{ post.comment_count }}
      </span>
    </div>
  </article>
</template>

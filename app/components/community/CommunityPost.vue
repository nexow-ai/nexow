<script setup lang="ts">
// A single post card in the aggregated Community feed. Like + follow are
// interactive (emitted up so the panel can gate on auth); comments show a count
// and are wired to open the thread in Phase 3. Author links to /<username>.
import { notify } from '~/utils/notify'
import { saveToLibrary } from '~/widgets/db'
import type { CommunityFeedItem, ProfileFeedMedia } from '~/types/profileFeed'

const props = defineProps<{ post: CommunityFeedItem; viewerId: string | null }>()
const emit = defineEmits<{
  (e: 'like', post: CommunityFeedItem): void
  (e: 'follow', post: CommunityFeedItem): void
}>()

const { t } = useI18n()

// Comment thread expands inline; loading it is public, so no auth gate to open.
const showComments = ref(false)

// Marketplace artifact: import the attached widget into this device's library.
// Local IndexedDB write — no auth needed.
const adding = ref(false)
const added = ref(false)

async function addArtifact() {
  const art = props.post.artifact
  if (!art || added.value || adding.value) return
  adding.value = true
  try {
    await saveToLibrary({ title: art.title, versions: art.versions, activeVersionId: art.activeVersionId })
    added.value = true
    notify({ level: 'success', title: t('community.artifact.added') })
  } catch {
    notify({ level: 'error', title: t('community.artifact.addFailed') })
  } finally {
    adding.value = false
  }
}

const authorName = computed(() =>
  props.post.author_display_name || props.post.author_username || t('community.post.unnamed')
)
const profilePath = computed(() =>
  props.post.author_username ? `/${props.post.author_username}` : ''
)
const isSelf = computed(() => !!props.viewerId && props.post.profile_id === props.viewerId)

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
      <UButton
        v-if="!isSelf"
        :label="post.following_author ? $t('community.actions.following') : $t('community.actions.follow')"
        :icon="post.following_author ? 'i-lucide-user-check' : 'i-lucide-user-plus'"
        :color="post.following_author ? 'neutral' : 'primary'"
        :variant="post.following_author ? 'subtle' : 'soft'"
        size="2xs"
        @click="emit('follow', post)"
      />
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

    <div
      v-if="post.kind === 'widget' && post.artifact"
      class="mt-2.5 flex items-center gap-2 rounded-lg border border-default bg-elevated/40 p-2.5"
    >
      <UIcon name="i-lucide-box" class="size-5 shrink-0 text-primary" />
      <div class="min-w-0 flex-1">
        <p class="truncate text-sm font-medium text-highlighted">{{ post.artifact.title }}</p>
        <p class="text-[11px] text-dimmed">
          {{ $t('community.artifact.widget') }} · {{ $t('community.artifact.versions', { n: post.artifact.versions.length }) }}
        </p>
      </div>
      <UButton
        :icon="added ? 'i-lucide-check' : 'i-lucide-plus'"
        :label="added ? $t('community.artifact.addedShort') : $t('community.artifact.add')"
        :color="added ? 'neutral' : 'primary'"
        :variant="added ? 'subtle' : 'soft'"
        size="2xs"
        :loading="adding"
        :disabled="added"
        @click="addArtifact"
      />
    </div>

    <div class="mt-2 flex items-center gap-1 text-dimmed">
      <UButton
        icon="i-lucide-heart"
        :color="post.liked_by_viewer ? 'error' : 'neutral'"
        variant="ghost"
        size="xs"
        :aria-label="post.liked_by_viewer ? $t('community.actions.unlike') : $t('community.actions.like')"
        @click="emit('like', post)"
      >
        <span class="text-xs tabular-nums">{{ post.like_count }}</span>
      </UButton>
      <UButton
        icon="i-lucide-message-circle"
        :color="showComments ? 'primary' : 'neutral'"
        variant="ghost"
        size="xs"
        :aria-label="$t('community.post.comments')"
        @click="showComments = !showComments"
      >
        <span class="text-xs tabular-nums">{{ post.comment_count }}</span>
      </UButton>
    </div>

    <CommunityComments v-if="showComments" :post-id="post.id" />
  </article>
</template>

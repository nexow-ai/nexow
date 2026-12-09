<script setup lang="ts">
import { splitCommentGifs } from '~/utils/community/commentGifs'
import type { CommunityComment } from '~/types/profileFeed'
import { useRelativeTime } from '~/composables/ui-chrome/useRelativeTime'
import { NEXOW_REPLIES_KEY } from '~/composables/community/useNexowReplies'

export interface CommunityCommentBranch extends CommunityComment {
  children: CommunityCommentBranch[]
}

const props = defineProps<{
  comment: CommunityCommentBranch
  viewerId: string | null
  depth?: number
}>()

const emit = defineEmits<{
  (e: 'reply', comment: CommunityComment): void
  (e: 'delete', comment: CommunityComment): void
  (e: 'edit', comment: CommunityComment, body: string): void
  (e: 'like', comment: CommunityComment): void
  (e: 'refresh-media', comment: CommunityComment): void
}>()

const { t } = useI18n({ useScope: 'global' })
// @nexow states under the message that asked (only threads that provide them).
const nexow = inject(NEXOW_REPLIES_KEY, null)
const nexowView = computed(() => nexow?.view(props.comment.id) ?? null)
const { relativeTime } = useRelativeTime(() => t('community.time.now'), { coarsest: 'hour' })

// Inline edit of an owned comment — the edit button (PostEditButton) only
// renders inside the 1-hour window; the parent thread performs the write.
const editing = ref(false)
const draft = ref('')
const lightboxIndex = ref<number | null>(null)
const bodyParts = computed(() => splitCommentGifs(props.comment.body ?? ''))
const mediaFailed = ref(false)
watch(() => props.comment.media, () => { mediaFailed.value = false })
function mediaError(event: Event) {
  if (event.target instanceof HTMLImageElement || event.target instanceof HTMLVideoElement) mediaFailed.value = true
}
function refreshMedia() {
  emit('refresh-media', props.comment)
}
function openMedia(index: number) {
  lightboxIndex.value = index
  // Refresh bounded signed URLs on an explicit open, including gallery items
  // that have not loaded a thumbnail yet.
  refreshMedia()
}
function onMediaDoubleTap() { if (!props.comment.liked_by_viewer) emit('like', props.comment) }

function startEdit() {
  editing.value = true
  draft.value = props.comment.body
}

function cancelEdit() {
  editing.value = false
  draft.value = ''
}

function saveEdit() {
  const body = draft.value.trim()
  editing.value = false
  // A widget comment may lose its words; a plain one may not.
  if ((!body && !props.comment.artifact && !props.comment.mediaAttachments?.length && !props.comment.media?.length) || body === props.comment.body) return
  emit('edit', props.comment, body)
}

const edited = computed(() =>
  !!props.comment.updated_at && props.comment.updated_at !== props.comment.created_at
)

function authorName(comment: CommunityComment): string {
  return comment.author?.display_name || comment.author?.username || t('community.post.unnamed')
}

function profilePath(comment: CommunityComment): string {
  return comment.author?.username ? `/${comment.author.username}` : ''
}

// Plain <a> + guard (not NuxtLink): plain clicks route through
// openCommunityProfile (in-panel peek on the dashboard, page elsewhere);
// modified clicks keep native link behavior (new tab, etc.).
const { openCommunityProfile } = useCommunity()
function onAuthorClick(event: MouseEvent, comment: CommunityComment) {
  if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
  event.preventDefault()
  openCommunityProfile(comment.author?.username)
}
</script>

<template>
  <li class="comment-node" :data-comment-id="comment.id">
    <div
      class="comment-card grid grid-cols-[auto_minmax(0,1fr)] gap-x-2 rounded-xl border border-[color-mix(in_oklch,gray_40%,transparent)] p-2.5"
      :class="depth ? 'bg-default/70' : 'bg-elevated/35'"
    >
      <a
        v-if="profilePath(comment)"
        :href="profilePath(comment)"
        class="group/profile contents"
        @click="onAuthorClick($event, comment)"
      >
        <span class="shrink-0">
          <UAvatar
            :src="comment.author?.avatar_url ?? undefined"
            :alt="authorName(comment)"
            size="2xs"
            class="mt-0.5"
          />
        </span>
        <p class="flex min-w-0 items-baseline gap-1.5">
          <span class="truncate text-xs font-semibold text-highlighted group-hover/profile:underline">
            {{ authorName(comment) }}
          </span>
          <span v-if="comment.author?.is_official" class="shrink-0 rounded-full bg-primary/15 px-1.5 text-[9px] font-semibold uppercase tracking-wide text-primary">
            <UIcon name="i-lucide-badge-check" class="-mt-px mr-0.5 inline size-2.5" />{{ t('community.nexow.official') }}
          </span>
          <span class="shrink-0 text-[10px] text-dimmed">{{ relativeTime(comment.created_at) }}</span>
          <span v-if="edited" class="shrink-0 text-[10px] italic text-dimmed">· {{ t('community.comments.edited') }}</span>
        </p>
      </a>
      <template v-else>
        <span class="shrink-0">
          <UAvatar
            :src="comment.author?.avatar_url ?? undefined"
            :alt="authorName(comment)"
            size="2xs"
            class="mt-0.5"
          />
        </span>
        <p class="flex min-w-0 items-baseline gap-1.5">
          <span class="truncate text-xs font-semibold text-highlighted">
            {{ authorName(comment) }}
          </span>
          <span v-if="comment.author?.is_official" class="shrink-0 rounded-full bg-primary/15 px-1.5 text-[9px] font-semibold uppercase tracking-wide text-primary">
            <UIcon name="i-lucide-badge-check" class="-mt-px mr-0.5 inline size-2.5" />{{ t('community.nexow.official') }}
          </span>
          <span class="shrink-0 text-[10px] text-dimmed">{{ relativeTime(comment.created_at) }}</span>
          <span v-if="edited" class="shrink-0 text-[10px] italic text-dimmed">· {{ t('community.comments.edited') }}</span>
        </p>
      </template>
      <div class="col-start-2 min-w-0">
        <CommunityPostEditForm
          v-if="editing"
          v-model="draft"
          class="mt-1"
          @save="saveEdit"
          @cancel="cancelEdit"
        />
        <p v-else-if="bodyParts.text" class="whitespace-pre-wrap break-words text-xs leading-5 text-default">
          <CommunityRichText :body="bodyParts.text" />
        </p>
        <!-- GIFs picked in the comment, drawn as pictures rather than links. -->
        <div v-if="!editing && bodyParts.gifs.length" class="mt-1.5 flex flex-wrap gap-1.5" data-testid="comment-gifs">
          <img
            v-for="gif in bodyParts.gifs"
            :key="gif"
            :src="gif"
            alt="GIF"
            class="max-h-44 max-w-[min(100%,15rem)] rounded-lg object-cover"
            loading="lazy"
            referrerpolicy="no-referrer"
          >
        </div>
        <CommunityCommentWidget
          v-if="!editing && comment.artifact"
          :comment-id="comment.id"
          :artifact="comment.artifact"
          :author-id="comment.profile_id"
          :author-username="comment.author?.username"
        />
        <div v-if="!editing && comment.media?.length" class="comment-media mt-2 max-w-sm" @error.capture="mediaError">
          <CommunityPostMediaGrid
            :media="comment.media"
            :author-name="authorName(comment)"
            @open="openMedia"
            @doubletap="onMediaDoubleTap"
          />
        </div>
        <div v-if="!editing && (comment.mediaError || mediaFailed)" class="mt-2 flex flex-wrap items-center gap-2 rounded-lg border border-default bg-elevated/50 px-2.5 py-2 text-xs text-muted" role="status">
          <UIcon name="i-lucide-image-off" class="size-4 shrink-0" />
          <span>{{ t('community.comments.mediaUnavailable') }}</span>
          <UButton color="neutral" variant="ghost" size="3xs" icon="i-lucide-refresh-cw" :label="t('community.comments.retryMedia')" @click="refreshMedia" />
        </div>
        <CommunityMediaLightbox
          v-if="lightboxIndex !== null && comment.media?.length"
          :media="comment.media"
          :model-value="lightboxIndex"
          @update:model-value="lightboxIndex = $event"
          @close="lightboxIndex = null"
        />
        <CommunityNexowReplyStatus
          v-if="nexowView"
          :view="nexowView"
          @retry="nexow?.retry(comment.id)"
        />
        <div v-if="!editing" class="mt-1 flex items-center gap-1">
          <UButton
            :color="comment.liked_by_viewer ? 'error' : 'neutral'"
            variant="ghost"
            size="3xs"
            square
            class="comment-like"
            :class="{ 'is-liked': comment.liked_by_viewer }"
            :aria-label="comment.liked_by_viewer ? t('community.actions.unlike') : t('community.actions.like')"
            @click="emit('like', comment)"
          >
            <UIcon name="i-lucide-heart" class="like-heart size-3.5" />
          </UButton>
          <!-- Silent at zero: a column of "0"s down a thread is noise the post
               card can afford and a nested reply cannot. -->
          <CommunityLikers
            v-if="comment.like_count > 0"
            kind="comment"
            :id="comment.id"
            :count="comment.like_count"
            class="mr-1 text-dimmed"
          />
          <UButton
            :label="t('community.comments.reply')"
            icon="i-lucide-git-branch-plus"
            color="neutral"
            variant="ghost"
            size="3xs"
            @click="emit('reply', comment)"
          />
          <CommunityPostEditButton
            v-if="viewerId === comment.profile_id"
            :created-at="comment.created_at"
            :aria-label="t('community.comments.edit')"
            @click="startEdit"
          />
          <UButton
            v-if="viewerId === comment.profile_id"
            icon="i-lucide-trash-2"
            color="neutral"
            variant="ghost"
            size="3xs"
            square
            :aria-label="t('community.comments.delete')"
            @click="emit('delete', comment)"
          />
        </div>
      </div>
    </div>

    <TransitionGroup v-if="comment.children.length" tag="ul" name="comment-branch" class="comment-replies">
      <CommunityCommentNode
        v-for="reply in comment.children"
        :key="reply.id"
        :comment="reply"
        :viewer-id="viewerId"
        :depth="(depth ?? 0) + 1"
        @reply="emit('reply', $event)"
        @delete="emit('delete', $event)"
        @edit="(target, body) => emit('edit', target, body)"
        @like="emit('like', $event)"
        @refresh-media="emit('refresh-media', $event)"
      />
    </TransitionGroup>
  </li>
</template>

<style scoped>
.comment-media :deep(img),
.comment-media :deep(video) {
  max-height: 16rem;
}
.comment-replies {
  position: relative;
  display: flex;
  flex-direction: column;
  gap: 0.625rem;
  margin-left: 1rem;
  padding-left: 1.15rem;
  padding-top: 0.625rem;
}

.comment-replies::before {
  content: '';
  position: absolute;
  top: 0;
  bottom: 0.45rem;
  left: 0.25rem;
  width: 1px;
  background: color-mix(in oklab, var(--ui-border) 82%, var(--ui-primary) 18%);
}

.comment-replies > .comment-node {
  position: relative;
}

.comment-replies > .comment-node::before {
  content: '';
  position: absolute;
  top: 1.25rem;
  left: -0.9rem;
  width: 0.75rem;
  height: 1px;
  background: color-mix(in oklab, var(--ui-border) 70%, var(--ui-primary) 30%);
}

.comment-card {
  transition: border-color 160ms ease, transform 160ms ease, background-color 160ms ease;
}

/* Filled heart once liked — the same read as the post card's like button,
   without its burst animation (too much for a nested reply row). */
.comment-like .like-heart {
  transition: transform 160ms cubic-bezier(0.2, 1.7, 0.36, 1);
}

.comment-like.is-liked .like-heart {
  fill: currentColor;
  transform: scale(1.12);
}

@media (prefers-reduced-motion: reduce) {
  .comment-like .like-heart {
    transition: none;
  }
}

.comment-card:hover {
  border-color: color-mix(in oklab, var(--ui-primary) 36%, var(--ui-border));
  transform: translateX(2px);
}

.comment-branch-enter-active,
.comment-branch-leave-active {
  transition: opacity 180ms ease, transform 180ms ease;
}

.comment-branch-enter-from,
.comment-branch-leave-to {
  opacity: 0;
  transform: translateY(6px) scale(0.98);
}

@media (prefers-reduced-motion: reduce) {
  .comment-branch-enter-active,
  .comment-branch-leave-active {
    transition: opacity 120ms linear;
  }

  .comment-branch-enter-from,
  .comment-branch-leave-to {
    transform: none;
  }
}
</style>

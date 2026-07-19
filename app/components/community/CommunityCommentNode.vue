<script setup lang="ts">
import type { CommunityComment } from '~/types/profileFeed'

export interface CommunityCommentBranch extends CommunityComment {
  children: CommunityCommentBranch[]
}

interface CommentToken {
  key: string
  text: string
  type: 'text' | 'mention' | 'hashtag'
}

const props = defineProps<{
  comment: CommunityCommentBranch
  viewerId: string | null
  depth?: number
}>()

const emit = defineEmits<{
  (e: 'reply', comment: CommunityComment): void
  (e: 'delete', comment: CommunityComment): void
}>()

const { t } = useI18n({ useScope: 'global' })

function authorName(comment: CommunityComment): string {
  return comment.author?.display_name || comment.author?.username || t('community.post.unnamed')
}

function relativeTime(value: string): string {
  const then = Date.parse(value)
  if (Number.isNaN(then)) return ''
  const secs = Math.max(0, Math.round((Date.now() - then) / 1000))
  if (secs < 60) return t('community.time.now')
  const mins = Math.floor(secs / 60)
  if (mins < 60) return `${mins}m`
  const hours = Math.floor(mins / 60)
  if (hours < 24) return `${hours}h`
  return new Date(then).toLocaleDateString()
}

function profilePath(comment: CommunityComment): string {
  return comment.author?.username ? `/${comment.author.username}` : ''
}

function mentionPath(token: CommentToken): string {
  return `/${token.text.slice(1)}`
}

function bodyTokens(body: string): CommentToken[] {
  const parts: CommentToken[] = []
  const pattern = /([@#][\p{L}\p{N}_][\p{L}\p{N}_.-]*)/gu
  let lastIndex = 0
  let index = 0

  for (const match of body.matchAll(pattern)) {
    const start = match.index ?? 0
    const text = match[0]
    if (start > lastIndex) {
      parts.push({ key: `text-${index++}`, text: body.slice(lastIndex, start), type: 'text' })
    }
    parts.push({ key: `${text}-${index++}`, text, type: text.startsWith('@') ? 'mention' : 'hashtag' })
    lastIndex = start + text.length
  }

  if (lastIndex < body.length) {
    parts.push({ key: `text-${index++}`, text: body.slice(lastIndex), type: 'text' })
  }

  return parts.length ? parts : [{ key: 'text-0', text: body, type: 'text' }]
}
</script>

<template>
  <li class="comment-node">
    <div
      class="comment-card grid grid-cols-[auto_minmax(0,1fr)] gap-x-2 rounded-xl border border-default p-2.5"
      :class="depth ? 'bg-default/70' : 'bg-elevated/35'"
    >
      <NuxtLink v-if="profilePath(comment)" :to="profilePath(comment)" class="group/profile contents">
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
          <span class="shrink-0 text-[10px] text-dimmed">{{ relativeTime(comment.created_at) }}</span>
        </p>
      </NuxtLink>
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
          <span class="shrink-0 text-[10px] text-dimmed">{{ relativeTime(comment.created_at) }}</span>
        </p>
      </template>
      <div class="col-start-2 min-w-0">
        <p class="whitespace-pre-wrap break-words text-xs leading-5 text-default">
          <template v-for="token in bodyTokens(comment.body)" :key="token.key">
            <NuxtLink
              v-if="token.type === 'mention'"
              :to="mentionPath(token)"
              class="font-medium text-primary hover:underline"
            >
              {{ token.text }}
            </NuxtLink>
            <span v-else-if="token.type === 'hashtag'" class="font-medium text-primary">{{ token.text }}</span>
            <span v-else>{{ token.text }}</span>
          </template>
        </p>
        <div class="mt-1 flex items-center gap-1">
          <UButton
            :label="t('community.comments.reply')"
            icon="i-lucide-git-branch-plus"
            color="neutral"
            variant="ghost"
            size="3xs"
            @click="emit('reply', comment)"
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
      />
    </TransitionGroup>
  </li>
</template>

<style scoped>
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
</style>

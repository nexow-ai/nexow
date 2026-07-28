<script setup lang="ts">
// Inline threaded comment worktree under a post. Reading is public; adding is
// auth-gated (a signed-out send opens the auth modal). Owners can edit their
// own comments for one hour, and delete them anytime.
import { notify } from '~/utils/notify'
import type { CommunityComment } from '~/types/profileFeed'

const props = defineProps<{ postId: string }>()

const { t } = useI18n({ useScope: 'global' })
const auth = useAuth()
const { openAuth } = useAuthModal()
const {
  comments,
  loading,
  loadingEarlier,
  hasEarlier,
  posting,
  load,
  loadEarlier,
  add,
  edit,
  remove,
  startRealtime
} = useCommunityComments(props.postId)

const draft = ref('')
const replyingTo = ref<CommunityComment | null>(null)
const mentions = useMentionSuggestions(draft)

interface CommentBranch extends CommunityComment {
  children: CommentBranch[]
}

const commentBranches = computed<CommentBranch[]>(() => {
  const byId = new Map<string, CommentBranch>()
  const roots: CommentBranch[] = []

  for (const comment of comments.value) {
    byId.set(comment.id, { ...comment, children: [] })
  }

  for (const comment of byId.values()) {
    if (comment.parent_id && byId.has(comment.parent_id)) {
      byId.get(comment.parent_id)?.children.push(comment)
    } else {
      roots.push(comment)
    }
  }

  return roots
})

onMounted(() => {
  void load()
  startRealtime()
})

function authorName(comment: CommunityComment): string {
  return comment.author?.display_name || comment.author?.username || t('community.post.unnamed')
}

function startReply(comment: CommunityComment) {
  if (!auth.userId.value) {
    // Claims can lag the live session by a beat — only prompt when truly signed out.
    if (!auth.isAuthenticated.value) openAuth('email')
    return
  }
  replyingTo.value = comment
  const username = comment.author?.username
  draft.value = username ? `@${username} ` : ''
}

function cancelReply() {
  replyingTo.value = null
  draft.value = ''
}

// The suggestion list gets first claim on keys (Enter picks the highlighted
// mention); only an unconsumed Enter submits the comment.
function onDraftKeydown(e: KeyboardEvent) {
  if (mentions.handleKeydown(e)) return
  if (e.key === 'Enter') void send()
}

async function send() {
  if (!auth.userId.value) {
    if (!auth.isAuthenticated.value) openAuth('email')
    return
  }
  const { error } = await add(draft.value, replyingTo.value?.id ?? null)
  if (error) {
    if (error !== 'empty') notify({ level: 'error', title: t(`community.comments.errors.${error}`) })
    return
  }
  draft.value = ''
  replyingTo.value = null
}

async function onDelete(comment: CommunityComment) {
  const { error } = await remove(comment)
  if (error) notify({ level: 'error', title: t('community.comments.errors.failed') })
}

async function onEdit(comment: CommunityComment, body: string) {
  const { error } = await edit(comment, body)
  if (error && error !== 'empty') {
    notify({ level: 'error', title: t(`community.comments.errors.${error}`) })
  }
}
</script>

<template>
  <div class="mt-3 border-t border-[color-mix(in_oklch,gray_40%,transparent)] pt-3">
    <div v-if="loading && !comments.length" class="flex justify-center py-3">
      <UIcon name="i-lucide-loader-circle" class="size-4 animate-spin text-dimmed" />
    </div>

    <template v-else-if="commentBranches.length">
      <div v-if="hasEarlier" class="mb-2 flex justify-center">
        <UButton
          :label="t('community.comments.showEarlier')"
          icon="i-lucide-history"
          color="neutral"
          variant="ghost"
          size="3xs"
          :loading="loadingEarlier"
          @click="loadEarlier"
        />
      </div>
      <TransitionGroup tag="ul" name="comment-branch" class="flex flex-col gap-3">
        <CommunityCommentNode
          v-for="comment in commentBranches"
          :key="comment.id"
          :comment="comment"
          :viewer-id="auth.userId.value"
          @reply="startReply"
          @delete="onDelete"
          @edit="onEdit"
        />
      </TransitionGroup>
    </template>

    <p v-else class="py-1 text-center text-[11px] text-dimmed">{{ t('community.comments.empty') }}</p>

    <div v-if="replyingTo" class="mt-3 flex items-center gap-1.5 rounded-lg border border-primary/25 bg-primary/10 px-2 py-1.5 text-[11px] text-primary">
      <UIcon name="i-lucide-git-branch" class="size-3.5 shrink-0" />
      <span class="min-w-0 flex-1 truncate">{{ t('community.comments.replyingTo', { name: authorName(replyingTo) }) }}</span>
      <UButton
        icon="i-lucide-x"
        color="primary"
        variant="ghost"
        size="3xs"
        square
        :aria-label="t('community.comments.cancelReply')"
        @click="cancelReply"
      />
    </div>

    <CommunityMentionSuggestions
      v-if="mentions.open.value"
      class="mt-2"
      :suggestions="mentions.suggestions.value"
      :highlighted="mentions.highlighted.value"
      @pick="mentions.apply"
    />
    <div class="mt-2 flex items-center gap-1.5">
      <UInput
        v-model="draft"
        size="xs"
        class="flex-1"
        :placeholder="replyingTo ? t('community.comments.replyPlaceholder') : t('community.comments.placeholder')"
        :disabled="posting"
        @keydown="onDraftKeydown"
      />
      <UButton
        icon="i-lucide-send"
        color="primary"
        variant="ghost"
        size="xs"
        square
        :loading="posting"
        :aria-label="t('community.comments.add')"
        @click="send"
      />
    </div>
    <CommunityMentionChips
      v-if="mentions.mentionedProfiles.value.length"
      :profiles="mentions.mentionedProfiles.value"
    />
    <p class="mt-1.5 text-[10px] text-dimmed">{{ t('community.comments.syntaxHint') }}</p>
  </div>
</template>

<style scoped>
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

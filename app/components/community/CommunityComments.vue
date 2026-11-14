<script setup lang="ts">
// Inline threaded comment worktree under a post. Reading is public; adding is
// auth-gated (a signed-out send opens the auth modal). Owners can edit their
// own comments for one hour, and delete them anytime.
import { notify } from '~/utils/notify'
import type { CommunityComment } from '~/types/profileFeed'
import { appendEmojiPick } from '~/utils/community/emojiPick'
import { NEXOW_REPLIES_KEY, NEXOW_WRITING_STALE_MS, nexowReplyView, useNexowReplies } from '~/composables/community/useNexowReplies'
import { mentionsNexow } from '~/utils/community/nexowMention'

const props = withDefaults(defineProps<{
  postId: string
  /** inline = under a post, the thread and its composer flow with the card;
   *  rail = a column of its own (the post/asset modals' right side): the thread
   *  scrolls inside it and the composer stays pinned at its bottom. */
  layout?: 'inline' | 'rail'
}>(), { layout: 'inline' })

const rail = computed(() => props.layout === 'rail')
const threadEl = ref<HTMLElement | null>(null)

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
  toggleLike,
  startRealtime
} = useCommunityComments(props.postId)

// @nexow: "writing…" under the message that asked, the requester's failure line,
// and the kick after a send that called it (useNexowReplies).
const nexowReplies = useNexowReplies(props.postId)
const nexowNow = ref(Date.now())
let nexowClock: ReturnType<typeof setInterval> | null = null
function nexowViewFor(commentId: string | null) {
  return nexowReplyView(nexowReplies.forComment(commentId), auth.userId.value, nexowNow.value)
}
async function retryNexow(commentId: string | null) {
  const row = nexowReplies.forComment(commentId)
  if (row && !(await nexowReplies.retry(row))) {
    notify({ level: 'error', title: t('community.nexow.failed') })
  }
}
provide(NEXOW_REPLIES_KEY, { view: nexowViewFor, retry: retryNexow })
const postNexowView = computed(() => nexowViewFor(null))

// The jobs are only live while one is in flight, so a fresh "@nexow …" from
// someone else — it arrives on the comments channel — re-reads them; the job its
// insert filed opens the live channel until the reply lands. Older mentions can't
// show "writing…" any more (NEXOW_WRITING_STALE_MS), and the viewer's own sends
// load through afterSend.
const nexowChecked = new Set<string>()
watch(comments, (list) => {
  let asked = false
  for (const c of list) {
    if (nexowChecked.has(c.id)) continue
    nexowChecked.add(c.id)
    if (
      c.profile_id !== auth.userId.value &&
      Date.now() - Date.parse(c.created_at) < NEXOW_WRITING_STALE_MS &&
      !nexowReplies.forComment(c.id) &&
      mentionsNexow(c.body)
    ) asked = true
  }
  if (asked) void nexowReplies.load()
})

// "writing…" ages out after NEXOW_WRITING_STALE_MS; the clock only has to tick
// while something is being written.
function stopNexowClock() {
  if (!nexowClock) return
  clearInterval(nexowClock)
  nexowClock = null
}
watch(nexowReplies.writing, (on) => {
  nexowNow.value = Date.now()
  if (on && import.meta.client) nexowClock ??= setInterval(() => { nexowNow.value = Date.now() }, 30_000)
  else stopNexowClock()
})

const draft = ref('')
const replyingTo = ref<CommunityComment | null>(null)
const mentions = useMentionSuggestions(draft)
const composerEl = ref<HTMLElement | null>(null)
const canSend = computed(() => draft.value.trim().length > 0)

function focusComposer() {
  void nextTick(() => {
    const el = composerEl.value?.querySelector('textarea')
    if (!el) return
    el.focus()
    el.setSelectionRange(el.value.length, el.value.length)
  })
}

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
  void nexowReplies.load()
  nexowReplies.start()
})

onBeforeUnmount(stopNexowClock)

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
  focusComposer()
}

function cancelReply() {
  replyingTo.value = null
  draft.value = ''
}

// The suggestion list gets first claim on keys (Enter picks the highlighted
// mention); an unconsumed plain Enter submits, Shift+Enter inserts a newline.
function onDraftKeydown(e: KeyboardEvent) {
  if (mentions.handleKeydown(e)) return
  if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
    e.preventDefault()
    void send()
  }
}

async function send() {
  if (!auth.userId.value) {
    if (!auth.isAuthenticated.value) openAuth('email')
    return
  }
  const text = draft.value
  const { error, id } = await add(text, replyingTo.value?.id ?? null)
  if (error) {
    if (error !== 'empty') notify({ level: 'error', title: t(`community.comments.errors.${error}`) })
    return
  }
  if (id) void nexowReplies.afterSend(text, { commentId: id })
  const topLevel = !replyingTo.value
  draft.value = ''
  replyingTo.value = null
  // In the rail the thread scrolls on its own: bring a new top-level comment (it
  // lands last) into view. A reply lands inside its branch, where the viewer is.
  if (rail.value && topLevel) {
    void nextTick(() => {
      const el = threadEl.value
      if (el) el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' })
    })
  }
}

// The host's comment button (the reaction bar beside a rail) lands in the composer.
defineExpose({ focusComposer })

async function onDelete(comment: CommunityComment) {
  const { error } = await remove(comment)
  if (error) notify({ level: 'error', title: t('community.comments.errors.failed') })
}

// Auth-gated like a reply: a signed-out tap opens the modal rather than failing
// silently against RLS.
async function onLike(comment: CommunityComment) {
  if (!auth.userId.value) {
    if (!auth.isAuthenticated.value) openAuth('email')
    return
  }
  const { error } = await toggleLike(comment)
  if (error) notify({ level: 'error', title: t('community.actions.likeFailed') })
}

async function onEdit(comment: CommunityComment, body: string) {
  const { error } = await edit(comment, body)
  if (error && error !== 'empty') {
    notify({ level: 'error', title: t(`community.comments.errors.${error}`) })
  }
}
</script>

<template>
  <div
    :class="rail
      ? 'flex min-h-0 flex-col'
      : 'mt-3 border-t border-[color-mix(in_oklch,gray_40%,transparent)] pt-3'"
    :data-layout="layout"
  >
    <div
      ref="threadEl"
      :class="rail ? 'min-h-0 flex-1 overflow-y-auto overscroll-contain px-3 py-3' : ''"
      data-testid="comments-thread"
    >
      <CommunityNexowReplyStatus
        v-if="postNexowView"
        class="mb-2"
        :view="postNexowView"
        @retry="retryNexow(null)"
      />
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
            @like="onLike"
          />
        </TransitionGroup>
      </template>

      <p v-else-if="rail" class="flex flex-col items-center gap-2 py-10 text-center text-[11px] text-dimmed">
        <UIcon name="i-lucide-message-circle" class="size-5" />
        {{ t('community.comments.empty') }}
      </p>
      <p v-else class="py-1 text-center text-[11px] text-dimmed">{{ t('community.comments.empty') }}</p>
    </div>

    <!-- The composer: flows after the thread inline, pinned under it in the rail. -->
    <div
      :class="rail ? 'shrink-0 border-t border-[color-mix(in_oklch,gray_40%,transparent)] px-3 pb-3 pt-1' : ''"
      data-testid="comments-composer"
    >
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
      <div
        ref="composerEl"
        class="comment-composer mt-2 rounded-xl border border-[color-mix(in_oklch,gray_40%,transparent)] bg-elevated/35 transition-colors focus-within:border-primary/50 focus-within:ring-1 focus-within:ring-primary/25"
      >
        <UTextarea
          v-model="draft"
          autoresize
          :rows="2"
          :maxrows="8"
          variant="none"
          class="w-full"
          :ui="{ base: 'px-3 py-2.5 text-sm leading-6' }"
          :placeholder="replyingTo ? t('community.comments.replyPlaceholder') : t('community.comments.placeholder')"
          :disabled="posting"
          @keydown="onDraftKeydown"
        />
        <div class="flex items-center justify-between gap-2 px-2.5 pb-2">
          <div class="flex min-w-0 items-center gap-1">
            <AccountMessagesEmojiTrigger
              side="top"
              align="start"
              @select="(value, kind) => { draft = appendEmojiPick(draft, value, kind) }"
            />
            <p class="min-w-0 truncate text-[10px] text-dimmed">{{ t('community.comments.syntaxHint') }}</p>
          </div>
          <div class="flex shrink-0 items-center gap-2">
            <span class="hidden text-[10px] text-dimmed sm:inline">{{ t('community.comments.sendHint') }}</span>
            <UButton
              icon="i-lucide-send"
              color="primary"
              variant="soft"
              size="xs"
              square
              :loading="posting"
              :disabled="!canSend"
              :aria-label="t('community.comments.add')"
              @click="send"
            />
          </div>
        </div>
      </div>
      <CommunityMentionChips
        v-if="mentions.mentionedProfiles.value.length"
        :profiles="mentions.mentionedProfiles.value"
      />
    </div>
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

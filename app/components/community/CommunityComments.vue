<script setup lang="ts">
// Inline threaded comment worktree under a post. Reading is public; adding is
// auth-gated (a signed-out send opens the auth modal). Owners can edit their
// own comments for one hour, and delete them anytime.
import { notify } from '~/utils/notify'
import type { CommunityComment } from '~/types/profileFeed'
import { appendEmojiPick } from '~/utils/community/emojiPick'
import { NEXOW_REPLIES_KEY, NEXOW_WRITING_STALE_MS, nexowReplyView, useNexowReplies } from '~/composables/community/useNexowReplies'
import { mentionsNexow } from '~/utils/community/nexowMention'
import { COMMENT_MEDIA_ACCEPT, COMMENT_MEDIA_MAX_FILES, validateCommentMediaFiles } from '~/utils/community/commentMedia'
import { useIncomingComment, useUnreadComments } from '~/composables/community/useCommentArrivals'
import { useCommunityLive } from '~/composables/community/useCommunityLive'

const props = withDefaults(defineProps<{
  postId: string
  /** inline = under a post, the thread and its composer flow with the card;
   *  rail = a column of its own (the post/asset modals' right side): the thread
   *  scrolls inside it and the composer stays pinned at its bottom. */
  layout?: 'inline' | 'rail'
}>(), { layout: 'inline' })

// The rail's thread is its own scroller only BESIDE the post (lg+, where the hosts
// bound the column's height — see the `lg:` classes on the thread). Under the post
// it never scrolls, the overlay does; a scroll container that cannot scroll but
// still says overscroll-contain swallows the wheel instead of handing it on.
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
  refreshMedia,
  startRealtime
} = useCommunityComments(props.postId)

// ---- Comments that arrive while the thread is open ------------------------------
// Someone else's comment landing live: the composer shows a "…" bubble for the beat
// before the row is here, then the comment fades in. If the reader is at the end of
// the thread it simply appears (the rail keeps them at the bottom); further up, it
// is counted on the "new comments" pill instead, and nothing moves under them.
const endEl = ref<HTMLElement | null>(null)
// True until the observer says otherwise: without one (SSR, a test DOM) every
// comment "simply appears", which is the safe reading.
const atBottom = ref(true)
const reducedMotion = () => import.meta.client && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches === true

const live = useCommunityLive()
const incoming = useIncomingComment({
  viewerId: auth.userId,
  subscribe: listener => live.onActivity(props.postId, listener)
})
const unread = useUnreadComments({
  comments,
  viewerId: auth.userId,
  atBottom,
  onArrive: (_arrived, read) => {
    incoming.settle()
    // The rail scrolls on its own: stay with the newest, as a chat would.
    if (read && rail.value) {
      void nextTick(() => {
        const el = threadEl.value
        if (el) el.scrollTo({ top: el.scrollHeight })
      })
    }
  }
})

// One observer for "the end of the thread is on screen" and "this unread comment
// has been on screen". Against the viewport, not the thread: inline, and under the
// post on a narrow modal, the thread does not scroll — something above it does —
// and the viewport root accounts for every clip in between.
let seenObserver: IntersectionObserver | null = null
const watchedUnread = new Map<string, Element>()
function onSeen(entries: IntersectionObserverEntry[]) {
  for (const entry of entries) {
    if (entry.target === endEl.value) {
      atBottom.value = entry.isIntersecting
      continue
    }
    const id = (entry.target as HTMLElement).dataset.commentId
    if (entry.isIntersecting && id) unread.markRead(id)
  }
}
function unreadElements(): HTMLElement[] {
  const ids = new Set(unread.unreadIds.value)
  if (!ids.size) return []
  return [...(threadEl.value?.querySelectorAll<HTMLElement>('[data-comment-id]') ?? [])]
    .filter(el => ids.has(el.dataset.commentId ?? ''))
}
watch(unread.unreadIds, (ids) => {
  const wanted = new Set(ids)
  for (const [id, el] of watchedUnread) {
    if (wanted.has(id)) continue
    seenObserver?.unobserve(el)
    watchedUnread.delete(id)
  }
  if (!seenObserver) return
  for (const el of unreadElements()) {
    const id = el.dataset.commentId!
    if (watchedUnread.has(id)) continue
    watchedUnread.set(id, el)
    seenObserver.observe(el)
  }
}, { flush: 'post' })

/** The pill: go to the first comment not seen yet (document order — a reply can
 *  be unread in the middle of the thread). */
function jumpToUnread() {
  const target = unreadElements()[0] ?? endEl.value
  target?.scrollIntoView({ behavior: reducedMotion() ? 'auto' : 'smooth', block: 'center' })
}

// A reply can land ABOVE what the reader is looking at. Browsers with scroll
// anchoring hold the view by themselves; where it is missing, hold it by hand:
// remember where the first on-screen comment sits before the list changes, and put
// it back after.
function scrollHost(): HTMLElement | null {
  let el: HTMLElement | null = threadEl.value
  while (el && el !== document.body) {
    if (/(auto|scroll)/.test(getComputedStyle(el).overflowY) && el.scrollHeight > el.clientHeight) return el
    el = el.parentElement
  }
  return document.scrollingElement as HTMLElement | null
}
const nativeAnchoring = import.meta.client && typeof CSS !== 'undefined' && CSS.supports?.('overflow-anchor', 'auto') === true
let held: { host: HTMLElement, el: HTMLElement, top: number } | null = null
watch(comments, () => {
  held = null
  if (!import.meta.client || nativeAnchoring || !threadEl.value) return
  const host = scrollHost()
  if (!host) return
  const edge = host === document.scrollingElement ? 0 : host.getBoundingClientRect().top
  for (const el of threadEl.value.querySelectorAll<HTMLElement>('[data-comment-id]')) {
    const box = el.getBoundingClientRect()
    if (box.bottom <= edge) continue
    held = { host, el, top: box.top }
    break
  }
}, { flush: 'pre' })
watch(comments, () => {
  if (!held) return
  const { host, el, top } = held
  held = null
  if (!el.isConnected) return
  const shift = el.getBoundingClientRect().top - top
  if (Math.abs(shift) >= 1) host.scrollTop += shift
}, { flush: 'post' })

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
const mediaFiles = shallowRef<File[]>([])
const hasMediaDraft = ref(false)
const mediaInput = useTemplateRef<HTMLInputElement>('mediaInput')
const commentId = ref(crypto.randomUUID())
const uploadProgress = ref<number | null>(null)
const replyingTo = ref<CommunityComment | null>(null)
const mentions = useMentionSuggestions(draft)
const composerEl = ref<HTMLElement | null>(null)
const canSend = computed(() => !posting.value && (draft.value.trim().length > 0 || mediaFiles.value.length > 0))

function resetDraft() {
  draft.value = ''
  mediaFiles.value = []
  hasMediaDraft.value = false
  replyingTo.value = null
  commentId.value = crypto.randomUUID()
  uploadProgress.value = null
}
watch(auth.userId, (owner, previous) => { if (previous && owner !== previous) resetDraft() })

function addMedia(files: File[]) {
  if (posting.value) return
  const combined = [...mediaFiles.value, ...files]
  const error = validateCommentMediaFiles(combined)
  if (error) {
    notify({ level: 'error', title: t(`community.comments.errors.${error}`) })
    return
  }
  mediaFiles.value = combined
  if (files.length) hasMediaDraft.value = true
}
function pickMedia() {
  if (!auth.userId.value) {
    if (!auth.isAuthenticated.value) openAuth('email')
    return
  }
  mediaInput.value?.click()
}
function onMediaPicked(event: Event) {
  const input = event.target as HTMLInputElement
  addMedia(Array.from(input.files ?? []))
  input.value = ''
}
function onPaste(event: ClipboardEvent) {
  const files = Array.from(event.clipboardData?.files ?? []).filter(file => /^(image|video)\//.test(file.type))
  if (!files.length) return
  if (!event.clipboardData?.getData('text/plain')) event.preventDefault()
  addMedia(files)
}
function removeMedia(index: number) {
  if (!posting.value) mediaFiles.value = mediaFiles.value.filter((_, position) => position !== index)
}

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
  // Whatever the first window holds was already there; only what lands after it
  // is an arrival.
  void load().finally(unread.prime)
  startRealtime()
  void nexowReplies.load()
  nexowReplies.start()
  if (typeof IntersectionObserver !== 'undefined') {
    seenObserver = new IntersectionObserver(onSeen)
    watch(endEl, (el, previous) => {
      if (previous) seenObserver?.unobserve(previous)
      if (el) seenObserver?.observe(el)
    }, { immediate: true })
  }
})

onBeforeUnmount(() => {
  stopNexowClock()
  seenObserver?.disconnect()
  seenObserver = null
})

function authorName(comment: CommunityComment): string {
  return comment.author?.display_name || comment.author?.username || t('community.post.unnamed')
}

function startReply(comment: CommunityComment) {
  if (posting.value) return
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
  if (posting.value) return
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
  if (posting.value) return
  if (!auth.userId.value) {
    if (!auth.isAuthenticated.value) openAuth('email')
    return
  }
  if (!canSend.value) return
  const text = draft.value
  const owner = auth.userId.value, attemptedId = commentId.value
  let result: { error?: string; id?: string }
  try {
    result = hasMediaDraft.value
      ? await add(text, replyingTo.value?.id ?? null, {
        commentId: attemptedId, files: [...mediaFiles.value],
        onProgress: fraction => { if (commentId.value === attemptedId && auth.userId.value === owner) uploadProgress.value = fraction }
      })
      : await add(text, replyingTo.value?.id ?? null)
  } catch {
    result = { error: 'failed' }
  }
  if (commentId.value !== attemptedId || auth.userId.value !== owner) return
  uploadProgress.value = null
  const { error, id } = result
  if (error) {
    if (error === 'alreadySent' && id) commentId.value = crypto.randomUUID()
    if (error !== 'empty') notify({ level: 'error', title: t(`community.comments.errors.${error}`) })
    return
  }
  if (hasMediaDraft.value && id !== attemptedId) {
    notify({ level: 'error', title: t('community.comments.errors.failed') })
    return
  }
  if (id) void nexowReplies.afterSend(text, { commentId: id })
  const topLevel = !replyingTo.value
  resetDraft()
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
async function onRefreshMedia(comment: CommunityComment) {
  try { await refreshMedia(comment.id) }
  catch { notify({ level: 'error', title: t('community.comments.mediaUnavailable') }) }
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
      :class="rail ? 'min-h-0 flex-1 px-3 py-3 lg:overflow-y-auto lg:overscroll-contain' : ''"
      data-testid="comments-thread"
    >
      <CommunityNexowReplyStatus
        v-if="postNexowView"
        class="mb-2"
        :view="postNexowView"
        @retry="retryNexow(null)"
      />
      <div v-if="loading && !comments.length" class="flex justify-center py-3">
        <UiLoadingSkeleton />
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
            @refresh-media="onRefreshMedia"
          />
        </TransitionGroup>
      </template>

      <p v-else-if="rail" class="flex flex-col items-center gap-2 py-10 text-center text-[11px] text-dimmed">
        <UIcon name="i-lucide-message-circle" class="size-5" />
        {{ t('community.comments.empty') }}
      </p>
      <p v-else class="py-1 text-center text-[11px] text-dimmed">{{ t('community.comments.empty') }}</p>

      <CommunityNewCommentsPill :count="unread.unreadCount.value" @jump="jumpToUnread" />
      <!-- "At the bottom" = within reach of the end: the marker reaches 6rem up
           from it, takes no room and is never painted. -->
      <div class="pointer-events-none relative h-0" aria-hidden="true">
        <div ref="endEl" class="absolute bottom-0 left-0 h-24 w-px" data-testid="comments-end" />
      </div>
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
          :disabled="posting"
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
        class="comment-composer relative mt-2 rounded-xl border border-[color-mix(in_oklch,gray_40%,transparent)] bg-elevated/35 transition-colors focus-within:border-primary/50 focus-within:ring-1 focus-within:ring-primary/25"
      >
        <!-- Someone's comment is on its way in: a "…" bubble riding the top edge of
             the box (out of flow, so the composer never shifts). -->
        <Transition name="comment-incoming">
          <span
            v-if="incoming.incoming.value"
            class="comment-incoming absolute -top-2.5 left-3 z-10 flex h-5 items-center gap-[3px] rounded-full rounded-bl-sm border border-primary/30 bg-default px-2 shadow-sm"
            role="status"
            data-testid="comment-incoming"
          >
            <span class="sr-only">{{ t('community.comments.incoming') }}</span>
            <span v-for="n in 3" :key="n" class="comment-incoming-dot" aria-hidden="true" />
          </span>
        </Transition>
        <CommunityMentionHighlight :value="draft">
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
            @paste="onPaste"
          />
        </CommunityMentionHighlight>
        <CommunityComposerMedia
          v-if="mediaFiles.length"
          class="mx-2.5 mb-2"
          :files="mediaFiles"
          :max="COMMENT_MEDIA_MAX_FILES"
          :disabled="posting"
          @remove="removeMedia"
        />
        <p v-if="uploadProgress !== null && posting" class="px-3 pb-2 text-xs text-muted" role="status">
          {{ t('community.comments.uploadingMedia', { percent: Math.round(uploadProgress * 100) }) }}
        </p>
        <div class="flex items-center justify-between gap-2 px-2.5 pb-2">
          <div class="flex min-w-0 items-center gap-1">
            <input ref="mediaInput" type="file" :accept="COMMENT_MEDIA_ACCEPT" multiple class="hidden" data-testid="comment-media-input" :disabled="posting" @change="onMediaPicked">
            <UButton
              icon="i-lucide-image-plus"
              color="neutral"
              variant="ghost"
              size="xs"
              square
              :disabled="posting || mediaFiles.length >= COMMENT_MEDIA_MAX_FILES"
              :aria-label="t('community.comments.addMedia')"
              @click="pickMedia"
            />
            <AccountMessagesEmojiTrigger
              side="top"
              align="start"
              @select="(value, kind) => { draft = appendEmojiPick(draft, value, kind) }"
            />
            <!-- GIFs had a door of their own nowhere: they sat behind the smiley,
                 one more toggle deep. -->
            <AccountMessagesEmojiPicker
              start-on="gifs"
              side="top"
              align="start"
              @select="(value, kind) => { draft = appendEmojiPick(draft, value, kind) }"
            >
              <UButton
                label="GIF"
                color="neutral"
                variant="ghost"
                size="xs"
                class="px-1.5 text-[11px] font-bold tracking-wide"
                :aria-label="t('account.messages.emoji.gifs')"
                data-testid="comment-gif-button"
              />
            </AccountMessagesEmojiPicker>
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

.comment-incoming-dot {
  width: 4px;
  height: 4px;
  border-radius: 9999px;
  background: var(--ui-primary);
  animation: comment-incoming-dot 1.1s ease-in-out infinite;
}

.comment-incoming-dot:nth-child(3) {
  animation-delay: 140ms;
}

.comment-incoming-dot:nth-child(4) {
  animation-delay: 280ms;
}

@keyframes comment-incoming-dot {
  0%,
  60%,
  100% {
    opacity: 0.35;
    transform: translateY(0);
  }
  30% {
    opacity: 1;
    transform: translateY(-2px);
  }
}

.comment-incoming-enter-active,
.comment-incoming-leave-active {
  transition: opacity 160ms ease, transform 160ms ease;
}

.comment-incoming-enter-from,
.comment-incoming-leave-to {
  opacity: 0;
  transform: translateY(3px) scale(0.9);
}

@media (prefers-reduced-motion: reduce) {
  .comment-branch-enter-active,
  .comment-branch-leave-active,
  .comment-incoming-enter-active,
  .comment-incoming-leave-active {
    transition: opacity 120ms linear;
  }

  .comment-branch-enter-from,
  .comment-branch-leave-to,
  .comment-incoming-enter-from,
  .comment-incoming-leave-to {
    transform: none;
  }

  .comment-incoming-dot {
    animation: none;
    opacity: 0.8;
  }
}
</style>

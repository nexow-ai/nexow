<script setup lang="ts">
// The You tab's answer surface: the comments, replies and @mentions aimed at
// the viewer, filtered out of the shared notifications store (the same rows the
// dock badge counts), each quoting what the actor actually said with an inline
// reply box — so answering happens right here instead of a jump to every post
// page. Replying or opening the post marks the row read through the store, so
// the dock badge stays in sync. Likes/follows stay in the dock popup.
import { notify } from '~/utils/notify'
import { ANSWERABLE_NOTIFICATION_TYPES } from '~/composables/community/useCommunityNotifications'
import type { Database } from '~/types/database.types'
import type { CommunityNotification } from '~/types/profileFeed'
import { useRelativeTime } from '~/composables/ui-chrome/useRelativeTime'
import { appendEmojiPick } from '~/utils/community/emojiPick'
import { mentionsNexow } from '~/utils/community/nexowMention'

const { t } = useI18n({ useScope: 'global' })
const { relativeTime } = useRelativeTime(() => t('community.time.now'))
const supabase = useSupabaseClient<Database>()
const auth = useAuth()
const store = useCommunityNotifications()
const { openCommunityProfile } = useCommunity()

const rows = computed(() =>
  store.items.value.filter((n) => (ANSWERABLE_NOTIFICATION_TYPES as readonly string[]).includes(n.type))
)

// The dock normally loads the store on sign-in; cover a directly-opened tab.
onMounted(() => {
  if (!store.items.value.length && !store.loading.value) void store.load()
})

// --- quoted context ---------------------------------------------------------
// A notification row only carries ids. Quote the triggering text: comment_id →
// the comment body, a post mention (no comment_id) → the post body. Ids that no
// longer resolve (deleted since) render a tombstone, and a reply then degrades
// to a top-level comment so the insert can't hit a dangling parent.
interface QuoteCtx { body: string | null, deleted?: boolean }
const commentCtx = ref(new Map<string, QuoteCtx>())
const postCtx = ref(new Map<string, QuoteCtx>())

watch(rows, async (list) => {
  const commentIds = [...new Set(
    list.flatMap((n) => n.comment_id && !commentCtx.value.has(n.comment_id) ? [n.comment_id] : [])
  )]
  const postIds = [...new Set(
    list.flatMap((n) => !n.comment_id && n.post_id && !postCtx.value.has(n.post_id) ? [n.post_id] : [])
  )]
  await Promise.all([
    (async () => {
      if (!commentIds.length) return
      const { data, error } = await supabase.from('profile_post_comments').select('id, body').in('id', commentIds)
      if (error) return
      const found = new Map((data ?? []).map((row) => [row.id, row.body]))
      for (const id of commentIds) {
        commentCtx.value.set(id, found.has(id) ? { body: found.get(id) ?? null } : { body: null, deleted: true })
      }
    })(),
    (async () => {
      if (!postIds.length) return
      const { data, error } = await supabase.from('profile_posts').select('id, body').in('id', postIds)
      if (error) return
      const found = new Map((data ?? []).map((row) => [row.id, row.body]))
      for (const id of postIds) {
        postCtx.value.set(id, found.has(id) ? { body: found.get(id) ?? null } : { body: null, deleted: true })
      }
    })()
  ])
}, { immediate: true })

function quoteFor(n: CommunityNotification): QuoteCtx | null {
  if (n.comment_id) return commentCtx.value.get(n.comment_id) ?? null
  if (n.post_id) return postCtx.value.get(n.post_id) ?? null
  return null
}

function actorName(n: CommunityNotification): string {
  return n.actor?.display_name || n.actor?.username || t('community.post.unnamed')
}

function iconFor(type: CommunityNotification['type']): string {
  if (type === 'comment') return 'i-lucide-message-circle'
  if (type === 'reply') return 'i-lucide-reply'
  return 'i-lucide-at-sign'
}

// --- inline reply (one editor open at a time) -------------------------------
const openId = ref<string | null>(null)
const draft = ref('')
const sending = ref(false)
/** Rows answered this session — they swap the Reply button for a check. */
const repliedIds = ref(new Set<string>())
const mentions = useMentionSuggestions(draft)

function toggleReply(n: CommunityNotification) {
  if (openId.value === n.id) {
    openId.value = null
    draft.value = ''
    return
  }
  openId.value = n.id
  const username = n.actor?.username
  draft.value = username ? `@${username} ` : ''
}

// The suggestion list gets first claim on keys (Enter picks the highlighted
// mention); only an unconsumed Enter submits the reply.
function onDraftKeydown(e: KeyboardEvent) {
  if (mentions.handleKeydown(e)) return
  if (e.key === 'Enter') void send()
}

async function send() {
  const n = rows.value.find((row) => row.id === openId.value)
  const uid = auth.userId.value
  const body = draft.value.trim()
  if (!n || !uid || !n.post_id || !body || sending.value) return
  sending.value = true
  try {
    const parentGone = n.comment_id ? commentCtx.value.get(n.comment_id)?.deleted : false
    const { data: added, error } = await supabase.from('profile_post_comments').insert({
      post_id: n.post_id,
      profile_id: uid,
      parent_id: parentGone ? null : n.comment_id,
      body
    }).select('id').single()
    if (error) {
      notify({ level: 'error', title: t('community.comments.errors.failed') })
      return
    }
    // "@nexow …" — also what a reply to @nexow's own answer starts with, since the
    // draft is pre-addressed to the actor: start the reply now (best effort — the
    // per-minute sweep runs it otherwise).
    if (added?.id && mentionsNexow(body)) {
      void $fetch('/api/nexow/replies/kick', { method: 'POST', body: { commentId: added.id } }).catch(() => {})
    }
    void store.markOneRead(n)
    repliedIds.value.add(n.id)
    openId.value = null
    draft.value = ''
  } finally {
    sending.value = false
  }
}

// "Open post" pops the full interactive card (media, widget, reactions,
// comments) in place — the inbox stays where it is.
const modalPostId = ref<string | null>(null)
/** The open post came from a comment, reply or mention: its comments open with it. */
const modalFromComment = ref(false)

function openPost(n: CommunityNotification) {
  void store.markOneRead(n)
  if (n.post_id) {
    modalFromComment.value = ['comment', 'reply', 'mention'].includes(n.type)
    modalPostId.value = n.post_id
  }
}

function removeNotification(n: CommunityNotification) {
  void store.removeOne(n)
}

function onActorClick(n: CommunityNotification) {
  openCommunityProfile(n.actor?.username)
}
</script>

<template>
  <div class="overflow-y-auto">
    <div v-if="store.loading.value && !rows.length" class="flex justify-center py-8">
      <UiLoadingSkeleton />
    </div>

    <div v-else-if="!rows.length" class="flex flex-col items-center justify-center gap-2 px-6 py-10 text-center">
      <UIcon name="i-lucide-at-sign" class="size-8 text-dimmed" />
      <p class="text-sm text-muted">{{ t('community.you.inbox.empty') }}</p>
    </div>

    <ul v-else class="flex flex-col">
      <li
        v-for="n in rows"
        :key="n.id"
        class="border-b border-default px-3 py-2.5"
        :class="n.read ? '' : 'bg-primary/5'"
      >
        <div class="flex items-center gap-2">
          <button
            type="button"
            class="shrink-0 rounded-full focus:outline-none focus-visible:ring-2 focus-visible:ring-primary/60"
            :aria-label="actorName(n)"
            @click="onActorClick(n)"
          >
            <span class="relative block rounded-full">
              <UAvatar :src="n.actor?.avatar_url ?? undefined" :alt="actorName(n)" size="sm" />
              <span class="absolute -bottom-0.5 -right-0.5 flex size-4 items-center justify-center rounded-full bg-default">
                <UIcon :name="iconFor(n.type)" class="size-3 text-muted" />
              </span>
            </span>
          </button>
          <p class="min-w-0 flex-1 text-xs leading-5 text-default">
            <button
              type="button"
              class="font-medium text-highlighted hover:underline focus:outline-none"
              @click="onActorClick(n)"
            >{{ actorName(n) }}</button>
            {{ ' ' + t(`community.notifications.actions.${n.type}`) }}
          </p>
          <span class="shrink-0 text-[10px] text-dimmed">{{ relativeTime(n.created_at) }}</span>
          <UButton
            icon="i-lucide-trash-2"
            color="neutral"
            variant="ghost"
            size="3xs"
            square
            class="shrink-0 opacity-50 transition-opacity hover:opacity-100"
            :aria-label="t('community.you.inbox.remove')"
            @click="removeNotification(n)"
          />
          <UTooltip v-if="!n.read" :text="t('community.you.inbox.markRead')">
            <button
              type="button"
              class="flex size-4 shrink-0 items-center justify-center rounded-full focus:outline-none focus-visible:ring-2 focus-visible:ring-primary/60"
              :aria-label="t('community.you.inbox.markRead')"
              @click="store.markOneRead(n)"
            >
              <span class="size-1.5 rounded-full bg-primary" />
            </button>
          </UTooltip>
        </div>

        <div
          v-if="quoteFor(n)"
          class="ml-9 mt-1.5 rounded-md border-l-2 border-accented bg-elevated/50 px-2 py-1.5 text-xs text-muted"
        >
          <span v-if="quoteFor(n)?.deleted" class="italic text-dimmed">
            {{ t('community.you.inbox.deleted') }}
          </span>
          <p v-else class="line-clamp-3 whitespace-pre-wrap break-words">
            <CommunityRichText :body="quoteFor(n)?.body ?? ''" />
          </p>
        </div>

        <div class="ml-9 mt-1.5 flex items-center gap-1">
          <UButton
            v-if="repliedIds.has(n.id)"
            icon="i-lucide-check"
            :label="t('community.you.inbox.replied')"
            color="success"
            variant="ghost"
            size="3xs"
            disabled
          />
          <UButton
            v-else-if="n.post_id"
            icon="i-lucide-reply"
            :label="t('community.comments.reply')"
            :color="openId === n.id ? 'primary' : 'neutral'"
            :variant="openId === n.id ? 'soft' : 'ghost'"
            size="3xs"
            @click="toggleReply(n)"
          />
          <UButton
            v-if="n.post_id"
            icon="i-lucide-external-link"
            :label="t('community.you.inbox.openPost')"
            color="neutral"
            variant="ghost"
            size="3xs"
            @click="openPost(n)"
          />
        </div>

        <div v-if="openId === n.id" class="ml-9 mt-1.5">
          <CommunityMentionSuggestions
            v-if="mentions.open.value"
            class="mb-1.5"
            :suggestions="mentions.suggestions.value"
            :highlighted="mentions.highlighted.value"
            @pick="mentions.apply"
          />
          <div class="flex items-center gap-1.5">
            <AccountMessagesEmojiTrigger
              side="top"
              align="start"
              @select="(value, kind) => { draft = appendEmojiPick(draft, value, kind) }"
            />
            <CommunityMentionHighlight :value="draft" class="min-w-0 flex-1">
              <UInput
                v-model="draft"
                size="xs"
                class="w-full"
                :placeholder="t('community.comments.replyPlaceholder')"
                :disabled="sending"
                autofocus
                @keydown="onDraftKeydown"
              />
            </CommunityMentionHighlight>
            <UButton
              icon="i-lucide-send"
              color="primary"
              variant="ghost"
              size="xs"
              square
              :loading="sending"
              :aria-label="t('community.comments.add')"
              @click="send"
            />
          </div>
          <CommunityMentionChips
            v-if="mentions.mentionedProfiles.value.length"
            :profiles="mentions.mentionedProfiles.value"
          />
        </div>
      </li>

      <li v-if="store.hasMore.value" class="flex justify-center py-2">
        <UButton
          :label="t('community.notifications.loadMore')"
          color="neutral"
          variant="ghost"
          size="3xs"
          :loading="store.loadingMore.value"
          @click="store.loadMore()"
        />
      </li>
    </ul>

    <CommunityPostModal v-model:post-id="modalPostId" :start-with-comments="modalFromComment" />
  </div>
</template>

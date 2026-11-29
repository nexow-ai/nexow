<script setup lang="ts">
// One Community Chat room's thread: header + message list + composer. Mirrors
// MessagesGroupChat.vue's shape (shared scroll behaviour, day separators +
// consecutive-run grouping) generalized over 5 message kinds instead of one,
// with the room-management affordances (Members/Leave/Delete) a DM group
// never needed since it's closed at creation.
import { pastedImages } from '~/utils/community/pasteImages'
import { notify } from '~/utils/notify'
import { useAuth } from '~/composables/account/useAuth'
import { useChatRooms, type ChatRoomSummary } from '~/composables/community/useChatRooms'
import { useChatRoomChat, type ChatRoomMessage } from '~/composables/community/useChatRoomChat'
import { useChatMediaUpload } from '~/composables/community/useChatMediaUpload'
import { useChatScroll } from '~/composables/community/useChatScroll'
import { ROOM_REPORT_REASONS, useChatRoomModeration, type RoomReportReason } from '~/composables/community/useChatRoomModeration'
import { roomPreviewKey } from '~/utils/community/roomPreview'
import type { Database } from '~/types/database.types'
import { roomLiveConfigured, useRoomLive } from '~/composables/community/useRoomLive'
import { useCommunityCompose } from '~/composables/community/useCommunityCompose'
import type { ShareMenuItem } from '~/composables/community/useShareMenu'
import { buildChatRoomRows, dayKey } from '~/utils/community/chatRoomRows'
import { publicRoomUrl } from '~/utils/community/roomUrl'
import type { EmojiPickKind, EmojiPickMeta } from '~/utils/community/emojiPick'

const props = defineProps<{ room: ChatRoomSummary, crt?: boolean }>()
const emit = defineEmits<{ back: [] }>()

const { t, locale } = useI18n({ useScope: 'global' })
const auth = useAuth()
const { markRead, leaveRoom, deleteRoom, setNotifyLevel } = useChatRooms()
const chat = useChatRoomChat(props.room.id)
const media = useChatMediaUpload()
const compose = useCommunityCompose()
const { el: listEl, atBottom, onScroll, scrollToBottom, follow, prepend } = useChatScroll()

const draft = ref('')
const composerEl = ref<{ textareaRef?: HTMLTextAreaElement | null } | null>(null)
const openedAt = Date.now()
const fileInput = ref<HTMLInputElement | null>(null)
const uploadingMedia = ref(false)
const membersOpen = ref(false)
const settingsOpen = ref(false)
const scheduleOpen = ref(false)
const attachScreenOpen = ref(false)

// ---- A pinned live screen (0212) -------------------------------------------------------------
async function onDetachScreen(): Promise<void> {
  const { error } = await supabase.rpc('detach_room_screen', { p_room: props.room.id })
  if (error) notify({ level: 'error', title: t('community.chat.screen.errors.failed') })
}
const confirmDeleteOpen = ref(false)

const rows = computed(() => buildChatRoomRows(chat.messages.value, { viewerId: auth.userId.value, openedAt }))

// Ownership is the viewer's members role (useChatRooms reads it with the room list), not
// creator_id: chat_room_promote_owner hands a room to another member when its owner leaves.
// The server re-checks every owner action (RLS' is_chat_room_owner).
const viewerIsOwner = computed(() => props.room.viewerRole === 'owner')

// ---- Moderation (useChatRoomModeration, 0208) -----------------------------------------------
// Moderators: the room's owner and moderators, or — in Main, which has neither — official
// accounts. The server re-checks every action; this decides what to offer.
const moderation = useChatRoomModeration(props.room.id)
const supabase = useSupabaseClient<Database>()
const canModerate = computed(() => props.room.kind === 'main'
  ? moderation.isStaff.value
  : props.room.viewerRole === 'owner' || props.room.viewerRole === 'moderator')
const banTarget = ref<ChatRoomMessage | null>(null)
// Slow mode: when sending opens again for the viewer (moderators are exempt).
const slowUntil = ref(0)
const now = ref(Date.now())
let slowClock: ReturnType<typeof setInterval> | null = null
const slowWait = computed(() => Math.max(0, Math.ceil((slowUntil.value - now.value) / 1000)))
watch(slowUntil, (until) => {
  if (slowClock) clearInterval(slowClock)
  slowClock = null
  if (until > Date.now()) {
    now.value = Date.now()
    slowClock = setInterval(() => {
      now.value = Date.now()
      if (now.value >= slowUntil.value && slowClock) {
        clearInterval(slowClock)
        slowClock = null
      }
    }, 500)
  }
})
const composerLocked = computed(() => moderation.muted.value || slowWait.value > 0)
const composerPlaceholder = computed(() => {
  if (moderation.muted.value) {
    const until = moderation.myMute.value?.expiresAt
    return until
      ? t('community.chat.mod.youAreMutedUntil', { time: clockTime(until) })
      : t('community.chat.mod.youAreMuted')
  }
  if (slowWait.value > 0) return t('community.chat.mod.slowModeWait', { s: slowWait.value })
  return t('community.chat.thread.placeholder')
})

onBeforeUnmount(() => { if (slowClock) clearInterval(slowClock) })

/** After a send that counted against slow mode, or a refused one, hold the composer. */
function holdForSlowMode(retryAt?: number): void {
  if (retryAt) slowUntil.value = retryAt
  else if (props.room.slowModeSeconds > 0 && !canModerate.value) slowUntil.value = Date.now() + props.room.slowModeSeconds * 1000
}

function authorName(message: ChatRoomMessage): string {
  return message.sender?.display_name || message.sender?.username || t('community.post.unnamed')
}

async function onPin(message: ChatRoomMessage, pinned: boolean) {
  const { error } = await moderation.pin(message.id, pinned)
  if (error) notify({ level: 'error', title: t(`community.chat.mod.errors.${error}`) })
}

async function onReport(messageId: string | null, reason: RoomReportReason) {
  const { error } = await moderation.report(messageId, reason)
  if (error && error !== 'duplicate') notify({ level: 'error', title: t(`community.chat.mod.errors.${error}`) })
  else notify({ level: 'success', title: t('community.report.sent') })
}

async function onMuteAuthor(message: ChatRoomMessage, minutes: number | null) {
  const { error } = await moderation.mute(message.senderId, minutes)
  if (error) notify({ level: 'error', title: t(`community.chat.mod.errors.${error}`) })
  else notify({ level: 'success', title: t('community.chat.mod.done.mute', { name: authorName(message) }) })
}

async function onConfirmBan() {
  const target = banTarget.value
  banTarget.value = null
  if (!target) return
  const { error } = await moderation.ban(target.senderId)
  if (error) notify({ level: 'error', title: t(`community.chat.mod.errors.${error}`) })
  else notify({ level: 'success', title: t('community.chat.mod.done.ban', { name: authorName(target) }) })
}

// ---- Conversation (0209): replies, edits, reactions, @mentions ------------------------------
const replyingTo = ref<ChatRoomMessage | null>(null)
const editing = ref<ChatRoomMessage | null>(null)
let stashedDraft = ''
const mentions = useMentionSuggestions(draft)
const EDIT_WINDOW_MS = 15 * 60 * 1000

function editable(message: ChatRoomMessage): boolean {
  return message.kind === 'text' && !message.deletedAt && message.senderId === auth.userId.value
    && Date.now() - Date.parse(message.createdAt) < EDIT_WINDOW_MS
}

function snippetOf(message: ChatRoomMessage): string {
  if (message.body) return message.body.replace(/\s+/g, ' ').trim().slice(0, 140)
  const key = roomPreviewKey(`[${message.kind}]`)
  return key ? t(key) : ''
}

function replyQuote(message: ChatRoomMessage) {
  const parent = chat.parentOf(message)
  if (!message.replyToId) return null
  if (!parent) return { author: '…', snippet: '', deleted: false }
  return { author: authorName(parent), snippet: snippetOf(parent), deleted: !!parent.deletedAt }
}

function myEmoji(message: ChatRoomMessage): string[] {
  return Object.keys(message.reactionCounts).filter((emoji) => chat.reactedWith(message.id, emoji))
}

async function onReact(message: ChatRoomMessage, emoji: string) {
  const { error } = await chat.toggleReaction(message.id, emoji)
  if (error) notify({ level: 'error', title: t(`community.chat.react.errors.${error}`) })
}

function onReply(message: ChatRoomMessage) {
  editing.value = null
  replyingTo.value = message
  composerEl.value?.textareaRef?.focus()
}

function onEdit(message: ChatRoomMessage) {
  replyingTo.value = null
  if (!editing.value) stashedDraft = draft.value
  editing.value = message
  draft.value = message.body ?? ''
  composerEl.value?.textareaRef?.focus()
}

function cancelCompose() {
  if (editing.value) draft.value = stashedDraft
  editing.value = null
  replyingTo.value = null
}

function onComposerKeydown(e: KeyboardEvent) {
  if (mentions.handleKeydown(e)) return
  if (e.key === 'Escape' && (editing.value || replyingTo.value)) {
    e.preventDefault()
    cancelCompose()
    return
  }
  if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
    e.preventDefault()
    void onSend()
  }
}

const notifyItems = computed(() => (['all', 'mentions', 'none'] as const).map((level) => ({
  label: t(`community.chat.notify.${level}`),
  icon: props.room.notifyLevel === level ? 'i-lucide-check' : 'i-lucide-dot',
  onSelect: () => {
    void setNotifyLevel(props.room.id, level).then(({ error }) => {
      if (error) notify({ level: 'error', title: t(`community.chat.errors.${error}`) })
    })
  }
})))

function onJumpToMessage(messageId: string) {
  const el = document.getElementById(`room-msg-${messageId}`)
  if (el) el.scrollIntoView({ behavior: 'smooth', block: 'center' })
  else notify({ level: 'info', title: t('community.chat.mod.pinnedFurtherBack') })
}

// ---- Live sessions (useRoomLive, 0205) ------------------------------------------------------
// Going live is the OWNER's; start_room_live re-checks it. Main has no owner.
const live = useRoomLive()
const liveConfigured = roomLiveConfigured()
const liveSetupOpen = ref(false)
const hostingHere = computed(() => live.roomId.value === props.room.id && live.role.value === 'host'
  && ['starting', 'live', 'ending'].includes(live.phase.value))
const canGoLive = computed(() => liveConfigured && viewerIsOwner.value && props.room.kind !== 'main'
  && !props.room.liveStartedAt && !hostingHere.value)
/** Who is live: the newest `live` message's sender. */
const liveHostName = computed(() => {
  const msgs = chat.messages.value
  for (let i = msgs.length - 1; i >= 0; i--) {
    const m = msgs[i]!
    if (m.kind === 'live' && !m.deletedAt) return senderName(m)
  }
  return null
})
function isCurrentLive(message: ChatRoomMessage): boolean {
  const meta = message.mediaMeta as { sessionId?: unknown } | null
  return !!props.room.liveSessionId && meta?.sessionId === props.room.liveSessionId
}
function onWatchLive(): void {
  void live.watch(props.room.id)
}

const menuItems = computed(() => {
  const items: { label: string, icon: string, color?: 'error', onSelect?: () => void, children?: { label: string, onSelect: () => void }[] }[] = []
  if (props.room.kind !== 'main') {
    items.push({ label: t('community.chat.members.title'), icon: 'i-lucide-users', onSelect: () => { membersOpen.value = true } })
    if (chat.conversation.value) items.push({ label: t('community.chat.notify.title'), icon: 'i-lucide-bell', children: notifyItems.value })
    if (viewerIsOwner.value && liveConfigured) items.push({ label: t('community.chat.schedule.title'), icon: 'i-lucide-calendar-plus', onSelect: () => { scheduleOpen.value = true } })
    if (canModerate.value && moderation.available.value && !props.room.screenSessionId) items.push({ label: t('community.chat.screen.attachTitle'), icon: 'i-lucide-monitor-up', onSelect: () => { attachScreenOpen.value = true } })
  }
  if (canModerate.value && moderation.available.value) {
    items.push({ label: t('community.chat.mod.settings'), icon: 'i-lucide-shield-check', onSelect: () => { settingsOpen.value = true } })
  } else if (props.room.kind !== 'main' && moderation.available.value) {
    items.push({
      label: t('community.chat.mod.reportRoom'),
      icon: 'i-lucide-flag',
      children: ROOM_REPORT_REASONS.map((reason) => ({
        label: t(`community.report.reasons.${reason}`),
        onSelect: () => { void onReport(null, reason) }
      }))
    })
  }
  if (props.room.kind !== 'main') {
    items.push({
      label: t('community.chat.thread.leave'),
      icon: 'i-lucide-log-out',
      color: 'error',
      onSelect: onLeave
    })
    if (viewerIsOwner.value) {
      items.push({
        label: t('community.chat.thread.deleteRoom'),
        icon: 'i-lucide-trash-2',
        color: 'error',
        onSelect: () => { confirmDeleteOpen.value = true }
      })
    }
  }
  return items
})

function icon(): string {
  if (props.room.kind === 'main') return 'i-lucide-flame'
  if (props.room.kind === 'private') return 'i-lucide-lock'
  return 'i-lucide-globe'
}

// Only main/public rooms have a page a non-member can land on — a private
// room's metadata is membership-gated even for signed-in visitors (see
// server/api/public-room/[id].get.ts), so sharing its link would be a dead
// end at best and a confusing 404 at worst.
const shareUrl = computed(() => (props.room.kind !== 'private' ? publicRoomUrl(props.room.id) : ''))

// The Share menu's own "Post to Community" row: stages the room's cover,
// title and description as a ready-to-review draft (useCommunityCompose)
// instead of just handing out the link — same gate as shareUrl, since a
// private room's link/content has nowhere public to point.
const shareMenuExtraItems = computed<ShareMenuItem[]>(() => {
  if (!shareUrl.value) return []
  return [{
    label: t('community.chat.thread.postToCommunity'),
    icon: 'i-lucide-megaphone',
    onSelect: () => {
      void compose.shareRoomAnnouncement({
        title: props.room.title,
        description: props.room.description,
        coverUrl: props.room.coverUrl,
        coverKind: props.room.coverKind,
        url: shareUrl.value
      })
    }
  }]
})

function senderName(message: ChatRoomMessage): string {
  return message.sender?.display_name || message.sender?.username || t('community.post.unnamed')
}

function dayLabel(iso: string): string {
  const d = new Date(iso)
  const now = new Date()
  const key = dayKey(iso)
  if (key === dayKey(now.toISOString())) return t('account.messages.today')
  const yst = new Date(now)
  yst.setDate(now.getDate() - 1)
  if (key === dayKey(yst.toISOString())) return t('account.messages.yesterday')
  return new Intl.DateTimeFormat(locale.value, { month: 'short', day: 'numeric', year: d.getFullYear() === now.getFullYear() ? undefined : 'numeric' }).format(d)
}

function clockTime(value: string): string {
  return new Intl.DateTimeFormat(locale.value, { hour: '2-digit', minute: '2-digit' }).format(new Date(value))
}

/** Every send goes through here: slow mode holds the composer after a send (or a refused
 *  one), and a refused send because of a mute refreshes the viewer's mute state. */
async function sendMessage(kind: ChatRoomMessage['kind'], options: { body?: string, mediaUrl?: string, mediaMeta?: unknown }): Promise<boolean> {
  if (composerLocked.value) return false
  const replyTo = replyingTo.value?.id ?? null
  const { error, retryAt } = await chat.send(kind, { ...options, replyTo })
  if (error) {
    if (error === 'slowMode') holdForSlowMode(retryAt)
    if (error === 'muted') void moderation.loadOwn()
    notify({ level: 'error', title: t(`community.chat.errors.${error}`) })
    return false
  }
  if (replyTo) replyingTo.value = null
  holdForSlowMode()
  scrollToBottom()
  return true
}

async function sendText(body: string): Promise<boolean> {
  const clean = body.trim()
  if (!clean || chat.sending.value) return false
  return sendMessage('text', { body: clean })
}

async function onSend() {
  const body = draft.value.trim()
  if (!body || chat.sending.value) return
  const target = editing.value
  if (target) {
    const { error } = await chat.edit(target.id, body)
    if (error) {
      notify({ level: 'error', title: t(`community.chat.react.errors.${error}`) })
      return
    }
    editing.value = null
    draft.value = stashedDraft
    stashedDraft = ''
    return
  }
  draft.value = ''
  if (!await sendText(body)) draft.value = body
}

/** Emoji land in the draft; a sticker or GIF IS the message, so it goes out at once. */
function onPickCompose(value: string, kind: EmojiPickKind, meta?: EmojiPickMeta) {
  if (kind === 'gif') {
    void onPickGif(value, { width: meta?.width ?? 0, height: meta?.height ?? 0 })
    return
  }
  if (kind === 'sticker') {
    void sendMessage('sticker', { body: value })
    return
  }
  draft.value += value
}

async function onPickGif(url: string, meta: { width: number, height: number }) {
  await sendMessage('gif', { mediaUrl: url, mediaMeta: meta })
}

function onAttachClick() {
  fileInput.value?.click()
}

async function onFileChange(event: Event) {
  const input = event.target as HTMLInputElement
  const file = input.files?.[0]
  input.value = ''
  if (!file) return
  await uploadAndSend(file)
}

/** A pasted picture goes out like a picked one: uploaded, then sent as an image message. */
async function onPaste(e: ClipboardEvent) {
  const file = pastedImages(e)[0]
  if (!file || uploadingMedia.value) return
  e.preventDefault()
  await uploadAndSend(file)
}

async function uploadAndSend(file: File) {
  const uid = auth.userId.value
  if (!uid) return

  uploadingMedia.value = true
  try {
    const isVideo = file.type.startsWith('video/')
    const result = isVideo
      ? await media.uploadVideo(file, uid, props.room.id)
      : await media.uploadImage(file, uid, props.room.id)
    if (result.error || !result.url) {
      notify({ level: 'error', title: t(`community.chat.media.${result.error ?? 'failed'}`) })
      return
    }
    await sendMessage(isVideo ? 'video' : 'image', {
      mediaUrl: result.url,
      mediaMeta: result.mediaMeta
    })
  } finally {
    uploadingMedia.value = false
  }
}

async function onDeleteMessage(messageId: string) {
  const { error } = await chat.deleteMessage(messageId)
  if (error) notify({ level: 'error', title: t(`community.chat.errors.${error}`) })
}

async function onLeave() {
  await leaveRoom(props.room.id)
  emit('back')
}

async function onConfirmDelete() {
  confirmDeleteOpen.value = false
  await deleteRoom(props.room.id)
  emit('back')
}

function onLoadOlder() {
  void prepend(() => chat.loadOlder())
}

onMounted(async () => {
  void moderation.loadOwn()
  void chat.loadPinned()
  chat.startRealtime()
  chat.startHeartbeat()
  await chat.load()
  void markRead(props.room.id)
  scrollToBottom()
})

watch(() => chat.messages.value.length, () => {
  void markRead(props.room.id)
  follow()
})
</script>

<template>
  <div class="dm-surface flex h-full min-h-0 flex-col" :class="{ 'dm-crt': crt }">
    <!-- Header -->
    <div class="flex shrink-0 items-center gap-2.5 border-b border-default px-2.5 py-2">
      <UButton
        icon="i-lucide-arrow-left"
        color="neutral"
        variant="ghost"
        size="xs"
        square
        :aria-label="t('community.chat.thread.back')"
        @click="emit('back')"
      />
      <span class="relative flex size-8 shrink-0 items-center justify-center overflow-hidden rounded-full bg-elevated">
        <video
          v-if="room.coverKind === 'video'"
          :src="room.coverUrl ?? undefined"
          muted
          playsinline
          preload="metadata"
          class="size-full object-cover"
        />
        <img v-else-if="room.coverUrl" :src="room.coverUrl" alt="" class="size-full object-cover">
        <UIcon v-else :name="icon()" class="dm-glow size-4 text-primary" />
      </span>
      <div class="min-w-0 flex-1 leading-tight">
        <span class="block truncate text-sm font-semibold text-highlighted">{{ room.title }}</span>
        <span class="flex items-center gap-1.5 truncate text-[10px] uppercase tracking-wide text-dimmed">
          {{ t('community.chat.thread.memberCount', { n: room.memberCount }) }}
          <template v-if="room.slowModeSeconds > 0">
            · <span class="flex items-center gap-0.5 normal-case" data-testid="room-slow-chip">
              <UIcon name="i-lucide-timer" class="size-3" />{{ t('community.chat.mod.slowMode') }}
            </span>
          </template>
          <template v-if="room.onlineCount > 0">
            · <span class="flex items-center gap-1 normal-case text-success">
              <span class="size-1.5 rounded-full bg-success" />
              {{ t('community.chat.stats.online', { n: room.onlineCount }) }}
            </span>
          </template>
        </span>
      </div>
      <span v-if="room.liveStartedAt || hostingHere" class="rounded-full bg-red-600 px-1.5 text-[10px] font-bold tracking-wide text-white">
        {{ t('community.chat.live.badge') }}
      </span>
      <UButton
        v-else-if="canGoLive"
        icon="i-lucide-radio"
        color="error"
        variant="soft"
        size="xs"
        data-testid="room-go-live"
        @click="liveSetupOpen = true"
      >
        {{ t('community.chat.live.goLive') }}
      </UButton>
      <CommunityShareMenu
        v-if="shareUrl"
        :url="shareUrl"
        :title="room.title"
        :copied-title="t('community.share.linkCopied')"
        :extra-items="shareMenuExtraItems"
        color="neutral"
        variant="ghost"
        size="xs"
      />
      <UDropdownMenu v-if="menuItems.length" :items="menuItems" :content="{ align: 'end' }">
        <UButton
          icon="i-lucide-ellipsis-vertical"
          color="neutral"
          variant="ghost"
          size="xs"
          square
          :aria-label="t('community.chat.thread.roomMenu')"
        />
      </UDropdownMenu>
    </div>

    <!-- Live session: the stage sits above the chat, which keeps flowing under it. -->
    <CommunityRoomPinnedBar
      :pinned="chat.pinned.value"
      :can-moderate="canModerate"
      @jump="onJumpToMessage"
      @unpin="(id: string) => { const m = chat.pinned.value.find((x) => x.id === id); if (m) void onPin(m, false) }"
    />

    <CommunityRoomScreenView v-if="room.screenSessionId" :room="room" :can-moderate="canModerate" @detach="onDetachScreen" />
    <CommunityRoomScheduleBar v-if="liveConfigured && room.nextLiveScheduleId" :room="room" />
    <CommunityRoomLiveStage v-if="liveConfigured" :room="room" :host-name="liveHostName" />

    <!-- Messages -->
    <div class="relative min-h-0 flex-1">
      <div
        ref="listEl"
        class="dm-scanlines absolute inset-0 overflow-y-auto px-3 pb-2.5 pt-4"
        @scroll.passive="onScroll"
      >
        <div class="relative z-[2]">
          <div v-if="chat.loading.value && !chat.messages.value.length" class="flex justify-center py-8">
            <UiLoadingSkeleton />
          </div>

          <div
            v-else-if="chat.error.value && !chat.messages.value.length"
            class="flex flex-col items-center justify-center gap-2 p-8 text-center"
          >
            <UIcon name="i-lucide-triangle-alert" class="size-7 text-warning" />
            <p class="text-sm text-muted">{{ t('community.chat.thread.loadFailed') }}</p>
            <UButton color="neutral" variant="subtle" size="xs" @click="chat.load()">
              {{ t('community.chat.thread.retry') }}
            </UButton>
          </div>

          <p v-else-if="!chat.messages.value.length" class="py-8 text-center text-sm text-muted">
            {{ t('community.chat.thread.empty') }}
          </p>

          <template v-else>
            <div v-if="chat.hasMore.value" class="mb-2 flex justify-center">
              <UButton
                icon="i-lucide-chevron-up"
                color="neutral"
                variant="ghost"
                size="xs"
                :loading="chat.loadingMore.value"
                @click="onLoadOlder"
              >
                {{ t('account.messages.loadOlder') }}
              </UButton>
            </div>

            <ul class="flex flex-col gap-0.5">
              <template v-for="row in rows" :key="row.id">
                <li v-if="row.kind === 'date'" class="my-2 flex items-center gap-2">
                  <span class="h-px flex-1 bg-border" />
                  <span class="dm-divider shrink-0">{{ dayLabel(row.at) }}</span>
                  <span class="h-px flex-1 bg-border" />
                </li>

                <li
                  v-else
                  :id="`room-msg-${row.message.id}`"
                  class="group/msg flex items-end gap-1.5"
                  :class="[row.mine ? 'justify-end' : 'justify-start', row.firstOfGroup ? 'mt-1.5' : '']"
                >
                  <CommunityRoomMessageMenu
                    v-if="row.mine && !row.message.deletedAt"
                    class="self-center"
                    :message="row.message"
                    mine
                    :can-moderate="canModerate"
                    :is-main="room.kind === 'main'"
                    :moderation="moderation.available.value"
                    :conversation="chat.conversation.value && !moderation.muted.value"
                    :editable="editable(row.message)"
                    @delete="onDeleteMessage(row.message.id)"
                    @pin="(p: boolean) => onPin(row.message, p)"
                    @reply="onReply(row.message)"
                    @edit="onEdit(row.message)"
                    @react="(emoji: string) => onReact(row.message, emoji)"
                  />
                  <div v-if="!row.mine" class="flex w-6 shrink-0 justify-center self-end">
                    <UAvatar
                      v-if="row.lastOfGroup"
                      :src="row.message.sender?.avatar_url ?? undefined"
                      :alt="senderName(row.message)"
                      size="3xs"
                    />
                  </div>

                  <div class="relative flex max-w-[80%] flex-col" :class="row.mine ? 'items-end' : 'items-start'">
                    <UIcon
                      v-if="row.message.pinnedAt && !row.message.deletedAt"
                      name="i-lucide-pin"
                      class="absolute -top-1.5 z-10 size-3 text-primary"
                      :class="row.mine ? '-left-1.5' : '-right-1.5'"
                      :aria-label="t('community.chat.mod.pinned')"
                    />

                    <CommunityRoomLiveMessage
                      v-if="row.message.kind === 'live' && !row.message.deletedAt"
                      :meta="row.message.mediaMeta"
                      :author-name="senderName(row.message)"
                      :current="isCurrentLive(row.message)"
                      @watch="onWatchLive"
                      @media-load="follow"
                    />
                    <CommunityChatBubble
                      v-else
                      :message="row.message"
                      :mine="row.mine"
                      :tail="row.lastOfGroup"
                      :mid="!row.firstOfGroup"
                      :animate="row.animate"
                      :author-name="!row.mine && row.firstOfGroup ? senderName(row.message) : null"
                      :reply-to="replyQuote(row.message)"
                      @media-load="follow"
                      @jump-reply="row.message.replyToId && onJumpToMessage(row.message.replyToId)"
                    />
                    <CommunityRoomMessageReactions
                      v-if="!row.message.deletedAt"
                      :counts="row.message.reactionCounts"
                      :mine="myEmoji(row.message)"
                      :readonly="moderation.muted.value"
                      @toggle="(emoji: string) => onReact(row.message, emoji)"
                    />
                    <span v-if="row.lastOfGroup" class="mt-0.5 font-mono text-[9.5px] tabular-nums text-dimmed">
                      {{ clockTime(row.message.createdAt) }}
                    </span>
                  </div>
                  <CommunityRoomMessageMenu
                    v-if="!row.mine && !row.message.deletedAt"
                    class="self-center"
                    :message="row.message"
                    :mine="false"
                    :can-moderate="canModerate"
                    :is-main="room.kind === 'main'"
                    :moderation="moderation.available.value"
                    :conversation="chat.conversation.value && !moderation.muted.value"
                    @delete="onDeleteMessage(row.message.id)"
                    @pin="(p: boolean) => onPin(row.message, p)"
                    @reply="onReply(row.message)"
                    @react="(emoji: string) => onReact(row.message, emoji)"
                    @report="(reason: RoomReportReason) => onReport(row.message.id, reason)"
                    @mute="(minutes: number | null) => onMuteAuthor(row.message, minutes)"
                    @ban="banTarget = row.message"
                  />
                </li>
              </template>
            </ul>
          </template>
        </div>
      </div>

      <UButton
        v-if="!atBottom && chat.messages.value.length"
        icon="i-lucide-arrow-down"
        color="neutral"
        variant="solid"
        size="xs"
        class="absolute bottom-3 left-1/2 z-30 -translate-x-1/2 rounded-full shadow-lg"
        @click="scrollToBottom('smooth')"
      >
        {{ t('account.messages.jumpToLatest') }}
      </UButton>
    </div>

    <!-- Replying / editing, and @mention suggestions, sit just above the composer. -->
    <div v-if="replyingTo || editing" class="flex shrink-0 items-center gap-2 border-t border-default bg-elevated/40 px-3 py-1.5" data-testid="room-compose-banner">
      <UIcon :name="editing ? 'i-lucide-pencil' : 'i-lucide-reply'" class="size-3.5 shrink-0 text-primary" />
      <p class="min-w-0 flex-1 truncate text-xs text-muted">
        <template v-if="editing">{{ t('community.chat.react.editing') }}</template>
        <template v-else-if="replyingTo">
          {{ t('community.chat.react.replyingTo', { name: authorName(replyingTo) }) }}
          <span class="text-dimmed">· {{ snippetOf(replyingTo) }}</span>
        </template>
      </p>
      <UButton size="3xs" color="neutral" variant="ghost" square icon="i-lucide-x" :aria-label="t('community.chat.react.cancel')" @click="cancelCompose" />
    </div>
    <CommunityMentionSuggestions
      v-if="mentions.open.value"
      class="mx-2 mb-1"
      :suggestions="mentions.suggestions.value"
      :highlighted="mentions.highlighted.value"
      @pick="mentions.apply"
    />

    <!-- Composer -->
    <div class="relative z-[2] flex shrink-0 items-end gap-1.5 border-t border-default p-2">
      <input ref="fileInput" type="file" accept="image/*,video/*" class="hidden" @change="onFileChange">
      <UButton
        icon="i-lucide-paperclip"
        color="neutral"
        variant="ghost"
        size="sm"
        square
        :loading="uploadingMedia"
        :aria-label="t('community.chat.thread.attach')"
        @click="onAttachClick"
      />
      <AccountMessagesEmojiTrigger
        side="top"
        align="start"
        size="sm"
        @select="onPickCompose"
      />
      <CommunityMentionHighlight :value="draft" class="min-w-0 flex-1">
        <UTextarea
          ref="composerEl"
          v-model="draft"
          :rows="1"
          autoresize
          :maxrows="4"
          size="sm"
          class="w-full"
          :disabled="chat.sending.value || composerLocked"
          :placeholder="composerPlaceholder"
          @paste="onPaste"
          @keydown="onComposerKeydown"
        />
      </CommunityMentionHighlight>
      <UButton
        icon="i-lucide-send"
        color="primary"
        size="sm"
        square
        class="dm-glow"
        :loading="chat.sending.value"
        :disabled="!draft.trim() || composerLocked"
        :aria-label="t('account.messages.send')"
        @click="onSend"
      />
    </div>

    <CommunityRoomLiveSetupModal
      v-if="canGoLive || liveSetupOpen"
      v-model:open="liveSetupOpen"
      :room-id="room.id"
      :room-title="room.title"
    />

    <CommunityChatRoomMembersPanel
      v-if="room.kind !== 'main'"
      v-model:open="membersOpen"
      :room-id="room.id"
      :room-kind="room.kind"
      :viewer-role="room.viewerRole"
      @left="emit('back')"
    />

    <CommunityRoomScheduleLiveModal v-if="scheduleOpen" v-model:open="scheduleOpen" :room-id="room.id" />
    <CommunityRoomAttachScreenModal v-if="attachScreenOpen" v-model:open="attachScreenOpen" :room-id="room.id" />

    <CommunityChatRoomSettingsModal
      v-if="canModerate && (settingsOpen || moderation.available.value)"
      v-model:open="settingsOpen"
      :room="room"
      @delete-message="onDeleteMessage"
    />

    <UiModal
      :open="!!banTarget"
      :title="banTarget ? t('community.chat.mod.banConfirmTitle', { name: authorName(banTarget) }) : ''"
      @update:open="(v: boolean) => { if (!v) banTarget = null }"
    >
      <template #body>
        <div class="flex flex-col gap-3">
          <p class="text-sm text-muted">{{ t('community.chat.mod.banConfirm') }}</p>
          <div class="flex justify-end gap-2">
            <UButton :label="t('community.chat.create.cancel')" color="neutral" variant="ghost" size="sm" @click="banTarget = null" />
            <UButton :label="t('community.chat.mod.ban')" color="error" size="sm" data-testid="room-ban-confirm" @click="onConfirmBan" />
          </div>
        </div>
      </template>
    </UiModal>

    <UiModal v-model:open="confirmDeleteOpen" :title="t('community.chat.thread.deleteRoom')">
      <template #body>
        <div class="flex flex-col gap-3">
          <p class="text-sm text-muted">{{ t('community.chat.thread.deleteRoomConfirm') }}</p>
          <div class="flex justify-end gap-2">
            <UButton
              :label="t('community.chat.create.cancel')"
              color="neutral"
              variant="ghost"
              size="sm"
              @click="confirmDeleteOpen = false"
            />
            <UButton
              :label="t('community.chat.thread.deleteRoom')"
              color="error"
              size="sm"
              @click="onConfirmDelete"
            />
          </div>
        </div>
      </template>
    </UiModal>
  </div>
</template>

<script setup lang="ts">
// One Community Chat room's thread: header + message list + composer. Mirrors
// MessagesGroupChat.vue's shape (shared scroll behaviour, day separators +
// consecutive-run grouping) generalized over 5 message kinds instead of one,
// with the room-management affordances (Members/Leave/Delete) a DM group
// never needed since it's closed at creation.
import { notify } from '~/utils/notify'
import { useAuth } from '~/composables/account/useAuth'
import { useChatRooms, type ChatRoomSummary } from '~/composables/community/useChatRooms'
import { useChatRoomChat, type ChatRoomMessage } from '~/composables/community/useChatRoomChat'
import { useChatMediaUpload } from '~/composables/community/useChatMediaUpload'
import { useChatScroll } from '~/composables/community/useChatScroll'
import { roomLiveConfigured, useRoomLive } from '~/composables/community/useRoomLive'
import type { Database } from '~/types/database.types'
import { useCommunityCompose } from '~/composables/community/useCommunityCompose'
import type { ShareMenuItem } from '~/composables/community/useShareMenu'
import { buildChatRoomRows, dayKey } from '~/utils/community/chatRoomRows'
import { publicRoomUrl } from '~/utils/community/roomUrl'
import type { EmojiPickKind, EmojiPickMeta } from '~/utils/community/emojiPick'

const props = defineProps<{ room: ChatRoomSummary, crt?: boolean }>()
const emit = defineEmits<{ back: [] }>()

const { t, locale } = useI18n({ useScope: 'global' })
const auth = useAuth()
const { markRead, leaveRoom, deleteRoom } = useChatRooms()
const chat = useChatRoomChat(props.room.id)
const media = useChatMediaUpload()
const compose = useCommunityCompose()
const { el: listEl, atBottom, onScroll, scrollToBottom, follow, prepend } = useChatScroll()

const draft = ref('')
const openedAt = Date.now()
const fileInput = ref<HTMLInputElement | null>(null)
const uploadingMedia = ref(false)
const membersOpen = ref(false)
const confirmDeleteOpen = ref(false)

const rows = computed(() => buildChatRoomRows(chat.messages.value, { viewerId: auth.userId.value, openedAt }))

// Ownership approximation for the client-side menu only: the true check is
// server-enforced (RLS' is_chat_room_owner), which also covers a room whose
// ownership moved via chat_room_promote_owner after the original creator left.
const viewerIsOwner = computed(() => !!auth.userId.value && props.room.creatorId === auth.userId.value)

// ---- Live sessions (useRoomLive, 0205) ------------------------------------------------------
// Going live is the OWNER's (members role, not creator_id — ownership moves when an owner
// leaves); start_room_live re-checks it. Main has no owner.
const supabase = useSupabaseClient<Database>()
const live = useRoomLive()
const liveConfigured = roomLiveConfigured()
const ownerByRole = ref(false)
const liveSetupOpen = ref(false)
async function loadOwnRole(): Promise<void> {
  const uid = auth.userId.value
  if (!uid || props.room.kind === 'main' || !liveConfigured) return
  const { data } = await supabase
    .from('chat_room_members')
    .select('role')
    .eq('room_id', props.room.id)
    .eq('profile_id', uid)
    .maybeSingle()
  ownerByRole.value = data?.role === 'owner'
}
const hostingHere = computed(() => live.roomId.value === props.room.id && live.role.value === 'host'
  && ['starting', 'live', 'ending'].includes(live.phase.value))
const canGoLive = computed(() => liveConfigured && ownerByRole.value && props.room.kind !== 'main'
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
  const items: { label: string, icon: string, color?: 'error', onSelect: () => void }[] = []
  if (props.room.kind === 'private') {
    items.push({ label: t('community.chat.members.title'), icon: 'i-lucide-users', onSelect: () => { membersOpen.value = true } })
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

async function sendText(body: string): Promise<boolean> {
  const clean = body.trim()
  if (!clean || chat.sending.value) return false
  const { error } = await chat.send('text', { body: clean })
  if (error) {
    notify({ level: 'error', title: t(`community.chat.errors.${error}`) })
    return false
  }
  scrollToBottom()
  return true
}

async function onSend() {
  const body = draft.value.trim()
  if (!body || chat.sending.value) return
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
    void chat.send('sticker', { body: value }).then(({ error }) => {
      if (error) notify({ level: 'error', title: t(`community.chat.errors.${error}`) })
      else scrollToBottom()
    })
    return
  }
  draft.value += value
}

async function onPickGif(url: string, meta: { width: number, height: number }) {
  const { error } = await chat.send('gif', { mediaUrl: url, mediaMeta: meta })
  if (error) notify({ level: 'error', title: t(`community.chat.errors.${error}`) })
  else scrollToBottom()
}

function onAttachClick() {
  fileInput.value?.click()
}

async function onFileChange(event: Event) {
  const input = event.target as HTMLInputElement
  const file = input.files?.[0]
  input.value = ''
  if (!file) return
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
    const { error } = await chat.send(isVideo ? 'video' : 'image', {
      mediaUrl: result.url,
      mediaMeta: result.mediaMeta
    })
    if (error) notify({ level: 'error', title: t(`community.chat.errors.${error}`) })
    else scrollToBottom()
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
  void loadOwnRole()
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
            <UIcon name="i-lucide-loader-circle" class="dm-glow size-5 animate-spin text-primary" />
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
                  class="group/msg flex items-end gap-1.5"
                  :class="[row.mine ? 'justify-end' : 'justify-start', row.firstOfGroup ? 'mt-1.5' : '']"
                >
                  <div v-if="!row.mine" class="flex w-6 shrink-0 justify-center self-end">
                    <UAvatar
                      v-if="row.lastOfGroup"
                      :src="row.message.sender?.avatar_url ?? undefined"
                      :alt="senderName(row.message)"
                      size="3xs"
                    />
                  </div>

                  <div class="relative flex max-w-[80%] flex-col" :class="row.mine ? 'items-end' : 'items-start'">
                    <button
                      v-if="row.mine && !row.message.deletedAt"
                      type="button"
                      class="absolute -top-5 right-0 z-20 flex size-4 items-center justify-center rounded-full text-dimmed opacity-0 transition hover:text-error group-hover/msg:opacity-100"
                      :aria-label="t('community.chat.thread.deleteMessage')"
                      @click="onDeleteMessage(row.message.id)"
                    >
                      <UIcon name="i-lucide-trash-2" class="size-3" />
                    </button>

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
                      @media-load="follow"
                    />
                    <span v-if="row.lastOfGroup" class="mt-0.5 font-mono text-[9.5px] tabular-nums text-dimmed">
                      {{ clockTime(row.message.createdAt) }}
                    </span>
                  </div>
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
      <UTextarea
        v-model="draft"
        :rows="1"
        autoresize
        :maxrows="4"
        size="sm"
        class="min-w-0 flex-1"
        :disabled="chat.sending.value"
        :placeholder="t('community.chat.thread.placeholder')"
        @keydown.enter.exact.prevent="onSend"
      />
      <UButton
        icon="i-lucide-send"
        color="primary"
        size="sm"
        square
        class="dm-glow"
        :loading="chat.sending.value"
        :disabled="!draft.trim()"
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
      v-if="room.kind === 'private'"
      v-model:open="membersOpen"
      :room-id="room.id"
      :viewer-is-owner="viewerIsOwner"
      @left="emit('back')"
    />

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

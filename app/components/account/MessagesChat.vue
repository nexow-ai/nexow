<script setup lang="ts">
// The 1:1 DM thread — the centrepiece of the Messages surface. Owns one
// useCommunityMessages instance for the peer and keeps it live over Realtime.
//
// Layout (day separators, consecutive-run grouping, body parsing) comes from
// the shared chatRows helpers so this and the group thread stay one chat;
// scrolling comes from useChatScroll, which only sticks to the bottom when the
// reader is already there. On top of that this adds the 1:1-only work: live
// presence, a peer "typing…" indicator, read receipts, and emoji reactions.
// Sending is gated by the server's asymmetric rule (you can only message people
// who follow you); when disallowed the composer is replaced by an inline hint.
import { notify } from '~/utils/notify'
import { pastedImages } from '~/utils/community/pasteImages'
import { canDm, type RelationPerson } from '~/composables/community/useCommunityFriends'
import type { DirectMessage } from '~/composables/community/useCommunityMessages'
import { useDmPresence } from '~/composables/community/useDmPresence'
import { useChatScroll } from '~/composables/community/useChatScroll'
import { useRelativeTime } from '~/composables/ui-chrome/useRelativeTime'
import { QUICK_REACTIONS } from '~/utils/community/chatEmoji'
import { callsConfigured, useCall } from '~/composables/community/useCall'
import { mergeCallRows } from '~/utils/community/threadCalls'
import { useThreadCalls } from '~/composables/community/useThreadCalls'
import { buildChatRows, dayKey, stickerBody } from '~/utils/community/chatRows'
import { parseDmAttachments } from '~/utils/community/dmMedia'
import { isImmediateSendPick, type EmojiPickKind, type EmojiPickMeta } from '~/utils/community/emojiPick'

/** Whether calls are set up on this server; read in script, not from the template (SSR). */
const callsOn = callsConfigured()

const props = defineProps<{ peer: RelationPerson, crt?: boolean }>()
const emit = defineEmits<{ back: [] }>()

const { t, locale } = useI18n({ useScope: 'global' })
const auth = useAuth()
const { isOnline } = useDmPresence()
const {
  messages, reactions, loading, loadingMore, hasMore, sending, peerTyping,
  loadFor, loadOlder, send, sendImages, edit, remove, toggleReaction, notifyTyping, startRealtime, stopRealtime
} = useCommunityMessages()
const { el: listEl, atBottom, onScroll, scrollToBottom, follow, prepend } = useChatScroll()
const { relativeTime } = useRelativeTime(() => t('account.messages.now'), { locale })

const draft = ref('')
const composerEl = ref<HTMLElement | null>(null)
const {
  editing, confirmingDelete, saving: savingEdit, menuItems, cancelEdit, saveEdit, confirmDelete
} = useMessageEditing({ edit, remove }, draft, { focus: () => focusComposer() })
const uid = computed(() => auth.userId.value)
// Which bubble (if any) has its reaction picker open — keeps that bubble's
// hover bar pinned while the popover is up and the pointer is away.
const pickerFor = ref<string | null>(null)
// Which bubble has its "…" menu open — pins the bar the same way, without
// opening the reaction picker that shares it.
const menuFor = ref<string | null>(null)

const allowed = computed(() => canDm(props.peer))
const call = useCall()
function startCall(media: 'audio' | 'video'): void {
  void call.start({ peerId: props.peer.id }, media, [{ id: props.peer.id, name: peerName(), avatarUrl: props.peer.avatar_url }])
}
const online = computed(() => isOnline(props.peer.id))
const peerPath = computed(() => (props.peer.username ? `/${props.peer.username}` : ''))

function peerName(): string {
  return props.peer.display_name || props.peer.username || t('account.messages.unnamed')
}

// ── Rows ────────────────────────────────────────────────────────────────────
// History that predates the open shouldn't fly in — only lines that land while
// the thread is on screen animate.
const openedAt = Date.now()

const rows = computed(() => buildChatRows<DirectMessage>(
  messages.value,
  (m) => ({
    id: m.id,
    senderId: m.sender_id,
    createdAt: m.created_at,
    body: m.body,
    attachments: parseDmAttachments(m.attachments),
    editedAt: m.edited_at ?? null,
    deletedAt: m.deleted_at ?? null
  }),
  { viewerId: uid.value, openedAt }
))

const threadCalls = useThreadCalls(() => ({ peer: props.peer.id }))
const timeline = computed(() => mergeCallRows(rows.value, threadCalls.calls.value))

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

// ── Read receipt on the viewer's last sent message ──────────────────────────
const lastMine = computed(() => {
  for (let i = messages.value.length - 1; i >= 0; i--) {
    const m = messages.value[i]!
    if (m.sender_id === uid.value) return m
  }
  return null
})
const receipt = computed<{ label: string, seen: boolean } | null>(() => {
  const m = lastMine.value
  if (!m) return null
  if (m.read_at) return { label: t('account.messages.seen', { time: relativeTime(m.read_at) }), seen: true }
  if (online.value) return { label: t('account.messages.delivered'), seen: false }
  return { label: t('account.messages.sent'), seen: false }
})

// ── Reactions ───────────────────────────────────────────────────────────────
interface ReactionChip { emoji: string, count: number, mine: boolean }

/** Aggregated chips per message id, built once per reaction change. */
const chipsByMessage = computed<Record<string, ReactionChip[]>>(() => {
  const out: Record<string, ReactionChip[]> = {}
  for (const [messageId, list] of Object.entries(reactions.value)) {
    const map = new Map<string, ReactionChip>()
    for (const r of list) {
      const chip = map.get(r.emoji) ?? { emoji: r.emoji, count: 0, mine: false }
      chip.count += 1
      if (r.user_id === uid.value) chip.mine = true
      map.set(r.emoji, chip)
    }
    if (map.size) out[messageId] = [...map.values()]
  }
  return out
})

function onReact(id: string, emoji: string) {
  void toggleReaction(id, emoji)
}
function onPickReaction(id: string, emoji: string) {
  onReact(id, emoji)
  pickerFor.value = null
}

function clockTime(value: string): string {
  return new Intl.DateTimeFormat(locale.value, { hour: '2-digit', minute: '2-digit' }).format(new Date(value))
}

// ── Compose ─────────────────────────────────────────────────────────────────
async function sendBody(body: string): Promise<boolean> {
  const clean = body.trim()
  if (!clean || sending.value) return false
  const { error } = await send(clean)
  if (error) {
    notify({ level: 'error', title: t('account.messages.sendFailed') })
    return false
  }
  // Your own message always pulls the view down, wherever you were reading.
  scrollToBottom()
  return true
}

async function onSend() {
  if (editing.value) {
    await saveEdit()
    return
  }
  const body = draft.value.trim()
  if (!body || sending.value) return
  draft.value = ''
  // Restore the draft so a failed send doesn't eat what was typed.
  if (!await sendBody(body)) draft.value = body
}

/** Emoji land in the draft; a sticker or GIF IS the message, so it goes out at once. */
function onPickCompose(value: string, kind: EmojiPickKind, meta?: EmojiPickMeta) {
  if (isImmediateSendPick(kind)) void sendBody(meta?.sticker ? stickerBody(value) : value)
  else draft.value += value
}

function onInput() {
  notifyTyping()
}

/** A pasted picture is sent as a message of its own, like picking one would be. */
async function onPaste(e: ClipboardEvent) {
  const files = pastedImages(e)
  if (!files.length || editing.value) return
  e.preventDefault()
  const { error } = await sendImages(files)
  if (error) {
    notify({ level: 'error', title: ['unsupportedType', 'tooLarge'].includes(error) ? t(`community.chat.media.${error}`) : t('account.messages.sendFailed') })
    return
  }
  scrollToBottom()
}

function onLoadOlder() {
  void prepend(() => loadOlder())
}

const statusText = computed(() => {
  if (online.value) return t('account.messages.online')
  return t('account.messages.offline')
})

function focusComposer() {
  if (!import.meta.client) return
  void nextTick(() => {
    const el = composerEl.value?.querySelector('textarea')
    if (!el) return
    el.focus({ preventScroll: true })
    el.setSelectionRange(el.value.length, el.value.length)
  })
}

onMounted(async () => {
  focusComposer()
  await loadFor(props.peer.id)
  startRealtime()
  scrollToBottom()
})

watch(() => props.peer.id, () => {
  focusComposer()
})

// New lines and typing pings follow the reader instead of yanking them down;
// when they're up in the history the jump pill appears instead.
watch(() => [messages.value.length, peerTyping.value] as const, () => follow())

onBeforeUnmount(stopRealtime)
</script>

<template>
  <div class="dm-surface flex h-full flex-col" :class="{ 'dm-crt': crt }">
    <!-- Header -->
    <div class="flex shrink-0 items-center gap-2.5 border-b border-default px-2.5 py-2">
      <UButton
        icon="i-lucide-arrow-left"
        color="neutral"
        variant="ghost"
        size="xs"
        square
        :aria-label="t('account.messages.back')"
        @click="emit('back')"
      />
      <div class="relative shrink-0" :class="online ? 'dm-online-ring' : ''">
        <component :is="peerPath ? 'NuxtLink' : 'div'" :to="peerPath || undefined" class="block rounded-full">
          <UAvatar :src="peer.avatar_url ?? undefined" :alt="peerName()" size="sm" />
        </component>
        <span
          v-if="online"
          class="dm-online-dot pointer-events-none absolute -bottom-0.5 -right-0.5 size-2.5 rounded-full ring-2 ring-default"
        />
      </div>
      <div class="min-w-0 flex-1 leading-tight">
        <component
          :is="peerPath ? 'NuxtLink' : 'span'"
          :to="peerPath || undefined"
          class="block truncate text-sm font-semibold text-highlighted hover:underline"
        >
          {{ peerName() }}
        </component>
        <span
          class="flex items-center gap-1 font-mono text-[10px] uppercase tracking-wide"
          :class="online ? 'text-success' : 'text-dimmed'"
        >
          <span v-if="online" class="size-1.5 rounded-full dm-online-dot" />
          {{ statusText }}
        </span>
      </div>
      <template v-if="allowed && callsOn">
        <UButton
          icon="i-lucide-phone"
          color="neutral"
          variant="ghost"
          size="xs"
          square
          :disabled="call.busy.value"
          :aria-label="t('account.messages.calls.startAudio')"
          data-testid="dm-call-audio"
          @click="startCall('audio')"
        />
        <UButton
          icon="i-lucide-video"
          color="neutral"
          variant="ghost"
          size="xs"
          square
          :disabled="call.busy.value"
          :aria-label="t('account.messages.calls.startVideo')"
          data-testid="dm-call-video"
          @click="startCall('video')"
        />
      </template>
      <NuxtLink v-if="peerPath" :to="peerPath" class="shrink-0">
        <UButton icon="i-lucide-user" color="neutral" variant="ghost" size="xs" square :aria-label="t('account.messages.viewProfile')" />
      </NuxtLink>
    </div>

    <!-- Messages. The scroller is absolutely filled inside a static wrapper so
         the jump pill can hang over it without scrolling away. -->
    <div class="relative min-h-0 flex-1">
      <div
        ref="listEl"
        class="dm-scanlines absolute inset-0 overflow-y-auto px-3 pb-2.5 pt-8"
        @scroll.passive="onScroll"
      >
        <div class="relative z-[2]">
          <p v-if="crt" class="dm-boot mb-2 font-mono text-[10px] text-dimmed">
            {{ t('account.messages.secureChannel') }}
          </p>

          <div v-if="loading && !messages.length" class="flex justify-center py-6">
            <UiLoadingSkeleton />
          </div>

          <div v-else-if="!messages.length" class="flex flex-col items-center justify-center gap-2 p-8 text-center">
            <UIcon name="i-lucide-message-circle" class="dm-glow size-8 text-primary" />
            <p class="text-sm text-muted">{{ t('account.messages.empty') }}</p>
          </div>

          <template v-else>
            <!-- Older history. Without this the thread just began mid-sentence. -->
            <div v-if="hasMore" class="mb-2 flex justify-center">
              <UButton
                icon="i-lucide-chevron-up"
                color="neutral"
                variant="ghost"
                size="xs"
                :loading="loadingMore"
                @click="onLoadOlder"
              >
                {{ t('account.messages.loadOlder') }}
              </UButton>
            </div>

            <ul class="flex flex-col gap-0.5">
              <template v-for="row in timeline" :key="row.id">
                <!-- Day separator -->
                <li v-if="row.kind === 'date'" class="my-2 flex items-center gap-2">
                  <span class="h-px flex-1 bg-border" />
                  <span class="dm-divider shrink-0">{{ dayLabel(row.at) }}</span>
                  <span class="h-px flex-1 bg-border" />
                </li>

                <AccountCallEventRow v-else-if="row.kind === 'call'" :call="row.call" />

                <!-- Message -->
                <li
                  v-else
                  class="group/msg flex items-end gap-1.5"
                  :class="[row.mine ? 'justify-end' : 'justify-start', row.firstOfGroup ? 'mt-1.5' : '']"
                >
                  <!-- Peer avatar rail (only on the last of a group) -->
                  <div v-if="!row.mine" class="flex w-6 shrink-0 justify-center self-end">
                    <UAvatar
                      v-if="row.lastOfGroup"
                      :src="peer.avatar_url ?? undefined"
                      :alt="peerName()"
                      size="3xs"
                    />
                  </div>

                  <div class="relative flex max-w-[80%] flex-col" :class="row.mine ? 'items-end' : 'items-start'">
                    <!-- Reaction quick-bar. Hidden bars keep pointer-events off
                         so they can't swallow clicks on the message above. -->
                    <div
                      class="absolute -top-6 z-20 flex items-center gap-0.5 rounded-full border border-default bg-default/95 px-1 py-0.5 shadow-sm backdrop-blur transition group-hover/msg:pointer-events-auto group-hover/msg:opacity-100 focus-within:pointer-events-auto focus-within:opacity-100"
                      :class="[
                        row.mine ? 'right-0' : 'left-0',
                        pickerFor === row.entry.id || menuFor === row.entry.id ? 'pointer-events-auto opacity-100' : 'pointer-events-none opacity-0'
                      ]"
                    >
                      <template v-if="!row.entry.deletedAt">
                        <button
                          v-for="e in QUICK_REACTIONS"
                          :key="e"
                          type="button"
                          class="rounded-full px-0.5 text-sm leading-none transition hover:scale-125"
                          :aria-label="t('account.messages.react', { emoji: e })"
                          @click="onReact(row.entry.id, e)"
                        >{{ e }}</button>
                        <span class="mx-0.5 h-3.5 w-px bg-border" />
                      </template>
                      <AccountMessagesEmojiPicker
                        v-if="!row.entry.deletedAt"
                        :open="pickerFor === row.entry.id"
                        :stickers="false"
                        side="top"
                        :align="row.mine ? 'end' : 'start'"
                        @update:open="pickerFor = $event ? row.entry.id : null"
                        @select="onPickReaction(row.entry.id, $event)"
                      >
                        <button
                          type="button"
                          class="flex size-4 items-center justify-center rounded-full text-dimmed transition hover:text-default"
                          :aria-label="t('account.messages.emoji.more')"
                        >
                          <UIcon name="i-lucide-smile-plus" class="size-3.5" />
                        </button>
                      </AccountMessagesEmojiPicker>
                      <UDropdownMenu
                        :items="menuItems(row.entry)"
                        :content="{ align: row.mine ? 'end' : 'start' }"
                        @update:open="menuFor = $event ? row.entry.id : null"
                      >
                        <button
                          type="button"
                          class="ml-0.5 flex size-4 items-center justify-center rounded-full text-dimmed transition hover:text-default"
                          :aria-label="t('account.messages.messageMenu')"
                        >
                          <UIcon name="i-lucide-ellipsis" class="size-3.5" />
                        </button>
                      </UDropdownMenu>
                    </div>

                    <AccountMessagesBubble
                      :content="row.content"
                      :mine="row.mine"
                      :tail="row.lastOfGroup"
                      :mid="!row.firstOfGroup"
                      :animate="row.animate"
                      @media-load="follow"
                    />

                    <!-- Reaction chips, tucked over the bubble's bottom edge.
                         `relative` is load-bearing: .dm-bubble is positioned, so
                         a static chip row would paint under the bubble. -->
                    <div
                      v-if="chipsByMessage[row.entry.id]"
                      class="relative -mt-1 flex flex-wrap gap-0.5"
                      :class="row.mine ? 'justify-end' : ''"
                    >
                      <button
                        v-for="chip in chipsByMessage[row.entry.id]"
                        :key="chip.emoji"
                        type="button"
                        class="flex items-center gap-0.5 rounded-full border px-1.5 py-px text-[11px] leading-tight shadow-sm transition"
                        :class="chip.mine ? 'border-primary/60 bg-primary/10 text-primary' : 'border-default bg-default text-muted hover:text-default'"
                        @click="onReact(row.entry.id, chip.emoji)"
                      >
                        <span>{{ chip.emoji }}</span>
                        <span class="tabular-nums">{{ chip.count }}</span>
                      </button>
                    </div>

                    <!-- Timestamp on the last of a group -->
                    <span
                      v-if="row.lastOfGroup"
                      class="mt-0.5 font-mono text-[9.5px] tabular-nums text-dimmed"
                    >{{ clockTime(row.entry.createdAt) }}</span>
                  </div>
                </li>
              </template>

              <!-- Read receipt -->
              <li v-if="receipt" class="mt-0.5 flex justify-end pr-1">
                <span class="flex items-center gap-0.5 font-mono text-[9.5px] uppercase tracking-wide" :class="receipt.seen ? 'text-primary' : 'text-dimmed'">
                  <UIcon :name="receipt.seen ? 'i-lucide-check-check' : 'i-lucide-check'" class="size-3" />
                  {{ receipt.label }}
                </span>
              </li>

              <!-- Typing indicator -->
              <li v-if="peerTyping" class="mt-1 flex items-end gap-1.5">
                <div class="flex w-6 shrink-0 justify-center self-end">
                  <UAvatar :src="peer.avatar_url ?? undefined" :alt="peerName()" size="3xs" />
                </div>
                <div class="dm-bubble dm-bubble-them dm-bubble-tail flex items-center gap-1 text-muted">
                  <span class="dm-typing-dot" />
                  <span class="dm-typing-dot" />
                  <span class="dm-typing-dot" />
                </div>
              </li>
            </ul>
          </template>
        </div>
      </div>

      <!-- Jump to latest — shown whenever the reader has scrolled away -->
      <UButton
        v-if="!atBottom && messages.length"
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
    <div class="relative z-[2] shrink-0 border-t border-default p-2">
      <p v-if="!allowed" class="flex items-center gap-1.5 px-1 py-1 text-[11px] text-dimmed">
        <UIcon name="i-lucide-lock" class="size-3 shrink-0" />
        {{ t('account.messages.needsMutual', { name: peerName() }) }}
      </p>
      <div
        v-if="allowed && editing"
        class="mb-1.5 flex items-center gap-1.5 rounded-md border-l-2 border-primary bg-elevated/60 px-2 py-1 text-[11px] text-muted"
      >
        <UIcon name="i-lucide-pencil" class="size-3 shrink-0 text-primary" />
        <span class="min-w-0 flex-1 truncate">{{ t('account.messages.editing') }}</span>
        <UButton
          icon="i-lucide-x"
          color="neutral"
          variant="ghost"
          size="xs"
          square
          :aria-label="t('account.messages.cancelEdit')"
          @click="cancelEdit"
        />
      </div>
      <div v-if="allowed" ref="composerEl" class="flex items-end gap-1.5">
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
          :disabled="sending"
          autofocus
          :placeholder="t('account.messages.placeholder')"
          @update:model-value="onInput"
          @paste="onPaste"
          @keydown.enter.exact.prevent="onSend"
          @keydown.esc="cancelEdit"
        />
        <UButton
          :icon="editing ? 'i-lucide-check' : 'i-lucide-send'"
          color="primary"
          size="sm"
          square
          class="dm-glow"
          :loading="sending || savingEdit"
          :disabled="!draft.trim()"
          :aria-label="editing ? t('account.messages.saveEdit') : t('account.messages.send')"
          @click="onSend"
        />
      </div>
    </div>

    <UiConfirmModal
      :open="!!confirmingDelete"
      :title="t('account.messages.deleteForEveryoneTitle')"
      :description="t('account.messages.deleteForEveryoneBody')"
      :confirm-label="t('account.messages.deleteForEveryone')"
      :cancel-label="t('common.cancel')"
      @update:open="(v: boolean) => { if (!v) confirmingDelete = null }"
      @confirm="confirmDelete"
    />
  </div>
</template>

<script setup lang="ts">
// A group DM thread. Rebuilt on the same primitives as the 1:1 chat — shared
// row building (day separators + consecutive runs), the shared bubble, the
// shared scroll behaviour and the same emoji/sticker picker — because the two
// threads sit one tap apart and used to look like different products: this one
// had hand-rolled bubbles, a timestamp stamped inside every message, the
// sender's name repeated on every line, and none of the CRT skin it was
// nested inside.
//
// Group-specific bits that stay here: the member label on the first line of
// another person's run, and the read cursor (advanced on open and as messages
// arrive while the thread is visible). Reactions (0183) work as in the 1:1
// thread: the hover bar, the chips under the bubble, and a double click to
// heart a line.
import { notify } from '~/utils/notify'
import type { DmGroup } from '~/composables/community/useDmGroups'
import type { DmGroupMessage } from '~/composables/community/useDmGroupChat'
import { useChatScroll } from '~/composables/community/useChatScroll'
import { QUICK_REACTIONS } from '~/utils/community/chatEmoji'
import { callsConfigured, useCall } from '~/composables/community/useCall'
import { pastedImages } from '~/utils/community/pasteImages'
import { mergeCallRows } from '~/utils/community/threadCalls'
import { useThreadCalls } from '~/composables/community/useThreadCalls'
import { buildChatRows, dayKey, stickerBody } from '~/utils/community/chatRows'
import { isImmediateSendPick, type EmojiPickKind, type EmojiPickMeta } from '~/utils/community/emojiPick'

/** Whether calls are set up on this server; read in script, not from the template (SSR). */
const callsOn = callsConfigured()

const props = defineProps<{ group: DmGroup, crt?: boolean }>()
const call = useCall()
const emit = defineEmits<{ back: [] }>()

const { t, locale } = useI18n({ useScope: 'global' })
const auth = useAuth()
const { markRead } = useDmGroups()
const chat = useDmGroupChat(props.group.id)
const { el: listEl, atBottom, onScroll, scrollToBottom, follow, prepend } = useChatScroll()

const draft = ref('')
const composerEl = ref<HTMLElement | null>(null)
const openedAt = Date.now()
const {
  editing, confirmingDelete, saving: savingEdit, menuItems, cancelEdit, saveEdit, confirmDelete
} = useMessageEditing(chat, draft, { focus: focusComposer })

function focusComposer() {
  if (!import.meta.client) return
  void nextTick(() => composerEl.value?.querySelector('textarea')?.focus({ preventScroll: true }))
}

const rows = computed(() => buildChatRows<DmGroupMessage>(
  chat.messages.value,
  (m) => ({
    id: m.id,
    senderId: m.senderId,
    createdAt: m.createdAt,
    body: m.body,
    attachments: m.attachments,
    editedAt: m.editedAt,
    deletedAt: m.deletedAt
  }),
  { viewerId: auth.userId.value, openedAt }
))

// ── Reactions ───────────────────────────────────────────────────────────────
interface ReactionChip { emoji: string, count: number, mine: boolean }

const pickerFor = ref<string | null>(null)
const menuFor = ref<string | null>(null)

const chipsByMessage = computed<Record<string, ReactionChip[]>>(() => {
  const out: Record<string, ReactionChip[]> = {}
  for (const [messageId, list] of Object.entries(chat.reactions.value)) {
    const map = new Map<string, ReactionChip>()
    for (const r of list) {
      const chip = map.get(r.emoji) ?? { emoji: r.emoji, count: 0, mine: false }
      chip.count += 1
      if (r.user_id === auth.userId.value) chip.mine = true
      map.set(r.emoji, chip)
    }
    if (map.size) out[messageId] = [...map.values()]
  }
  return out
})

async function onReact(id: string, emoji: string) {
  const { error } = await chat.toggleReaction(id, emoji)
  if (error) notify({ level: 'error', title: t('account.messages.reactFailed') })
}
function onPickReaction(id: string, emoji: string) {
  void onReact(id, emoji)
  pickerFor.value = null
}
/** Double click hearts a line, or takes the viewer's heart back. */
function onHeart(id: string, deleted?: string | null) {
  if (deleted) return
  void onReact(id, '❤️')
}

function senderName(message: DmGroupMessage): string {
  return message.sender?.display_name || message.sender?.username || t('community.post.unnamed')
}

const threadCalls = useThreadCalls(() => ({ group: props.group.id }))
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

function clockTime(value: string): string {
  return new Intl.DateTimeFormat(locale.value, { hour: '2-digit', minute: '2-digit' }).format(new Date(value))
}

async function sendBody(body: string): Promise<boolean> {
  const clean = body.trim()
  if (!clean || chat.sending.value) return false
  const { error } = await chat.send(clean)
  if (error) {
    if (error !== 'empty') notify({ level: 'error', title: t('community.groups.sendFailed') })
    return false
  }
  scrollToBottom()
  return true
}

/** A pasted picture is sent as a message of its own, like picking one would be. */
async function onPaste(e: ClipboardEvent) {
  const files = pastedImages(e)
  if (!files.length || editing.value) return
  e.preventDefault()
  const { error } = await chat.sendImages(files)
  if (error) {
    notify({ level: 'error', title: ['unsupportedType', 'tooLarge'].includes(error) ? t(`community.chat.media.${error}`) : t('account.messages.sendFailed') })
    return
  }
  scrollToBottom()
}

async function onSend() {
  if (editing.value) {
    await saveEdit()
    return
  }
  const body = draft.value.trim()
  if (!body || chat.sending.value) return
  draft.value = ''
  if (!await sendBody(body)) draft.value = body
}

/** Emoji land in the draft; a sticker or GIF IS the message, so it goes out at once. */
function onPickCompose(value: string, kind: EmojiPickKind, meta?: EmojiPickMeta) {
  if (isImmediateSendPick(kind)) void sendBody(meta?.sticker ? stickerBody(value) : value)
  else draft.value += value
}

// The group's calendar replaces the thread while open; a date's card opens it
// on that day with the date picked out.
const calendar = ref<{ day: string | null, eventId: string | null } | null>(null)

function openCalendar(day: string | null = null, eventId: string | null = null) {
  calendar.value = { day, eventId }
}

function closeCalendar() {
  calendar.value = null
  void nextTick(() => scrollToBottom())
}

function onLoadOlder() {
  void prepend(() => chat.loadOlder())
}

onMounted(async () => {
  chat.startRealtime()
  await chat.load()
  void markRead(props.group.id)
  scrollToBottom()
})

watch(() => chat.messages.value.length, () => {
  void markRead(props.group.id)
  follow()
})
</script>

<template>
  <AccountMessagesGroupCalendar
    v-if="calendar"
    :group="group"
    :initial-day="calendar.day"
    :focus-event-id="calendar.eventId"
    :class="{ 'dm-crt': crt }"
    @back="closeCalendar"
  />
  <div v-else class="dm-surface flex h-full min-h-0 flex-col" :class="{ 'dm-crt': crt }">
    <!-- Header -->
    <div class="flex shrink-0 items-center gap-2.5 border-b border-default px-2.5 py-2">
      <UButton
        icon="i-lucide-arrow-left"
        color="neutral"
        variant="ghost"
        size="xs"
        square
        :aria-label="t('community.groups.back')"
        @click="emit('back')"
      />
      <span class="flex size-8 shrink-0 items-center justify-center rounded-full bg-elevated">
        <UIcon name="i-lucide-users-round" class="dm-glow size-4 text-primary" />
      </span>
      <span class="min-w-0 flex-1 truncate text-sm font-semibold text-highlighted">{{ group.title }}</span>
      <template v-if="callsOn">
        <UButton
          icon="i-lucide-phone"
          color="neutral"
          variant="ghost"
          size="xs"
          square
          :disabled="call.busy.value"
          :aria-label="t('account.messages.calls.startAudio')"
          data-testid="group-call-audio"
          @click="call.start({ groupId: group.id }, 'audio')"
        />
        <UButton
          icon="i-lucide-video"
          color="neutral"
          variant="ghost"
          size="xs"
          square
          :disabled="call.busy.value"
          :aria-label="t('account.messages.calls.startVideo')"
          data-testid="group-call-video"
          @click="call.start({ groupId: group.id }, 'video')"
        />
      </template>
      <UButton
        icon="i-lucide-calendar-days"
        color="neutral"
        variant="ghost"
        size="xs"
        square
        :aria-label="t('community.groups.calendar.open')"
        data-testid="group-calendar-open"
        @click="openCalendar()"
      />
    </div>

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

          <!-- A failed history read used to render as "no messages yet" -->
          <div
            v-else-if="chat.error.value && !chat.messages.value.length"
            class="flex flex-col items-center justify-center gap-2 p-8 text-center"
          >
            <UIcon name="i-lucide-triangle-alert" class="size-7 text-warning" />
            <p class="text-sm text-muted">{{ t('community.groups.loadFailed') }}</p>
            <UButton color="neutral" variant="subtle" size="xs" @click="chat.load()">
              {{ t('community.groups.retry') }}
            </UButton>
          </div>

          <p
            v-else-if="!chat.messages.value.length"
            class="py-8 text-center text-sm text-muted"
          >
            {{ t('community.groups.emptyThread') }}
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
              <template v-for="row in timeline" :key="row.id">
                <li v-if="row.kind === 'date'" class="my-2 flex items-center gap-2">
                  <span class="h-px flex-1 bg-border" />
                  <span class="dm-divider shrink-0">{{ dayLabel(row.at) }}</span>
                  <span class="h-px flex-1 bg-border" />
                </li>

                <AccountCallEventRow v-else-if="row.kind === 'call'" :call="row.call" />

                <li
                  v-else
                  class="group/msg flex items-end gap-1.5"
                  :class="[row.mine ? 'justify-end' : 'justify-start', row.firstOfGroup ? 'mt-1.5' : '']"
                >
                  <!-- Member avatar rail (only on the last of a run) -->
                  <div v-if="!row.mine" class="flex w-6 shrink-0 justify-center self-end">
                    <UAvatar
                      v-if="row.lastOfGroup"
                      :src="row.item.sender?.avatar_url ?? undefined"
                      :alt="senderName(row.item)"
                      size="3xs"
                    />
                  </div>

                  <div class="relative flex max-w-[80%] flex-col" :class="row.mine ? 'items-end' : 'items-start'">
                    <!-- Reaction quick-bar and menu, as in the 1:1 thread. Hidden
                         bars keep pointer-events off so they can't swallow clicks. -->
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
                        <AccountMessagesEmojiPicker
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
                      </template>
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

                    <div @dblclick="onHeart(row.entry.id, row.entry.deletedAt)">
                      <AccountMessagesBubble
                        :content="row.content"
                        :mine="row.mine"
                        :tail="row.lastOfGroup"
                        :mid="!row.firstOfGroup"
                        :animate="row.animate"
                        :author-name="!row.mine && row.firstOfGroup ? senderName(row.item) : null"
                        @media-load="follow"
                        @open-event="(id: string, day: string) => openCalendar(day, id)"
                      />
                    </div>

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

                    <span
                      v-if="row.lastOfGroup"
                      class="mt-0.5 font-mono text-[9.5px] tabular-nums text-dimmed"
                    >{{ clockTime(row.entry.createdAt) }}</span>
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
    <div
      v-if="editing"
      class="relative z-[2] mx-2 mt-1.5 flex items-center gap-1.5 rounded-md border-l-2 border-primary bg-elevated/60 px-2 py-1 text-[11px] text-muted"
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
    <div ref="composerEl" class="relative z-[2] flex shrink-0 items-end gap-1.5 border-t border-default p-2">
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
        :placeholder="t('community.groups.messagePlaceholder')"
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
        :loading="chat.sending.value || savingEdit"
        :disabled="!draft.trim()"
        :aria-label="editing ? t('account.messages.saveEdit') : t('account.messages.send')"
        @click="onSend"
      />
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

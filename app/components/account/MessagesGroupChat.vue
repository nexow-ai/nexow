<script setup lang="ts">
// A group DM thread: header (back + title), the message list (own messages
// right-aligned, others' prefixed with the sender), and the input row. Sends go
// through the send_dm_group_message RPC; the read cursor advances on open and
// as messages arrive while the thread is visible.
import { notify } from '~/utils/notify'
import type { DmGroup } from '~/composables/community/useDmGroups'

const props = defineProps<{ group: DmGroup }>()
const emit = defineEmits<{ back: [] }>()

const { t } = useI18n({ useScope: 'global' })
const auth = useAuth()
const { markRead } = useDmGroups()
const chat = useDmGroupChat(props.group.id)

const draft = ref('')
const scrollEl = ref<HTMLElement | null>(null)

function scrollToBottom() {
  requestAnimationFrame(() => {
    if (scrollEl.value) scrollEl.value.scrollTop = scrollEl.value.scrollHeight
  })
}

onMounted(async () => {
  chat.startRealtime()
  await chat.load()
  void markRead(props.group.id)
  scrollToBottom()
})

watch(() => chat.messages.value.length, () => {
  void markRead(props.group.id)
  scrollToBottom()
})

function senderName(message: { sender: { display_name: string | null, username: string | null } | null }): string {
  return message.sender?.display_name || message.sender?.username || t('community.post.unnamed')
}

function timeLabel(value: string): string {
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? '' : date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
}

async function onSend() {
  const { error } = await chat.send(draft.value)
  if (error) {
    if (error !== 'empty') notify({ level: 'error', title: t('community.groups.sendFailed') })
    return
  }
  draft.value = ''
}
</script>

<template>
  <div class="flex h-full min-h-0 flex-col">
    <div class="flex shrink-0 items-center gap-2 border-b border-default px-2 py-1.5">
      <UButton
        icon="i-lucide-arrow-left"
        color="neutral"
        variant="ghost"
        size="xs"
        square
        :aria-label="t('community.groups.back')"
        @click="emit('back')"
      />
      <span class="flex size-6 shrink-0 items-center justify-center rounded-full bg-elevated">
        <UIcon name="i-lucide-users-round" class="size-3.5 text-muted" />
      </span>
      <span class="min-w-0 flex-1 truncate text-sm font-semibold text-highlighted">{{ group.title }}</span>
    </div>

    <div ref="scrollEl" class="min-h-0 flex-1 overflow-y-auto p-3">
      <div v-if="chat.loading.value && !chat.messages.value.length" class="flex justify-center py-8">
        <UIcon name="i-lucide-loader-circle" class="size-5 animate-spin text-primary" />
      </div>
      <p
        v-else-if="!chat.messages.value.length"
        class="py-8 text-center text-sm text-muted"
      >
        {{ t('community.groups.emptyThread') }}
      </p>
      <ul v-else class="flex flex-col gap-2">
        <li
          v-for="message in chat.messages.value"
          :key="message.id"
          class="flex"
          :class="message.senderId === auth.userId.value ? 'justify-end' : 'justify-start'"
        >
          <div
            class="max-w-[85%] rounded-xl px-3 py-1.5"
            :class="message.senderId === auth.userId.value
              ? 'bg-primary/15 text-default'
              : 'bg-elevated/70 text-default'"
          >
            <p
              v-if="message.senderId !== auth.userId.value"
              class="mb-0.5 text-[10px] font-semibold text-primary"
            >
              {{ senderName(message) }}
            </p>
            <p class="whitespace-pre-wrap break-words text-sm leading-5">{{ message.body }}</p>
            <p class="mt-0.5 text-right font-mono text-[9px] tabular-nums text-dimmed">
              {{ timeLabel(message.createdAt) }}
            </p>
          </div>
        </li>
      </ul>
    </div>

    <div class="flex shrink-0 items-center gap-1.5 border-t border-default p-2">
      <UInput
        v-model="draft"
        size="sm"
        class="flex-1"
        :placeholder="t('community.groups.messagePlaceholder')"
        :disabled="chat.sending.value"
        @keydown.enter="onSend"
      />
      <UButton
        icon="i-lucide-send"
        color="primary"
        variant="ghost"
        size="sm"
        square
        :loading="chat.sending.value"
        :aria-label="t('account.messages.send')"
        @click="onSend"
      />
    </div>
  </div>
</template>

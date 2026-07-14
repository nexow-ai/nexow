<script setup lang="ts">
// A single 1:1 DM thread: header (peer + back), scrolling message list, and a
// composer. Owns one useCommunityMessages instance for the given peer and keeps
// it live over Realtime. Sending is gated by the server's asymmetric permission
// rule; when the viewer can't message the peer yet the composer is disabled with
// an inline hint (you can only message people who follow you).
import { notify } from '~/utils/notify'
import { canDm, type RelationPerson } from '~/composables/community/useCommunityContacts'

const props = defineProps<{ peer: RelationPerson }>()
const emit = defineEmits<{ back: [] }>()

const { t } = useI18n()
const auth = useAuth()
const { messages, loading, sending, loadFor, send, startRealtime, stopRealtime } = useCommunityMessages()

const draft = ref('')
const listEl = ref<HTMLElement | null>(null)

const allowed = computed(() => canDm(props.peer))
const peerPath = computed(() => props.peer.username ? `/${props.peer.username}` : '')

function peerName(): string {
  return props.peer.display_name || props.peer.username || t('community.post.unnamed')
}

function scrollToBottom() {
  nextTick(() => {
    const el = listEl.value
    if (el) el.scrollTop = el.scrollHeight
  })
}

async function onSend() {
  const body = draft.value.trim()
  if (!body || sending.value) return
  draft.value = ''
  const { error } = await send(body)
  if (error) {
    draft.value = body
    notify({ level: 'error', title: t('community.messages.sendFailed') })
    return
  }
  scrollToBottom()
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
  const days = Math.floor(hours / 24)
  if (days < 7) return `${days}d`
  return new Date(then).toLocaleDateString()
}

onMounted(async () => {
  await loadFor(props.peer.id)
  startRealtime()
  scrollToBottom()
})

watch(messages, () => scrollToBottom(), { deep: true })

onBeforeUnmount(stopRealtime)
</script>

<template>
  <div class="flex h-full flex-col">
    <!-- Header -->
    <div class="flex shrink-0 items-center gap-2 border-b border-default px-2 py-1.5">
      <UButton
        icon="i-lucide-arrow-left"
        color="neutral"
        variant="ghost"
        size="xs"
        square
        :aria-label="$t('community.messages.back')"
        @click="emit('back')"
      />
      <NuxtLink v-if="peerPath" :to="peerPath" class="shrink-0 rounded-full">
        <UAvatar :src="peer.avatar_url ?? undefined" :alt="peerName()" size="xs" />
      </NuxtLink>
      <UAvatar v-else :src="peer.avatar_url ?? undefined" :alt="peerName()" size="xs" />
      <div class="min-w-0 flex-1">
        <component
          :is="peerPath ? 'NuxtLink' : 'span'"
          :to="peerPath || undefined"
          class="block truncate text-sm font-semibold text-highlighted hover:underline"
        >
          {{ peerName() }}
        </component>
        <NuxtLink
          v-if="peerPath"
          :to="peerPath"
          class="block truncate text-[11px] text-dimmed hover:text-muted hover:underline"
        >
          @{{ peer.username }}
        </NuxtLink>
      </div>
    </div>

    <!-- Messages -->
    <div ref="listEl" class="min-h-0 flex-1 overflow-y-auto px-3 py-2">
      <div v-if="loading && !messages.length" class="flex justify-center py-6">
        <UIcon name="i-lucide-loader-circle" class="size-5 animate-spin text-dimmed" />
      </div>

      <div v-else-if="!messages.length" class="flex flex-col items-center justify-center gap-2 p-8 text-center">
        <UIcon name="i-lucide-message-circle" class="size-8 text-dimmed" />
        <p class="text-sm text-muted">{{ $t('community.messages.empty') }}</p>
      </div>

      <ul v-else class="flex flex-col gap-1.5">
        <li
          v-for="m in messages"
          :key="m.id"
          class="flex"
          :class="m.sender_id === auth.userId.value ? 'justify-end' : 'justify-start'"
        >
          <div
            class="max-w-[80%] rounded-2xl px-3 py-1.5 text-sm"
            :class="m.sender_id === auth.userId.value
              ? 'bg-primary text-inverted rounded-br-sm'
              : 'bg-elevated text-default rounded-bl-sm'"
          >
            <p class="whitespace-pre-wrap break-words">{{ m.body }}</p>
            <span
              class="mt-0.5 block text-right text-[10px]"
              :class="m.sender_id === auth.userId.value ? 'text-inverted/70' : 'text-dimmed'"
            >
              {{ relativeTime(m.created_at) }}
            </span>
          </div>
        </li>
      </ul>
    </div>

    <!-- Composer -->
    <div class="shrink-0 border-t border-default p-2">
      <p v-if="!allowed" class="px-1 pb-1 text-[11px] text-dimmed">
        {{ $t('community.messages.needsMutual', { name: peerName() }) }}
      </p>
      <div class="flex items-end gap-1.5">
        <UTextarea
          v-model="draft"
          :rows="1"
          autoresize
          :maxrows="4"
          size="sm"
          class="min-w-0 flex-1"
          :disabled="!allowed || sending"
          :placeholder="$t('community.messages.placeholder')"
          @keydown.enter.exact.prevent="onSend"
        />
        <UButton
          icon="i-lucide-send"
          color="primary"
          size="sm"
          square
          :loading="sending"
          :disabled="!allowed || !draft.trim()"
          :aria-label="$t('community.messages.send')"
          @click="onSend"
        />
      </div>
    </div>
  </div>
</template>

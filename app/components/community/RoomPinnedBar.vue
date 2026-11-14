<script setup lang="ts">
// The pinned bar under a room's header: the newest pin, and arrows to step through the rest
// (a room keeps up to five). Tapping it jumps to the message when it's loaded; moderators can
// unpin from here.
import type { ChatRoomMessage } from '~/composables/community/useChatRoomChat'
import { roomPreviewKey } from '~/utils/community/roomPreview'

const props = defineProps<{ pinned: ChatRoomMessage[], canModerate: boolean }>()
const emit = defineEmits<{ jump: [messageId: string], unpin: [messageId: string] }>()

const { t } = useI18n({ useScope: 'global' })
const index = ref(0)
watch(() => props.pinned.length, (n) => { if (index.value >= n) index.value = 0 })

const current = computed(() => props.pinned[index.value] ?? null)

const snippet = computed(() => {
  const m = current.value
  if (!m) return ''
  if (m.body) return m.body.replace(/\s+/g, ' ').trim()
  const key = roomPreviewKey(`[${m.kind}]`)
  return key ? t(key) : ''
})

const author = computed(() => current.value?.sender?.display_name || current.value?.sender?.username || '')

function step(delta: number): void {
  const n = props.pinned.length
  if (n > 1) index.value = (index.value + delta + n) % n
}
</script>

<template>
  <div v-if="current" class="flex shrink-0 items-center gap-2 border-b border-default bg-elevated/40 px-3 py-1.5" data-testid="room-pinned-bar">
    <UIcon name="i-lucide-pin" class="size-3.5 shrink-0 text-primary" />
    <button
      type="button"
      class="min-w-0 flex-1 truncate text-left text-xs text-default hover:text-highlighted"
      :title="snippet"
      @click="emit('jump', current.id)"
    >
      <span v-if="author" class="font-semibold">{{ author }}: </span>{{ snippet }}
    </button>
    <template v-if="pinned.length > 1">
      <span class="text-[10px] tabular-nums text-dimmed">{{ index + 1 }}/{{ pinned.length }}</span>
      <UButton size="3xs" color="neutral" variant="ghost" square icon="i-lucide-chevron-up" :aria-label="t('community.chat.mod.previousPin')" @click="step(-1)" />
      <UButton size="3xs" color="neutral" variant="ghost" square icon="i-lucide-chevron-down" :aria-label="t('community.chat.mod.nextPin')" @click="step(1)" />
    </template>
    <UButton
      v-if="canModerate"
      size="3xs"
      color="neutral"
      variant="ghost"
      square
      icon="i-lucide-pin-off"
      :aria-label="t('community.chat.mod.unpin')"
      @click="emit('unpin', current.id)"
    />
  </div>
</template>

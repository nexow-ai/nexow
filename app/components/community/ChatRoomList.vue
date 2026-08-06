<script setup lang="ts">
// "My rooms" list for Community Chat: Main pinned first (see useChatRooms),
// then joined public/private rooms by recent activity, with unread accents —
// same visual language as MessagesGroupList.vue's group inbox.
import { useChatRooms, type ChatRoomSummary } from '~/composables/community/useChatRooms'
import { useRelativeTime } from '~/composables/ui-chrome/useRelativeTime'

const emit = defineEmits<{ open: [room: ChatRoomSummary] }>()

const { t, locale } = useI18n({ useScope: 'global' })
const { relativeTime } = useRelativeTime(() => t('account.messages.now'), { locale })
const { rooms, loading } = useChatRooms()

function preview(room: ChatRoomSummary): string {
  const body = (room.lastMessagePreview ?? '').replace(/\s+/g, ' ').trim()
  if (!body) return t('community.chat.switcher.noMessages')
  return room.lastMessageMine ? t('account.messages.youPrefix', { text: body }) : body
}

function icon(room: ChatRoomSummary): string {
  if (room.kind === 'main') return 'i-lucide-flame'
  if (room.kind === 'private') return 'i-lucide-lock'
  return 'i-lucide-globe'
}
</script>

<template>
  <div class="flex h-full flex-col">
    <div v-if="loading && !rooms.length" class="flex justify-center py-6">
      <UIcon name="i-lucide-loader-circle" class="size-5 animate-spin text-primary" />
    </div>
    <ul v-else class="flex flex-col overflow-y-auto">
      <li v-for="room in rooms" :key="room.id">
        <button
          type="button"
          class="flex w-full items-center gap-2.5 border-b border-default border-l-2 px-3 py-2.5 text-left transition hover:bg-elevated/60"
          :class="room.unread ? 'border-l-primary bg-primary/[0.04]' : 'border-l-transparent'"
          @click="emit('open', room)"
        >
          <span class="flex size-8 shrink-0 items-center justify-center rounded-full bg-elevated">
            <UIcon :name="icon(room)" class="size-4 text-muted" />
          </span>
          <div class="min-w-0 flex-1">
            <div class="flex items-center gap-2">
              <span
                class="min-w-0 flex-1 truncate text-sm"
                :class="room.unread ? 'font-semibold text-highlighted' : 'font-medium text-default'"
              >{{ room.title }}</span>
              <span class="shrink-0 font-mono text-[10px] tabular-nums text-dimmed">{{ relativeTime(room.lastMessageAt) }}</span>
            </div>
            <span class="block truncate text-xs" :class="room.unread ? 'text-muted' : 'text-dimmed'">
              {{ preview(room) }}
            </span>
          </div>
          <span v-if="room.unread" class="size-1.5 shrink-0 rounded-full bg-primary" />
        </button>
      </li>
    </ul>
  </div>
</template>

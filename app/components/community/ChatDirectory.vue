<script setup lang="ts">
// Global public-room directory — Community Chat's "browse and join" surface.
// No precedent elsewhere in this codebase: dm_groups has no directory concept
// at all, since it's closed at creation.
import { notify } from '~/utils/notify'
import { useChatRoomDirectory, type ChatRoomDirectoryEntry } from '~/composables/community/useChatRoomDirectory'
import { useChatRooms } from '~/composables/community/useChatRooms'
import { useRelativeTime } from '~/composables/ui-chrome/useRelativeTime'

const emit = defineEmits<{ open: [roomId: string] }>()

const { t, locale } = useI18n({ useScope: 'global' })
const { relativeTime } = useRelativeTime(() => t('account.messages.now'), { locale })
const { rooms, loading, loadingMore, search, loadMore } = useChatRoomDirectory()
const { joinRoom } = useChatRooms()
const joiningId = ref<string | null>(null)
const q = ref('')

function createdAgo(room: ChatRoomDirectoryEntry): string {
  return t('community.chat.stats.createdAgo', { time: relativeTime(room.createdAt) })
}

onMounted(() => { void search('') })

let debounceTimer: ReturnType<typeof setTimeout> | null = null
function onInput(value: string) {
  q.value = value
  if (debounceTimer) clearTimeout(debounceTimer)
  debounceTimer = setTimeout(() => { void search(value) }, 300)
}

async function onJoin(roomId: string) {
  joiningId.value = roomId
  try {
    const { error } = await joinRoom(roomId)
    if (error) {
      notify({ level: 'error', title: t(`community.chat.errors.${error}`) })
      return
    }
    emit('open', roomId)
  } finally {
    joiningId.value = null
  }
}

function onScroll(event: Event) {
  const el = event.target as HTMLElement
  if (el.scrollHeight - el.scrollTop - el.clientHeight < 120) void loadMore()
}
</script>

<template>
  <div class="flex h-full flex-col">
    <div class="shrink-0 border-b border-default p-2">
      <UInput
        :model-value="q"
        icon="i-lucide-search"
        size="sm"
        :placeholder="t('community.chat.directory.searchPlaceholder')"
        @update:model-value="onInput(String($event ?? ''))"
      />
    </div>

    <div class="min-h-0 flex-1 overflow-y-auto p-2" @scroll.passive="onScroll">
      <div v-if="loading && !rooms.length" class="flex justify-center py-6">
        <UIcon name="i-lucide-loader-circle" class="size-5 animate-spin text-primary" />
      </div>
      <p v-else-if="!rooms.length" class="p-6 text-center text-sm text-dimmed">
        {{ t('community.chat.directory.empty') }}
      </p>
      <ul v-else class="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
        <li
          v-for="room in rooms"
          :key="room.id"
          class="flex flex-col overflow-hidden rounded-xl border border-default"
        >
          <div class="relative flex h-24 shrink-0 items-center justify-center overflow-hidden bg-elevated">
            <video
              v-if="room.coverKind === 'video'"
              :src="room.coverUrl ?? undefined"
              muted
              playsinline
              preload="metadata"
              class="size-full object-cover"
            />
            <img v-else-if="room.coverUrl" :src="room.coverUrl" alt="" class="size-full object-cover">
            <UIcon v-else name="i-lucide-globe" class="size-7 text-dimmed" />
            <span
              v-if="room.onlineCount > 0"
              class="absolute right-2 top-2 flex items-center gap-1 rounded-full bg-default/90 px-1.5 py-0.5 text-[10px] font-medium text-success shadow-sm backdrop-blur"
            >
              <span class="size-1.5 rounded-full bg-success" />
              {{ t('community.chat.stats.online', { n: room.onlineCount }) }}
            </span>
          </div>

          <div class="flex flex-1 flex-col gap-1.5 p-2.5">
            <p class="truncate text-sm font-semibold text-highlighted">{{ room.title }}</p>
            <p v-if="room.description" class="line-clamp-2 text-xs text-muted">{{ room.description }}</p>

            <div class="mt-0.5 flex flex-wrap items-center gap-x-2.5 gap-y-1 text-[10px] text-dimmed">
              <span class="flex items-center gap-0.5">
                <UIcon name="i-lucide-users" class="size-3" />
                {{ t('community.chat.directory.memberCount', { n: room.memberCount }) }}
              </span>
              <span class="flex items-center gap-0.5">
                <UIcon name="i-lucide-image" class="size-3" />
                {{ t('community.chat.stats.assets', { n: room.assetCount }) }}
              </span>
              <span class="flex items-center gap-0.5">
                <UIcon name="i-lucide-message-square" class="size-3" />
                {{ t('community.chat.stats.messages', { n: room.messageCount }) }}
              </span>
              <span class="flex items-center gap-0.5">
                <UIcon name="i-lucide-clock" class="size-3" />
                {{ createdAgo(room) }}
              </span>
            </div>

            <UButton
              v-if="room.isMember"
              :label="t('community.chat.directory.open')"
              color="neutral"
              variant="soft"
              size="xs"
              class="mt-1 self-start"
              @click="emit('open', room.id)"
            />
            <UButton
              v-else
              :label="t('community.chat.directory.join')"
              color="primary"
              size="xs"
              class="mt-1 self-start"
              :loading="joiningId === room.id"
              @click="onJoin(room.id)"
            />
          </div>
        </li>
      </ul>
      <div v-if="loadingMore" class="flex justify-center py-2">
        <UIcon name="i-lucide-loader-circle" class="size-4 animate-spin text-dimmed" />
      </div>
    </div>
  </div>
</template>

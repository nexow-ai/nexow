<script setup lang="ts">
// Global public-room directory — Community Chat's "browse and join" surface.
// No precedent elsewhere in this codebase: dm_groups has no directory concept
// at all, since it's closed at creation.
import { notify } from '~/utils/notify'
import { useChatRoomDirectory } from '~/composables/community/useChatRoomDirectory'
import { useChatRooms } from '~/composables/community/useChatRooms'
import { useRelativeTime } from '~/composables/ui-chrome/useRelativeTime'

const emit = defineEmits<{ open: [roomId: string] }>()

const { t, locale } = useI18n({ useScope: 'global' })
const { relativeTime } = useRelativeTime(() => t('account.messages.now'), { locale })
const { rooms, loading, loadingMore, search, loadMore } = useChatRoomDirectory()
const { joinRoom } = useChatRooms()
const joiningId = ref<string | null>(null)
const q = ref('')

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
      <ul v-else class="flex flex-col gap-1.5">
        <li
          v-for="room in rooms"
          :key="room.id"
          class="flex items-center gap-2.5 rounded-lg border border-default p-2.5"
        >
          <span class="flex size-8 shrink-0 items-center justify-center rounded-full bg-elevated">
            <UIcon name="i-lucide-globe" class="size-4 text-muted" />
          </span>
          <div class="min-w-0 flex-1">
            <p class="truncate text-sm font-semibold text-highlighted">{{ room.title }}</p>
            <p class="truncate text-xs text-dimmed">
              {{ t('community.chat.directory.memberCount', { n: room.memberCount }) }}
              · {{ relativeTime(room.lastMessageAt) }}
            </p>
          </div>
          <UButton
            v-if="room.isMember"
            :label="t('community.chat.directory.open')"
            color="neutral"
            variant="soft"
            size="xs"
            @click="emit('open', room.id)"
          />
          <UButton
            v-else
            :label="t('community.chat.directory.join')"
            color="primary"
            size="xs"
            :loading="joiningId === room.id"
            @click="onJoin(room.id)"
          />
        </li>
      </ul>
      <div v-if="loadingMore" class="flex justify-center py-2">
        <UIcon name="i-lucide-loader-circle" class="size-4 animate-spin text-dimmed" />
      </div>
    </div>
  </div>
</template>

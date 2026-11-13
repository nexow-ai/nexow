<script setup lang="ts">
// Global public-room directory — Community Chat's "browse and join" surface.
// No precedent elsewhere in this codebase: dm_groups has no directory concept
// at all, since it's closed at creation. Rooms show as the same phone-shaped cards
// as "My rooms" (CommunityRoomCard), with Join / Open on the card.
import { notify } from '~/utils/notify'
import { useChatRoomDirectory, type ChatRoomDirectoryEntry } from '~/composables/community/useChatRoomDirectory'
import { useChatRooms } from '~/composables/community/useChatRooms'
import { useGridColumns } from '~/composables/marketplace/useGridColumns'

const emit = defineEmits<{ open: [roomId: string] }>()

const { t } = useI18n({ useScope: 'global' })
const { rooms, loading, loadingMore, search, loadMore, startLive, stopLive } = useChatRoomDirectory()
const { joinRoom } = useChatRooms()
const joiningId = ref<string | null>(null)
const q = ref('')

const scroller = ref<HTMLElement | null>(null)
const { columns: fitted } = useGridColumns(scroller, { minCardPx: 150, gapPx: 8, max: 6 })
const gridStyle = computed(() => ({ gridTemplateColumns: `repeat(${Math.max(2, fitted.value)}, minmax(0, 1fr))` }))

/** A directory row, as the card reads a room (the directory only lists public rooms). */
function cardOf(room: ChatRoomDirectoryEntry) {
  return { ...room, kind: 'public' as const }
}

onMounted(() => {
  void search('')
  startLive()
})
onBeforeUnmount(stopLive)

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

    <div ref="scroller" class="min-h-0 flex-1 overflow-y-auto p-2" @scroll.passive="onScroll">
      <div v-if="loading && !rooms.length" class="flex justify-center py-6">
        <UIcon name="i-lucide-loader-circle" class="size-5 animate-spin text-primary" />
      </div>
      <p v-else-if="!rooms.length" class="p-6 text-center text-sm text-dimmed">
        {{ t('community.chat.directory.empty') }}
      </p>
      <ul v-else class="grid gap-2" :style="gridStyle">
        <li v-for="(room, i) in rooms" :key="room.id">
          <CommunityRoomCard :room="cardOf(room)" :index="i" @open="room.isMember ? emit('open', room.id) : onJoin(room.id)">
            <template #action>
              <UButton
                v-if="room.isMember"
                :label="t('community.chat.directory.open')"
                color="neutral"
                variant="soft"
                size="xs"
                block
                class="rounded-full"
                @click="emit('open', room.id)"
              />
              <UButton
                v-else
                :label="t('community.chat.directory.join')"
                color="primary"
                size="xs"
                block
                class="rounded-full"
                :loading="joiningId === room.id"
                @click="onJoin(room.id)"
              />
            </template>
          </CommunityRoomCard>
        </li>
      </ul>
      <div v-if="loadingMore" class="flex justify-center py-2">
        <UIcon name="i-lucide-loader-circle" class="size-4 animate-spin text-dimmed" />
      </div>
    </div>
  </div>
</template>

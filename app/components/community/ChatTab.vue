<script setup lang="ts">
// Community → Chat: the tab entry point. Three sub-views share one surface —
// a room's thread (default: the Main room, once useChatRooms has loaded —
// loading/realtime is owned by CommunityPanel, same as useCommunityFriends/
// useDirectConversations are owned by AccountPanel for the Messages tab, so
// the state survives switching tabs), the "my rooms" list, and the global
// public-room directory. The CRT skin toggle shares the DM surface's own
// persisted key — it's one skin, not a second one to keep in sync.
import { useChatRooms, type ChatRoomSummary } from '~/composables/community/useChatRooms'
import { usePersistedBooleanState } from '~/composables/ui-chrome/usePersistedState'

const { t } = useI18n({ useScope: 'global' })
const { rooms } = useChatRooms()
const crt = usePersistedBooleanState('nexow-dm-crt', true)

type ChatView = 'thread' | 'rooms' | 'directory'
const view = ref<ChatView>('thread')
const activeRoomId = ref<string | null>(null)
const createOpen = ref(false)

const activeRoom = computed<ChatRoomSummary | null>(
  () => rooms.value.find((r) => r.id === activeRoomId.value) ?? null
)

// Land on Main the moment it's loaded, but only ever pick a default once —
// after that, whatever the viewer navigated to stands.
let defaulted = false
watch(rooms, (list) => {
  if (defaulted) return
  const main = list.find((r) => r.kind === 'main')
  if (!main) return
  defaulted = true
  activeRoomId.value = main.id
}, { immediate: true })

function openRoom(room: ChatRoomSummary) {
  activeRoomId.value = room.id
  view.value = 'thread'
}

function openRoomById(roomId: string) {
  activeRoomId.value = roomId
  view.value = 'thread'
}

function onCreated(roomId: string) {
  activeRoomId.value = roomId
  view.value = 'thread'
}
</script>

<template>
  <div class="dm-surface flex h-full flex-col" :class="{ 'dm-crt': crt }">
    <CommunityChatRoomThread
      v-if="view === 'thread' && activeRoom"
      :room="activeRoom"
      :crt="crt"
      @back="view = 'rooms'"
    />

    <template v-else>
      <div class="flex shrink-0 items-center gap-1 border-b border-default px-2 py-1.5">
        <UButton
          v-if="view === 'directory'"
          icon="i-lucide-arrow-left"
          color="neutral"
          variant="ghost"
          size="xs"
          square
          :aria-label="t('community.chat.thread.back')"
          @click="view = 'rooms'"
        />
        <span class="min-w-0 flex-1 truncate text-sm font-semibold text-highlighted">
          {{ view === 'directory' ? t('community.chat.directory.title') : t('community.tabs.chat') }}
        </span>
        <UTooltip v-if="view === 'rooms'" :text="t('community.chat.directory.browse')">
          <UButton
            icon="i-lucide-compass"
            color="neutral"
            variant="ghost"
            size="xs"
            square
            :aria-label="t('community.chat.directory.browse')"
            @click="view = 'directory'"
          />
        </UTooltip>
        <UTooltip :text="t('community.chat.create.title')">
          <UButton
            icon="i-lucide-plus"
            color="neutral"
            variant="ghost"
            size="xs"
            square
            :aria-label="t('community.chat.create.title')"
            @click="createOpen = true"
          />
        </UTooltip>
        <UTooltip :text="crt ? t('account.messages.crtOn') : t('account.messages.crtOff')">
          <UButton
            icon="i-lucide-scan-line"
            :color="crt ? 'primary' : 'neutral'"
            :variant="crt ? 'soft' : 'ghost'"
            size="xs"
            square
            class="dm-glow"
            :aria-label="t('account.messages.crt')"
            @click="crt = !crt"
          />
        </UTooltip>
      </div>

      <div class="min-h-0 flex-1">
        <CommunityChatDirectory v-if="view === 'directory'" @open="openRoomById" />
        <CommunityChatRoomList v-else @open="openRoom" />
      </div>
    </template>

    <CommunityChatCreateRoomModal v-model:open="createOpen" @created="onCreated" />
  </div>
</template>

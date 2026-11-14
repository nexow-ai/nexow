<script setup lang="ts">
// Community → Chat: the tab entry point. Three sub-views share one surface —
// the "my rooms" grid of phone-shaped cards (the landing view), a room's thread (the
// Main room preselected once useChatRooms has loaded —
// loading/realtime is owned by CommunityPanel, same as useCommunityFriends/
// useDirectConversations are owned by AccountPanel for the Messages tab, so
// the state survives switching tabs), the "my rooms" list, and the global
// public-room directory. The CRT skin toggle shares the DM surface's own
// persisted key — it's one skin, not a second one to keep in sync.
import { notify } from '~/utils/notify'
import { useChatRooms, type ChatRoomSummary } from '~/composables/community/useChatRooms'
import { usePersistedBooleanState } from '~/composables/ui-chrome/usePersistedState'

// /?community=chat&room=<id>, set by CommunityPanel (itself reached from the
// public /r/<id> page's Open/Join buttons, or a hand-typed deep link).
const props = defineProps<{ initialRoomId?: string | null, initialInvite?: string | null }>()

const { t } = useI18n({ useScope: 'global' })
const route = useRoute()
const router = useRouter()
const { rooms, joinRoom, load: loadRooms } = useChatRooms()
const crt = usePersistedBooleanState('nexow-dm-crt', true)

type ChatView = 'thread' | 'rooms' | 'directory'
// The tab lands on the rooms GRID — the rooms are what this tab is for, and their cards
// show what is going on in each. A link to one room (initialRoomId) opens that room.
const view = ref<ChatView>(props.initialRoomId ? 'thread' : 'rooms')
const activeRoomId = ref<string | null>(null)
const createOpen = ref(false)

const activeRoom = computed<ChatRoomSummary | null>(
  () => rooms.value.find((r) => r.id === activeRoomId.value) ?? null
)

/** Drop just the `room` key so a consumed deep link doesn't stick around on
 *  later tab switches — mirrors the app's "URL wins once, touches only its
 *  own keys" deep-link contract. */
function clearRoomQuery() {
  const next = { ...route.query }
  delete next.room
  void router.replace({ query: next })
}

// A requested room (via initialRoomId) takes priority over the Main default;
// either way this only ever picks ONE default — after that, whatever the
// viewer navigated to stands.
let requestHandled = false
watch([rooms, () => props.initialRoomId], async ([list, requestedId]) => {
  if (requestHandled) return

  if (requestedId) {
    const existing = list.find((r) => r.id === requestedId)
    if (existing) {
      requestHandled = true
      activeRoomId.value = existing.id
      view.value = 'thread'
      clearRoomQuery()
      return
    }
    // Not yet in "my rooms" — likely a public room reached via a shared
    // link the viewer hasn't joined. Wait for the first load, then try
    // joining once; a private/nonexistent id fails silently and falls
    // through to the Main default below.
    if (!list.length) return
    requestHandled = true
    const { error } = await joinRoom(requestedId)
    if (!error) {
      activeRoomId.value = requestedId
      view.value = 'thread'
    } else {
      const main = list.find((r) => r.kind === 'main')
      if (main) activeRoomId.value = main.id
      notify({ level: 'error', title: t(`community.chat.errors.${error}`) })
    }
    clearRoomQuery()
    return
  }

  const main = list.find((r) => r.kind === 'main')
  if (!main) return
  requestHandled = true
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

// ---- An invite link (?invite=<token>, 0210): its card, then the room ---------------------
const inviteToken = ref<string | null>(props.initialInvite ?? null)
watch(() => props.initialInvite, (token) => { if (token) inviteToken.value = token })

function clearInvite() {
  inviteToken.value = null
  if (!route.query.invite) return
  const next = { ...route.query }
  delete next.invite
  void router.replace({ query: next })
}

async function onInviteJoined(roomId: string) {
  clearInvite()
  await loadRooms()
  activeRoomId.value = roomId
  view.value = 'thread'
}
</script>

<template>
  <div class="dm-surface flex h-full flex-col" :class="{ 'dm-crt': crt }">
    <CommunityRoomInviteCard v-if="inviteToken" :token="inviteToken" @joined="onInviteJoined" @close="clearInvite" />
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
          {{ view === 'directory' ? t('community.chat.directory.title') : t('community.tabs.rooms') }}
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

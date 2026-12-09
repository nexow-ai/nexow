<script setup lang="ts">
// The DM home — Community → Messages (`hub`) and the dock's Messages popup.
//
// A "secure terminal" surface with four sub-views — Chats (the inbox: DMs + groups),
// Friends, Followers, Following — and the 1:1 or group chat that opens over them.
// Call history, the blocked list and the CRT skin (scanlines / phosphor glow /
// type-in, shared with the Copilot look and persisted) sit behind one labelled
// options menu rather than a row of bare icons.
//
// Everything else that reaches you — notifications, connection requests, notices,
// saved links — is Community → Notifications (CommunityActivityTab).
//
// The relation lists and unread badges come from the useCommunityFriends
// singleton and the inbox from useDirectConversations. The dock popup loads them
// while it is open; `hub` (no popup around it) wires the same singletons itself.
import type { RelationPerson } from '~/composables/community/useCommunityFriends'
import type { Conversation } from '~/composables/community/useDirectConversations'
import { useDirectConversations } from '~/composables/community/useDirectConversations'
import { useDmGroups, type DmGroup } from '~/composables/community/useDmGroups'
import { callsConfigured } from '~/composables/community/useCall'
import { usePersistedBooleanState } from '~/composables/ui-chrome/usePersistedState'

const props = defineProps<{ hub?: boolean }>()

const { t } = useI18n({ useScope: 'global' })
const friends = useCommunityFriends()
const conversationsStore = useDirectConversations()
const { load: loadConversations } = conversationsStore
const crt = usePersistedBooleanState('nexow-dm-crt', true)

type SubTab = 'conversations' | 'friends' | 'followers' | 'following'
const subtab = ref<SubTab>('conversations')

const showBlocked = ref(false)
// Call history is a mode like Blocked (not a fifth tab): the list of past calls over the inbox.
const showCalls = ref(false)
const activeChat = ref<RelationPerson | null>(null)
const activeGroup = ref<DmGroup | null>(null)

const subtabItems = computed(() => [
  { value: 'conversations', label: t('account.messages.tabs.conversations'), icon: 'i-lucide-messages-square', chip: { show: friends.totalUnread.value > 0 } },
  // i-lucide-users, the same mark the Discover feed's friends scope wears — there
  // is no `friend` icon in lucide, and a tab whose glyph silently fails to
  // resolve renders as an empty pill.
  { value: 'friends', label: t('account.messages.tabs.friends'), icon: 'i-lucide-users' },
  { value: 'followers', label: t('account.messages.tabs.followers'), icon: 'i-lucide-user-check' },
  { value: 'following', label: t('account.messages.tabs.following'), icon: 'i-lucide-user-round-plus' }
])

/** Call history / blocked / the CRT skin, by name. */
const optionItems = computed(() => {
  const modes = []
  if (callsConfigured()) {
    modes.push({
      label: t('account.messages.optionsCalls'),
      icon: 'i-lucide-phone',
      onSelect: () => { showCalls.value = true; showBlocked.value = false }
    })
  }
  modes.push({
    label: t('account.messages.optionsBlocked'),
    icon: 'i-lucide-shield',
    onSelect: () => { showBlocked.value = true; showCalls.value = false }
  })
  return [modes, [{
    label: t('account.messages.optionsCrt'),
    icon: 'i-lucide-scan-line',
    type: 'checkbox' as const,
    checked: crt.value,
    onUpdateChecked: (value: boolean) => { crt.value = value }
  }]]
})

const modeTitle = computed(() => showCalls.value
  ? t('account.messages.optionsCalls')
  : t('account.messages.optionsBlocked'))

function leaveMode() {
  showCalls.value = false
  showBlocked.value = false
}

/** Map an inbox peer (bare profile) to a full relation so the chat knows whether
 *  the viewer may still send — falls back to a no-follow relation (read-only). */
function resolvePerson(peer: Conversation['peer']): RelationPerson {
  const known = [...friends.friends.value, ...friends.followers.value, ...friends.following.value]
    .find((p) => p.id === peer.id)
  if (known) return known
  return { ...peer, followedByViewer: false, followsViewer: false }
}

function openChat(person: RelationPerson) {
  friends.markPeerRead(person.id)
  activeGroup.value = null
  activeChat.value = person
}

function openGroup(group: DmGroup) {
  activeChat.value = null
  activeGroup.value = group
}

function openFromInbox(peer: Conversation['peer']) {
  openChat(resolvePerson(peer))
}

// "Message" buttons elsewhere (e.g. a profile hero) request a chat with a
// specific person. Relations are awaited first so the chat opens with the real
// follow flags instead of the read-only fallback.
const { chatRequest, groupRequest } = useMessagesPopup()

// The dock popup owns the heavy DM wiring while IT is open (relation lists, the
// conversation inbox + its realtime, presence). Hosted in the Community panel
// there is no popup, so the hub wires the same singletons itself — otherwise the
// Chats list stays empty / stale next to the dock's.
if (props.hub) {
  const auth = useAuth()
  const presence = useDmPresence()
  // Both are refcounted: only release what this hub actually took.
  let started = false
  onMounted(() => {
    if (!auth.isAuthenticated.value) return
    void friends.loadAll()
    void conversationsStore.load()
    conversationsStore.startRealtime()
    presence.start()
    started = true
  })
  onBeforeUnmount(() => {
    if (!started) return
    presence.stop()
    conversationsStore.stopRealtime()
  })
}
watch(chatRequest, async (req) => {
  if (!req) return
  await friends.loadAll()
  openFromInbox(req.peer)
}, { immediate: true })

// The same, for a group thread (the Copilot opening a group by name). The group
// list may not be loaded yet when the request lands, so load it first.
const dmGroups = useDmGroups()
watch(groupRequest, async (req) => {
  if (!req) return
  if (!dmGroups.groups.value.some((g) => g.id === req.groupId)) await dmGroups.load()
  const group = dmGroups.groups.value.find((g) => g.id === req.groupId)
  if (group) openGroup(group)
}, { immediate: true })

function closeChat() {
  activeChat.value = null
  void friends.loadUnread()
  void loadConversations()
}
</script>

<template>
  <div class="dm-surface flex h-full flex-col" :class="{ 'dm-crt': crt }">
    <!-- A 1:1 or group thread takes over the whole surface -->
    <AccountMessagesChat
      v-if="activeChat"
      :key="activeChat.id"
      :peer="activeChat"
      :crt="crt"
      @back="closeChat"
    />
    <AccountMessagesGroupChat
      v-else-if="activeGroup"
      :group="activeGroup"
      :crt="crt"
      @back="activeGroup = null"
    />

    <template v-else>
      <!-- Call history / blocked: a named view with its way back, not a lit icon. -->
      <div v-if="showBlocked || showCalls" class="flex shrink-0 items-center gap-1 border-b border-default px-2 py-1.5">
        <UButton
          icon="i-lucide-arrow-left"
          :label="t('account.messages.backToChats')"
          color="neutral"
          variant="ghost"
          size="xs"
          data-testid="dm-mode-back"
          @click="leaveMode"
        />
        <span class="min-w-0 flex-1 truncate text-right text-xs font-semibold text-highlighted">{{ modeTitle }}</span>
      </div>
      <!-- Sub-tabs + the options menu -->
      <div v-else class="flex shrink-0 items-center gap-1 border-b border-default px-2 py-1.5">
        <div class="min-w-0 flex-1">
          <UiSegmentedControl
            fill
            :model-value="subtab"
            :items="subtabItems"
            @update:model-value="subtab = $event as SubTab"
          />
        </div>
        <UDropdownMenu :items="optionItems" :content="{ align: 'end' }">
          <UButton
            icon="i-lucide-ellipsis"
            color="neutral"
            variant="ghost"
            size="xs"
            square
            :aria-label="t('account.messages.options')"
            data-testid="dm-options"
          />
        </UDropdownMenu>
      </div>

      <!-- Body -->
      <AccountCallHistory v-if="showCalls" @open="openChat" />
      <AccountMessagesRelations v-else-if="showBlocked" kind="blocked" @open="openChat" />
      <template v-else-if="subtab === 'conversations'">
        <AccountMessagesGroupList @open="openGroup" />
        <AccountMessagesConversations @open="openFromInbox" />
      </template>
      <AccountMessagesRelations v-else :kind="subtab" @open="openChat" />
    </template>
  </div>
</template>

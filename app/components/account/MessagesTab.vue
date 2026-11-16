<script setup lang="ts">
// Account → Messages: the DM home. A "secure terminal" surface with four sub-
// views — Conversations (the inbox), Friends, Followers, Following — plus a
// Blocked view, and the 1:1 chat that opens over them. A CRT skin toggle (scan-
// lines / phosphor glow / type-in) mirrors the Copilot look and persists.
//
// The relation lists and unread badges come from the useCommunityFriends
// singleton and the inbox from useDirectConversations; both are loaded + kept
// live by AccountPanel (so the Messages tab's unread chip stays fresh across
// tabs). Presence likewise. This component just consumes and routes.
import type { RelationPerson } from '~/composables/community/useCommunityFriends'
import type { Conversation } from '~/composables/community/useDirectConversations'
import { useDirectConversations } from '~/composables/community/useDirectConversations'
import { useDmGroups, type DmGroup } from '~/composables/community/useDmGroups'
import { callsConfigured } from '~/composables/community/useCall'
import { usePersistedBooleanState } from '~/composables/ui-chrome/usePersistedState'

const { t } = useI18n({ useScope: 'global' })
const friends = useCommunityFriends()
const { load: loadConversations } = useDirectConversations()
const crt = usePersistedBooleanState('nexow-dm-crt', true)

type SubTab = 'conversations' | 'friends' | 'followers' | 'following'
const subtab = ref<SubTab>('conversations')
const showBlocked = ref(false)
// Call history is a mode like Blocked (not a fifth tab): the list of past calls over the inbox.
const showCalls = ref(false)
const activeChat = ref<RelationPerson | null>(null)
const activeGroup = ref<DmGroup | null>(null)

const subtabItems = computed(() => [
  { value: 'conversations', label: t('account.messages.tabs.conversations'), icon: 'i-lucide-messages-square' },
  // i-lucide-users, the same mark the Discover feed's friends scope wears — there
  // is no `friend` icon in lucide, and a tab whose glyph silently fails to
  // resolve renders as an empty pill.
  { value: 'friends', label: t('account.messages.tabs.friends'), icon: 'i-lucide-users' },
  { value: 'followers', label: t('account.messages.tabs.followers'), icon: 'i-lucide-user-check' },
  { value: 'following', label: t('account.messages.tabs.following'), icon: 'i-lucide-user-round-plus' }
])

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
      <!-- Sub-tabs + blocked / CRT toggles -->
      <div class="flex shrink-0 items-center gap-1 border-b border-default px-2 py-1.5">
        <div class="min-w-0 flex-1" :class="showBlocked || showCalls ? 'pointer-events-none opacity-40' : ''">
          <UiSegmentedControl
            fill
            :model-value="subtab"
            :items="subtabItems"
            @update:model-value="subtab = $event as SubTab"
          />
        </div>
        <UTooltip v-if="callsConfigured()" :text="t('account.messages.calls.history.title')">
          <UButton
            icon="i-lucide-phone"
            :color="showCalls ? 'primary' : 'neutral'"
            :variant="showCalls ? 'soft' : 'ghost'"
            size="xs"
            square
            :aria-label="t('account.messages.calls.history.title')"
            @click="showCalls = !showCalls; showBlocked = false"
          />
        </UTooltip>
        <UTooltip :text="t('account.messages.blocked')">
          <UButton
            icon="i-lucide-shield"
            :color="showBlocked ? 'primary' : 'neutral'"
            :variant="showBlocked ? 'soft' : 'ghost'"
            size="xs"
            square
            :aria-label="t('account.messages.blocked')"
            @click="showBlocked = !showBlocked; showCalls = false"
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

      <!-- Body -->
      <AccountCallHistory v-if="showCalls && !showBlocked" @open="openChat" />
      <AccountMessagesRelations v-else-if="showBlocked" kind="blocked" @open="openChat" />
      <template v-else-if="subtab === 'conversations'">
        <AccountMessagesGroupList @open="openGroup" />
        <AccountMessagesConversations @open="openFromInbox" />
      </template>
      <AccountMessagesRelations v-else :kind="subtab" @open="openChat" />
    </template>
  </div>
</template>

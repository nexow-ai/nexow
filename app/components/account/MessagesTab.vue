<script setup lang="ts">
// Community → Inbox (hub mode) / the dock's Messages popup (flat mode): the DM home.
//
// HUB MODE (`hub`) is the Community Inbox: everything that reaches you, in four
// sections instead of eight flat tabs — Chats (DMs + groups), People (friends ·
// followers · following), Activity (notifications · requests · notices + shared
// widget invites) and Saved links. Flat mode (the dock popup) keeps the original
// four DM sub-views.
// A "secure terminal" surface with four sub-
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
import { ANSWERABLE_NOTIFICATION_TYPES } from '~/composables/community/useCommunityNotifications'
import { callsConfigured } from '~/composables/community/useCall'
import { usePersistedBooleanState } from '~/composables/ui-chrome/usePersistedState'

const props = defineProps<{ hub?: boolean }>()

const { t } = useI18n({ useScope: 'global' })
const friends = useCommunityFriends()
const conversationsStore = useDirectConversations()
const { load: loadConversations } = conversationsStore
const crt = usePersistedBooleanState('nexow-dm-crt', true)

type SubTab = 'conversations' | 'friends' | 'followers' | 'following' | 'people' | 'activity' | 'saved'
type PeopleKind = 'friends' | 'followers' | 'following'
type ActivityKind = 'notifications' | 'requests' | 'notices'
const subtab = ref<SubTab>('conversations')
const peopleKind = ref<PeopleKind>('friends')
const activityKind = ref<ActivityKind>('notifications')

// Hub only: the activity badges and the deep-link channel into a section.
const notifications = props.hub ? useCommunityNotifications() : null
const connectionRequests = props.hub ? useConnectionRequests() : null
if (props.hub) useConnectionRequestsLive()
// Widgets sent privately to the viewer: pending invitations lead the hub's
// notifications, answerable in place — the same rows as the bell popup
// (CommunityNotifications), on the surface the desktop inbox actually shows.
const widgetInvites = props.hub ? useWidgetShareInvites() : null
const widgetInviteIds = computed(() => widgetInvites?.incomingIds.value ?? [])
const highlightedInvite = computed(() => widgetInvites?.arrival.value?.shareId ?? null)
const invitesUnseen = computed(() => (widgetInvites?.unseenCount.value ?? 0) > 0)
// Opening the notifications is the moment to re-read (as the bell popup does): an
// invitation answered on another device, or taken back, is not announced live.
if (widgetInvites) {
  watch(() => subtab.value === 'activity' && activityKind.value === 'notifications', (shown) => {
    if (shown) void widgetInvites.loadIncoming()
  }, { immediate: true })
}
const activityUnread = computed(() =>
  invitesUnseen.value
  || (connectionRequests?.incomingCount.value ?? 0) > 0
  || !!notifications?.items.value.some(
    (n) => !n.read && (ANSWERABLE_NOTIFICATION_TYPES as readonly string[]).includes(n.type)
  )
)
const notificationsUnread = computed(() =>
  invitesUnseen.value
  || !!notifications?.items.value.some(
    (n) => !n.read && (ANSWERABLE_NOTIFICATION_TYPES as readonly string[]).includes(n.type)
  )
)
if (props.hub) {
  // A notification row (or a deep link) can point straight at a section.
  const { inboxSectionRequest, clearInboxSectionRequest } = useAccount()
  watch(inboxSectionRequest, (request) => {
    if (!request) return
    showBlocked.value = false
    showCalls.value = false
    if (request.section === 'saved') subtab.value = 'saved'
    else {
      subtab.value = 'activity'
      activityKind.value = request.section === 'inbox' ? 'notifications' : request.section
    }
    clearInboxSectionRequest()
  }, { immediate: true })
}
const showBlocked = ref(false)
// Call history is a mode like Blocked (not a fifth tab): the list of past calls over the inbox.
const showCalls = ref(false)
const activeChat = ref<RelationPerson | null>(null)
const activeGroup = ref<DmGroup | null>(null)

const subtabItems = computed(() => props.hub
  ? [
      { value: 'conversations', label: t('account.messages.tabs.conversations'), icon: 'i-lucide-messages-square', chip: { show: friends.totalUnread.value > 0 } },
      { value: 'people', label: t('account.messages.hubTabs.people'), icon: 'i-lucide-users' },
      { value: 'activity', label: t('account.messages.hubTabs.activity'), icon: 'i-lucide-bell', chip: { show: activityUnread.value } },
      { value: 'saved', label: t('community.saveLink.savedTab'), icon: 'i-lucide-bookmark' }
    ]
  : [
  { value: 'conversations', label: t('account.messages.tabs.conversations'), icon: 'i-lucide-messages-square' },
  // i-lucide-users, the same mark the Discover feed's friends scope wears — there
  // is no `friend` icon in lucide, and a tab whose glyph silently fails to
  // resolve renders as an empty pill.
  { value: 'friends', label: t('account.messages.tabs.friends'), icon: 'i-lucide-users' },
  { value: 'followers', label: t('account.messages.tabs.followers'), icon: 'i-lucide-user-check' },
  { value: 'following', label: t('account.messages.tabs.following'), icon: 'i-lucide-user-round-plus' }
    ])

const peopleItems = computed(() => [
  { value: 'friends', label: t('account.messages.tabs.friends'), icon: 'i-lucide-users' },
  { value: 'followers', label: t('account.messages.tabs.followers'), icon: 'i-lucide-user-check' },
  { value: 'following', label: t('account.messages.tabs.following'), icon: 'i-lucide-user-round-plus' }
])
const activityItems = computed(() => [
  { value: 'notifications', label: t('community.you.inboxTab'), icon: 'i-lucide-at-sign', chip: { show: notificationsUnread.value } },
  { value: 'requests', label: t('community.connect.requests.tab'), icon: 'i-lucide-user-round-plus', chip: { show: (connectionRequests?.incomingCount.value ?? 0) > 0 } },
  { value: 'notices', label: t('account.tabNotices'), icon: 'i-lucide-history' }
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
const { chatRequest, groupRequest, messagesOpen } = useMessagesPopup()

// The dock popup owns the heavy DM wiring while IT is open (relation lists, the
// conversation inbox + its realtime, presence). Hosted in the Community Inbox
// there is no popup, so the hub wires the same singletons itself — otherwise the
// Chats list stays empty / stale next to the dock's. Presence is refcounted;
// the conversations channel is shared, so it is only stopped when the popup
// is not using it.
if (props.hub) {
  const auth = useAuth()
  const presence = useDmPresence()
  onMounted(() => {
    if (!auth.isAuthenticated.value) return
    void friends.loadAll()
    void conversationsStore.load()
    conversationsStore.startRealtime()
    presence.start()
  })
  onBeforeUnmount(() => {
    presence.stop()
    if (!messagesOpen?.value) conversationsStore.stopRealtime()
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

      <!-- Hub: the second level of People / Activity -->
      <div
        v-if="hub && !showBlocked && !showCalls && (subtab === 'people' || subtab === 'activity')"
        class="shrink-0 border-b border-default px-2 py-1.5"
      >
        <UiSegmentedControl
          v-if="subtab === 'people'"
          fill
          size="sm"
          :model-value="peopleKind"
          :items="peopleItems"
          @update:model-value="peopleKind = $event as PeopleKind"
        />
        <UiSegmentedControl
          v-else
          fill
          size="sm"
          :model-value="activityKind"
          :items="activityItems"
          @update:model-value="activityKind = $event as ActivityKind"
        />
      </div>

      <!-- Body -->
      <AccountCallHistory v-if="showCalls && !showBlocked" @open="openChat" />
      <AccountMessagesRelations v-else-if="showBlocked" kind="blocked" @open="openChat" />
      <template v-else-if="subtab === 'conversations'">
        <AccountMessagesGroupList @open="openGroup" />
        <AccountMessagesConversations @open="openFromInbox" />
      </template>
      <AccountMessagesRelations v-else-if="hub && subtab === 'people'" :kind="peopleKind" @open="openChat" />
      <div v-else-if="hub && subtab === 'activity'" class="min-h-0 flex-1 overflow-y-auto p-2">
        <template v-if="activityKind === 'notifications'">
          <ul v-if="widgetInviteIds.length" class="mb-2 flex flex-col overflow-hidden rounded-lg border border-default" data-testid="hub-widget-invites">
            <ShareWidgetInviteNotification
              v-for="id in widgetInviteIds"
              :key="`invite-${id}`"
              :share-id="id"
              :highlighted="highlightedInvite === id"
            />
          </ul>
          <CollabWidgetDataInbox class="mb-2" />
          <CommunityYouInbox />
        </template>
        <CommunityConnectionRequests v-else-if="activityKind === 'requests'" />
        <AccountNoticesTab v-else />
      </div>
      <div v-else-if="hub && subtab === 'saved'" class="min-h-0 flex-1 overflow-y-auto p-2">
        <CommunitySavedLinksGrid />
      </div>
      <AccountMessagesRelations v-else :kind="subtab as PeopleKind" @open="openChat" />
    </template>
  </div>
</template>

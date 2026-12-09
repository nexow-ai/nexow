<script setup lang="ts">
// Community → Notifications: everything that reaches you that is not a conversation.
//
//   Activity   likes, comments, mentions, widgets sent to you, data shared with you
//   Requests   connection requests waiting for an answer
//   Notices    the durable history of platform notices
//   Saved      the links you saved from posts
//
// One labelled row, and nothing under it: these were two levels of icon tabs inside
// the old Inbox hub. Conversations are Community → Messages (AccountMessagesTab).
import { ANSWERABLE_NOTIFICATION_TYPES } from '~/composables/community/useCommunityNotifications'

const { t } = useI18n({ useScope: 'global' })

type Section = 'activity' | 'requests' | 'notices' | 'saved'
const section = ref<Section>('activity')

const notifications = useCommunityNotifications()
const connectionRequests = useConnectionRequests()
useConnectionRequestsLive()
// Widgets sent privately to the viewer: pending invitations lead the activity,
// answerable in place — the same rows as the dock's bell popup.
const widgetInvites = useWidgetShareInvites()
const widgetInviteIds = computed(() => widgetInvites.incomingIds.value)
const highlightedInvite = computed(() => widgetInvites.arrival.value?.shareId ?? null)

// Opening the activity is the moment to re-read (as the bell popup does): an
// invitation answered on another device, or taken back, is not announced live.
watch(() => section.value === 'activity', (shown) => {
  if (shown) void widgetInvites.loadIncoming()
}, { immediate: true })

const activityUnread = computed(() =>
  widgetInvites.unseenCount.value > 0
  || notifications.items.value.some(
    (n) => !n.read && (ANSWERABLE_NOTIFICATION_TYPES as readonly string[]).includes(n.type)
  )
)

const items = computed(() => [
  { value: 'activity', label: t('community.activity.tabs.activity'), icon: 'i-lucide-bell', chip: { show: activityUnread.value } },
  {
    value: 'requests',
    label: t('community.activity.tabs.requests'),
    icon: 'i-lucide-user-round-plus',
    chip: { show: connectionRequests.incomingCount.value > 0, text: connectionRequests.incomingCount.value }
  },
  { value: 'notices', label: t('community.activity.tabs.notices'), icon: 'i-lucide-history' },
  { value: 'saved', label: t('community.activity.tabs.saved'), icon: 'i-lucide-bookmark' }
])

// A notification row (or a deep link) can point straight at a section.
const { inboxSectionRequest, clearInboxSectionRequest } = useAccount()
watch(inboxSectionRequest, (request) => {
  if (!request) return
  section.value = request.section === 'inbox' ? 'activity' : request.section
  clearInboxSectionRequest()
}, { immediate: true })
</script>

<template>
  <div class="flex h-full min-h-0 flex-col" data-testid="community-activity">
    <div class="shrink-0 border-b border-default px-2 py-1.5">
      <UiSegmentedControl
        fill
        :model-value="section"
        :items="items"
        @update:model-value="section = $event as Section"
      />
    </div>
    <div class="min-h-0 flex-1 overflow-y-auto p-2">
      <div class="mx-auto w-full max-w-2xl">
        <template v-if="section === 'activity'">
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
        <CommunityConnectionRequests v-else-if="section === 'requests'" />
        <AccountNoticesTab v-else-if="section === 'notices'" />
        <CommunitySavedLinksGrid v-else />
      </div>
    </div>
  </div>
</template>

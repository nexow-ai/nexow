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

// A pile of invitations used to push every like, reply and comment below the
// fold. The newest two stay open; the rest fold into one line, so the rest of
// the activity is readable at first sight. The one a toast pointed at always shows.
const INVITES_SHOWN = 2
const invitesExpanded = ref(false)
const visibleInviteIds = computed(() => {
  const ids = widgetInviteIds.value
  if (invitesExpanded.value || ids.length <= INVITES_SHOWN) return ids
  const head = ids.slice(0, INVITES_SHOWN)
  const lit = highlightedInvite.value
  return lit && ids.includes(lit) && !head.includes(lit) ? [...head, lit] : head
})
const hiddenInviteCount = computed(() => widgetInviteIds.value.length - visibleInviteIds.value.length)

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
          <div v-if="widgetInviteIds.length" class="mb-2 overflow-hidden rounded-lg border border-default">
            <ul class="flex flex-col" data-testid="hub-widget-invites">
              <ShareWidgetInviteNotification
                v-for="id in visibleInviteIds"
                :key="`invite-${id}`"
                :share-id="id"
                :highlighted="highlightedInvite === id"
              />
            </ul>
            <button
              v-if="hiddenInviteCount > 0 || (invitesExpanded && widgetInviteIds.length > INVITES_SHOWN)"
              type="button"
              class="flex w-full items-center justify-center gap-1 border-t border-default px-3 py-2 text-xs font-medium text-muted transition-colors hover:bg-elevated/60 hover:text-highlighted"
              data-testid="hub-widget-invites-more"
              @click="invitesExpanded = !invitesExpanded"
            >
              <UIcon :name="invitesExpanded ? 'i-lucide-chevron-up' : 'i-lucide-chevron-down'" class="size-3.5" />
              {{ invitesExpanded ? t('community.widgetInvite.showFewer') : t('community.widgetInvite.showMore', { n: hiddenInviteCount }, hiddenInviteCount) }}
            </button>
          </div>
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

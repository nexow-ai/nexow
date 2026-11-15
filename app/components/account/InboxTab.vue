<script setup lang="ts">
// Account → Inbox: the owner-only surfaces that used to live inside Profile —
// answerable notifications, pending connection requests and links saved from
// other platforms across every board. Grouped here as subtabs so Profile stays
// a pure "what the world sees, plus edit" surface (see ProfileSurface.vue).
import { ANSWERABLE_NOTIFICATION_TYPES } from '~/composables/community/useCommunityNotifications'

type InboxSubtab = 'inbox' | 'requests' | 'saved'

const { t } = useI18n({ useScope: 'global' })
const notifications = useCommunityNotifications()
const connectionRequests = useConnectionRequests()
// Keep requests loaded + live for as long as this tab is mounted (mirrors how
// ProfileSurface used to drive it for the Connect button).
useConnectionRequestsLive()

const subtab = ref<InboxSubtab>('inbox')

// A notification row (or any other surface) can point straight at a subtab —
// answering a connection request from the dock shouldn't land on Inbox and
// leave the user to find the Requests subtab.
const { inboxSectionRequest, clearInboxSectionRequest } = useAccount()
watch(inboxSectionRequest, (request) => {
  if (!request) return
  subtab.value = request.section
  clearInboxSectionRequest()
}, { immediate: true })

const inboxUnread = computed(() =>
  notifications.items.value.filter(
    (n) => !n.read && (ANSWERABLE_NOTIFICATION_TYPES as readonly string[]).includes(n.type)
  ).length
)

const subtabItems = computed(() => [
  {
    value: 'inbox' as const,
    label: t('community.you.inboxTab'),
    icon: 'i-lucide-at-sign',
    chip: { show: inboxUnread.value > 0 }
  },
  {
    value: 'requests' as const,
    label: t('community.connect.requests.tab'),
    icon: 'i-lucide-user-round-plus',
    chip: { show: connectionRequests.incomingCount.value > 0 }
  },
  { value: 'saved' as const, label: t('community.saveLink.savedTab'), icon: 'i-lucide-bookmark' }
])
</script>

<template>
  <!-- The panel body (AccountPanel) owns scrolling; this tab is plain flow content. -->
  <div class="flex flex-col gap-2">
    <CollabWidgetDataInbox />
    <UiSegmentedControl
      fill
      :model-value="subtab"
      :items="subtabItems"
      @update:model-value="subtab = ($event ?? 'inbox') as InboxSubtab"
    />

    <div v-if="subtab === 'inbox'" class="min-h-48">
      <CommunityYouInbox />
    </div>
    <div v-else-if="subtab === 'requests'" class="min-h-48">
      <CommunityConnectionRequests />
    </div>
    <div v-else class="min-h-48">
      <CommunitySavedLinksGrid />
    </div>
  </div>
</template>

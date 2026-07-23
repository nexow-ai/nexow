<script setup lang="ts">
// Bottom-right floating dock: Copilot (dashboard only) + the Messages bubble.
// Messages are decoupled from the Community panel — the bubble toggles the
// floating popup and shows on every page for signed-in users, so a DM is never
// more than one click away (profile pages included).
const route = useRoute()
const auth = useAuth()
const { t } = useI18n({ useScope: 'global' })
const { copilotOpen, copilotTab } = useCopilotPanel()
const { messagesOpen, toggleMessages } = useMessagesPopup()
const { notificationsOpen, toggleNotifications } = useNotificationsPopup()
const contacts = useCommunityContacts()
const dmGroups = useDmGroups()
const notifications = useCommunityNotifications()

const visible = computed(() => auth.isAuthenticated.value)
const onDashboard = computed(() => route.path === '/')
const messagesUnread = computed(() => contacts.totalUnread.value + dmGroups.unreadGroupCount.value)

// Badge-backing singletons (DM unread + notification inbox) follow auth, not
// any panel: both bubbles show their unread chips on every page, so their
// realtime feeds are wired here — the dock is always mounted (app.vue).
watch(
  () => auth.isAuthenticated.value,
  (authed) => {
    if (!import.meta.client) return
    if (authed) {
      void contacts.loadUnread()
      contacts.startRealtime()
      void dmGroups.load()
      dmGroups.startRealtime()
      void notifications.load()
      notifications.startRealtime()
    } else {
      contacts.stopRealtime()
      dmGroups.stopRealtime()
      notifications.stopRealtime()
      messagesOpen.value = false
      notificationsOpen.value = false
    }
  },
  { immediate: true }
)

// Opt-in OS toasts (hidden-tab only): a rise in DM unread, or a genuinely new
// inbox item. Bulk (re)loads are skipped so a boot with existing unread doesn't
// replay stale items.
const osNotify = useOsNotifications()
watch(messagesUnread, (next, prev) => {
  if (typeof prev !== 'number' || next <= prev) return
  osNotify.notifyOs(t('community.title'), t('community.messages.osNew'))
})

watch(notifications.items, (list, prev) => {
  const head = list[0]
  if (!head || head.read) return
  if (!prev || (prev.length === 0 && list.length > 1)) return
  if (prev.some((n) => n.id === head.id)) return
  const actor = head.actor?.display_name || head.actor?.username || t('community.post.unnamed')
  osNotify.notifyOs(t('community.title'), `${actor} ${t(`community.notifications.actions.${head.type}`)}`)
})

function openCopilot() {
  if (copilotOpen.value) {
    copilotOpen.value = false
    return
  }
  copilotTab.value = 'chat'
  copilotOpen.value = true
}
</script>

<template>
  <div
    v-if="visible"
    class="pointer-events-none fixed bottom-5 right-5 z-[55] flex items-center gap-2"
  >
    <UTooltip v-if="onDashboard" :text="t('header.copilot')">
      <button
        type="button"
        class="pointer-events-auto grid size-12 place-items-center rounded-full shadow-lg backdrop-blur transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-primary/60"
        :class="copilotOpen
          ? 'bg-primary text-inverted hover:bg-primary/90'
          : 'border border-default bg-default/90 text-highlighted hover:bg-elevated'"
        :aria-label="t('header.copilot')"
        @click="openCopilot"
      >
        <UIcon name="i-lucide-sparkles" class="size-5" />
      </button>
    </UTooltip>

    <UTooltip :text="t('community.notifications.title')">
      <UChip
        :show="notifications.unreadCount.value > 0"
        color="primary"
        size="lg"
        :text="notifications.unreadCount.value > 9 ? '9+' : String(notifications.unreadCount.value)"
        class="pointer-events-auto"
      >
        <button
          type="button"
          class="grid size-12 place-items-center rounded-full shadow-lg backdrop-blur transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-primary/60"
          :class="notificationsOpen
            ? 'bg-primary text-inverted hover:bg-primary/90'
            : 'border border-default bg-default/90 text-highlighted hover:bg-elevated'"
          :aria-label="t('community.notifications.title')"
          @click="toggleNotifications"
        >
          <UIcon name="i-lucide-bell" class="size-5" />
        </button>
      </UChip>
    </UTooltip>

    <UTooltip :text="t('account.messages.title')">
      <UChip
        :show="messagesUnread > 0"
        color="primary"
        size="lg"
        :text="messagesUnread > 9 ? '9+' : String(messagesUnread)"
        class="pointer-events-auto"
      >
        <button
          type="button"
          class="grid size-12 place-items-center rounded-full bg-primary text-inverted shadow-lg transition-colors hover:bg-primary/90 focus:outline-none focus-visible:ring-2 focus-visible:ring-primary/60"
          :aria-label="t('account.messages.title')"
          @click="toggleMessages"
        >
          <UIcon name="i-lucide-message-circle" class="size-5" />
        </button>
      </UChip>
    </UTooltip>
  </div>

  <UiMessagesPopup />
  <UiNotificationsPopup />
</template>

<script setup lang="ts">
const route = useRoute()
const auth = useAuth()
const { t } = useI18n({ useScope: 'global' })
const { copilotOpen, copilotTab } = useCopilotPanel()
const { communityOpen, communityActiveTab, openCommunityTab } = useCommunity()
const { totalUnread } = useCommunityContacts()
const { unreadGroupCount } = useDmGroups()

const visible = computed(() => route.path === '/' && auth.isAuthenticated.value)
const messagesUnread = computed(() => totalUnread.value + unreadGroupCount.value)

function openCopilot() {
  if (copilotOpen.value) {
    copilotOpen.value = false
    return
  }
  copilotTab.value = 'chat'
  copilotOpen.value = true
}

function openMessages() {
  if (communityOpen.value && communityActiveTab.value === 'messages') {
    communityOpen.value = false
    return
  }
  openCommunityTab('messages')
}
</script>

<template>
  <div
    v-if="visible"
    class="pointer-events-none fixed bottom-5 right-5 z-[55] flex items-center gap-2"
  >
    <UTooltip :text="t('header.copilot')">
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

    <UTooltip :text="t('community.tabs.messages')">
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
          :aria-label="t('community.tabs.messages')"
          @click="openMessages"
        >
          <UIcon name="i-lucide-message-circle" class="size-5" />
        </button>
      </UChip>
    </UTooltip>
  </div>
</template>

<script setup lang="ts">
// Floating Messages card, anchored above the dock's bubble wherever the pill
// was dragged. Renders the existing DM surface (AccountMessagesTab) on any
// page. Owns the heavy DM wiring while open: full relation lists, the
// conversation inbox and presence (reads as "online" to friends, so it stays
// scoped to the popup being open). The unread-badge singletons live with the
// dock, not here.
//
// Teleported to <body> at z-[90] so wide side panels (z-[70]) never clip or
// cover it: when the dock is squeezed left, popupRight shifts the card over
// the panel strip instead of past the left screen edge.
const { messagesOpen } = useMessagesPopup()
const dock = useDock()
// 400 mirrors the card's w-[min(400px,…)] cap below (px, not rem — see popupRight).
const anchorRight = computed(() => dock.popupRight(400))
const auth = useAuth()
const friends = useCommunityFriends()
const conversations = useDirectConversations()
const presence = useDmPresence()
const { t } = useI18n({ useScope: 'global' })

// The popup is the quick way in; the place itself is Community → Messages.
function openInCommunity() {
  messagesOpen.value = false
  useCommunity().openCommunityTab('messages')
}

watch(
  () => [messagesOpen.value, auth.isAuthenticated.value] as const,
  ([open, authed], prev) => {
    if (!import.meta.client) return
    if (open && authed) {
      void friends.loadAll()
      void conversations.load()
      conversations.startRealtime()
      presence.start()
    } else if (prev?.[0] && prev[1]) {
      // Both are refcounted (an Inbox hub may hold them too): release only what we took.
      conversations.stopRealtime()
      presence.stop()
    }
  },
  { immediate: true }
)
</script>

<template>
  <Teleport to="body">
    <Transition
      enter-active-class="transition duration-150 ease-out"
      enter-from-class="translate-y-2 opacity-0"
      enter-to-class="translate-y-0 opacity-100"
      leave-active-class="transition duration-100 ease-in"
      leave-from-class="translate-y-0 opacity-100"
      leave-to-class="translate-y-2 opacity-0"
    >
      <div
        v-if="messagesOpen && auth.isAuthenticated.value"
        class="fixed bottom-20 z-[90] flex h-[min(37.5rem,calc(100dvh-7rem))] w-[min(400px,calc(100vw-24px))] flex-col overflow-hidden rounded-[0.75rem] border border-default bg-default shadow-2xl transition-[right] duration-200 ease-out"
        :style="{ right: `${anchorRight}px` }"
        role="dialog"
        :aria-label="t('account.messages.title')"
      >
        <header class="flex shrink-0 items-center justify-between gap-2 border-b border-default px-3 py-2">
          <div class="flex min-w-0 items-center gap-2">
            <UIcon name="i-lucide-message-circle" class="size-4 text-muted" />
            <span class="text-sm font-semibold text-highlighted">{{ t('account.messages.title') }}</span>
          </div>
          <UButton
            icon="i-lucide-panel-right-open"
            :label="t('community.navigation.openInCommunity')"
            color="neutral"
            variant="ghost"
            size="xs"
            class="ml-auto"
            data-testid="messages-open-community"
            @click="openInCommunity"
          />
          <UButton
            icon="i-lucide-x"
            color="neutral"
            variant="ghost"
            size="xs"
            square
            :aria-label="t('account.messages.close')"
            @click="messagesOpen = false"
          />
        </header>
        <div class="min-h-0 flex-1">
          <AccountMessagesTab />
        </div>
      </div>
    </Transition>
  </Teleport>
</template>

<script setup lang="ts">
// Floating Notifications card, anchored above the dock's bell wherever the
// pill was dragged. Thin shell around the existing inbox
// (CommunityNotifications), which owns its own header/actions — the shell only
// adds the ✕ via `closable`. Data loading + realtime live with the dock
// (auth-following), not here, so the bell badge is fresh with the popup closed.
//
// Teleported to <body> at z-[90] so wide side panels (z-[70]) never clip or
// cover it: when the dock is squeezed left, popupRight shifts the card over
// the panel strip instead of past the left screen edge.
const { notificationsOpen } = useNotificationsPopup()
const auth = useAuth()
const { t } = useI18n({ useScope: 'global' })
const dock = useDock()
// 384 mirrors the card's w-[min(384px,…)] cap below (px, not rem — see popupRight).
const anchorRight = computed(() => dock.popupRight(384))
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
        v-if="notificationsOpen && auth.isAuthenticated.value"
        class="fixed bottom-20 z-[90] flex h-[min(34rem,calc(100dvh-7rem))] w-[min(384px,calc(100vw-24px))] flex-col overflow-hidden rounded-[0.75rem] border border-default bg-default shadow-2xl transition-[right] duration-200 ease-out"
        :style="{ right: `${anchorRight}px` }"
        role="dialog"
        :aria-label="t('community.notifications.title')"
      >
        <CommunityNotifications closable @close="notificationsOpen = false" />
      </div>
    </Transition>
  </Teleport>
</template>

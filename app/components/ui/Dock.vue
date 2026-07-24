<script setup lang="ts">
import type { ContextMenuItem } from '@nuxt/ui'
import { DOCK_ITEMS, type DockItemId } from '~/composables/ui-chrome/useDock'

// The bottom dock: a glassy, draggable pill hosting Copilot (dashboard only),
// Notifications and Messages. Geometry + configuration live in useDock (travel
// range, panel rules, item visibility); this renders the pill, forwards the
// drag pointer events and hosts the right-click customize menu. It sits UNDER
// the side panels: the overlay stack (z-40) floats above its z-[35], and in
// push mode useDock stops the travel at the open panel strip's left edge.
//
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
const dock = useDock()
const menu = useScopedOverlayContextMenu('dock')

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

// Keep the measured pill width current as items toggle / compact flips (the
// travel math depends on it). Plain ref — useTemplateRef breaks mountSuspended.
const dockEl = ref<HTMLElement | null>(null)
let widthObserver: ResizeObserver | null = null
watch(dockEl, (el) => {
  widthObserver?.disconnect()
  widthObserver = null
  if (!el) return
  const measure = () => {
    if (el.offsetWidth) dock.dockWidth.value = el.offsetWidth
  }
  measure()
  if (typeof ResizeObserver !== 'undefined') {
    widthObserver = new ResizeObserver(measure)
    widthObserver.observe(el)
  }
})
onBeforeUnmount(() => widthObserver?.disconnect())

function onGripKey(e: KeyboardEvent) {
  if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return
  e.preventDefault()
  dock.nudge(e.key === 'ArrowLeft' ? -24 : 24)
}

const buttonSize = computed(() => dock.compact.value ? 'size-9' : 'size-12')
const iconSize = computed(() => dock.compact.value ? 'size-4' : 'size-5')

// The customize menu: item labels reuse the same keys as the button tooltips.
const ITEM_ICONS: Record<DockItemId, string> = {
  copilot: 'i-lucide-sparkles',
  notifications: 'i-lucide-bell',
  messages: 'i-lucide-message-circle'
}
const ITEM_LABEL_KEYS: Record<DockItemId, string> = {
  copilot: 'header.copilot',
  notifications: 'community.notifications.title',
  messages: 'account.messages.title'
}

const menuItems = computed<ContextMenuItem[][]>(() => [
  DOCK_ITEMS.map((id) => ({
    type: 'checkbox' as const,
    label: t(ITEM_LABEL_KEYS[id]),
    icon: ITEM_ICONS[id],
    checked: dock.isItemVisible(id),
    disabled: dock.isItemVisible(id) && dock.visibleItems.value.length === 1,
    onSelect: () => dock.toggleItem(id)
  })),
  [
    {
      type: 'checkbox' as const,
      label: t('dock.compact'),
      icon: 'i-lucide-shrink',
      checked: dock.compact.value,
      onSelect: () => { dock.compact.value = !dock.compact.value }
    },
    {
      label: t('dock.resetPosition'),
      icon: 'i-lucide-undo-2',
      onSelect: () => dock.resetPosition()
    }
  ]
])
</script>

<template>
  <div
    v-if="visible"
    ref="dockEl"
    data-testid="dock"
    class="dock-glass fixed bottom-3 z-[35] flex touch-none select-none items-center gap-1 p-1.5"
    :class="dock.dragging.value ? 'cursor-grabbing' : 'transition-[left] duration-200 ease-out'"
    :style="{ left: `${dock.dockLeft.value}px` }"
    @pointerdown="dock.onPointerDown"
    @pointermove="dock.onPointerMove"
    @pointerup="dock.onPointerUp"
    @pointercancel="dock.onPointerUp"
    @contextmenu.prevent="menu.show($event.clientX, $event.clientY)"
  >
    <button
      v-if="!dock.isSmallScreen.value"
      type="button"
      data-dock-grip
      class="grid h-8 w-4 shrink-0 place-items-center rounded-full text-dimmed transition-colors hover:text-muted focus:outline-none focus-visible:ring-2 focus-visible:ring-primary/60"
      :class="dock.dragging.value ? 'cursor-grabbing' : 'cursor-grab'"
      :aria-label="t('dock.drag')"
      @keydown="onGripKey"
    >
      <UIcon name="i-lucide-grip-vertical" class="size-3.5" />
    </button>

    <UTooltip v-if="onDashboard && dock.isItemVisible('copilot')" :text="t('header.copilot')">
      <button
        type="button"
        class="grid place-items-center rounded-full transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-primary/60"
        :class="[buttonSize, copilotOpen
          ? 'bg-primary text-inverted hover:bg-primary/90'
          : 'text-highlighted hover:bg-elevated/70']"
        :aria-label="t('header.copilot')"
        @click="openCopilot"
      >
        <UIcon name="i-lucide-sparkles" :class="iconSize" />
      </button>
    </UTooltip>

    <UTooltip v-if="dock.isItemVisible('notifications')" :text="t('community.notifications.title')">
      <UChip
        :show="notifications.unreadCount.value > 0"
        color="primary"
        size="lg"
        :text="notifications.unreadCount.value > 9 ? '9+' : String(notifications.unreadCount.value)"
      >
        <button
          type="button"
          class="grid place-items-center rounded-full transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-primary/60"
          :class="[buttonSize, notificationsOpen
            ? 'bg-primary text-inverted hover:bg-primary/90'
            : 'text-highlighted hover:bg-elevated/70']"
          :aria-label="t('community.notifications.title')"
          @click="toggleNotifications"
        >
          <UIcon name="i-lucide-bell" :class="iconSize" />
        </button>
      </UChip>
    </UTooltip>

    <UTooltip v-if="dock.isItemVisible('messages')" :text="t('account.messages.title')">
      <UChip
        :show="messagesUnread > 0"
        color="primary"
        size="lg"
        :text="messagesUnread > 9 ? '9+' : String(messagesUnread)"
      >
        <button
          type="button"
          class="grid place-items-center rounded-full bg-primary text-inverted shadow-sm transition-colors hover:bg-primary/90 focus:outline-none focus-visible:ring-2 focus-visible:ring-primary/60"
          :class="buttonSize"
          :aria-label="t('account.messages.title')"
          @click="toggleMessages"
        >
          <UIcon name="i-lucide-message-circle" :class="iconSize" />
        </button>
      </UChip>
    </UTooltip>
  </div>

  <UiContextMenu
    :open="menu.open"
    :x="menu.x"
    :y="menu.y"
    :items="menuItems"
    :header="{ icon: 'i-lucide-dock', title: t('dock.title'), description: t('dock.description') }"
    @close="menu.close()"
  />

  <UiMessagesPopup />
  <UiNotificationsPopup />
</template>

<script setup lang="ts">
import type { ContextMenuItem } from '@nuxt/ui'
import { DOCK_PANEL_ITEMS, DOCK_SIZES, type DockItemId, type DockSize } from '~/composables/ui-chrome/useDock'
import { PANEL_ACTIONS } from '~/composables/ui-chrome/usePanels'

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
//
// Idle, the pill folds into a single round puck (useDock's auto-hide); this
// component feeds that countdown the reasons to stay open — pointer inside,
// keyboard focus, a drag, an anchored popup or the customize menu — and
// hovering / tapping the puck unfolds it again.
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
const { edge: toolbarEdge } = useToolbarPosition()
const { trayVisible: toolbarTrayVisible } = useToolbar()
const { setPanelOpen, isPanelOpen } = usePanelBehavior()
const menu = useScopedOverlayContextMenu('dock')

// Sit above the fast-action toolbar when it docks to the window floor (same
// 1.75rem chrome bar as HeaderToolbarDock); otherwise keep the usual 12px gap.
const DOCK_BOTTOM_GAP = 12
const TOOLBAR_BAR_SIZE = 28
const dockBottom = computed(() =>
  toolbarEdge.value === 'bottom' && toolbarTrayVisible.value
    ? TOOLBAR_BAR_SIZE + DOCK_BOTTOM_GAP
    : DOCK_BOTTOM_GAP
)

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
// Measurements pause while collapsed: the puck's width is known up front, and
// letting it overwrite dockWidth would lose the width to unfold back to.
const dockEl = ref<HTMLElement | null>(null)
let widthObserver: ResizeObserver | null = null
watch(dockEl, (el) => {
  widthObserver?.disconnect()
  widthObserver = null
  if (!el) return
  const measure = () => {
    if (el.offsetWidth && !dock.collapsed.value) dock.dockWidth.value = el.offsetWidth
  }
  measure()
  if (typeof ResizeObserver !== 'undefined') {
    widthObserver = new ResizeObserver(measure)
    widthObserver.observe(el)
  }
})
onBeforeUnmount(() => widthObserver?.disconnect())

// ---- auto-hide ------------------------------------------------------------

const hovering = ref(false)
const focusWithin = ref(false)
const collapsed = computed(() => dock.collapsed.value)
const keepOpen = computed(() =>
  hovering.value || focusWithin.value || dock.dragging.value
  || messagesOpen.value || notificationsOpen.value || menu.open.value
)
watch(keepOpen, (on) => dock.setHeld(on), { immediate: true })
// Anything that unfolds the pill from outside (account switch, the pref flip)
// still owes it a countdown, so it doesn't stay open forever.
watch(collapsed, (folded) => {
  if (!folded && !keepOpen.value) dock.armIdle()
})
onBeforeUnmount(() => dock.cancelIdle())

// Folding changes the pill's width, so its computed left jumps with it. Drop
// the left transition for that beat — otherwise the puck slides in from where
// the pill used to start, and unfolding overshoots off the viewport edge.
const snapping = ref(false)
let snapTimer: ReturnType<typeof setTimeout> | null = null
watch(collapsed, () => {
  snapping.value = true
  if (snapTimer) clearTimeout(snapTimer)
  snapTimer = setTimeout(() => { snapping.value = false }, 60)
})
onBeforeUnmount(() => { if (snapTimer) clearTimeout(snapTimer) })

// Touch has no hover to leave, so a tap is a one-shot wake (it restarts the
// countdown) rather than a hold.
function onPointerEnter(e: PointerEvent) {
  if (e.pointerType === 'touch') dock.wake()
  else hovering.value = true
}

function onFocusOut(e: FocusEvent) {
  const next = e.relatedTarget
  if (next instanceof Node && dockEl.value?.contains(next)) return
  focusWithin.value = false
}

// The puck carries whatever the folded bubbles would have shown, so a DM or an
// inbox item still announces itself from the corner.
const puckUnread = computed(() =>
  (dock.isItemVisible('notifications') ? notifications.unreadCount.value : 0)
  + (dock.isItemVisible('messages') ? messagesUnread.value : 0)
)

function onGripKey(e: KeyboardEvent) {
  if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return
  e.preventDefault()
  dock.nudge(e.key === 'ArrowLeft' ? -24 : 24)
}

// lg matches the pre-dock fixed cluster (48px); sm is the default pill. Icons
// run a step small for their button so the pill reads light, not crowded.
const BUTTON_CLASSES: Record<DockSize, string> = {
  xs: 'size-7', sm: 'size-9', md: 'size-11', lg: 'size-12', xl: 'size-14'
}
const ICON_CLASSES: Record<DockSize, string> = {
  xs: 'size-3', sm: 'size-3.5', md: 'size-4', lg: 'size-4.5', xl: 'size-5'
}
const buttonSize = computed(() => BUTTON_CLASSES[dock.size.value])
const iconSize = computed(() => ICON_CLASSES[dock.size.value])

// UChip size variants tie height == font-size (fine for a bare dot, useless for
// "9+"). Override the badge so the count stays small and padded inside the pill.
const dockChipUi = {
  base: 'h-3.5 min-w-3.5 px-1 text-[8px] leading-none font-semibold ring-1'
} as const

// Panel-shortcut defs by id (icons + header.<labelKey> labels, same as the
// header strip) and the ones currently shown in the pill. Panels only render
// on the dashboard route, so their shortcuts follow suit (like Copilot).
const PANEL_DEFS = new Map(PANEL_ACTIONS.map(a => [a.id, a]))
const panelShortcuts = computed(() =>
  onDashboard.value ? DOCK_PANEL_ITEMS.filter(id => dock.isItemVisible(id)) : []
)

function panelLabel(id: DockItemId): string {
  return t(`header.${PANEL_DEFS.get(id)?.labelKey ?? id}`)
}

// The customize menu: item labels reuse the same keys as the button tooltips.
const CORE_ITEMS = ['copilot', 'notifications', 'messages'] as const
const CORE_ICONS: Record<(typeof CORE_ITEMS)[number], string> = {
  copilot: 'i-lucide-sparkles',
  notifications: 'i-lucide-bell',
  messages: 'i-lucide-message-circle'
}
const CORE_LABEL_KEYS: Record<(typeof CORE_ITEMS)[number], string> = {
  copilot: 'header.copilot',
  notifications: 'community.notifications.title',
  messages: 'account.messages.title'
}

function itemCheckbox(id: DockItemId, label: string, icon: string | undefined): ContextMenuItem {
  return {
    type: 'checkbox' as const,
    label,
    icon,
    checked: dock.isItemVisible(id),
    disabled: dock.isItemVisible(id) && dock.visibleItems.value.length === 1,
    onSelect: () => dock.toggleItem(id)
  }
}

const menuItems = computed<ContextMenuItem[][]>(() => [
  CORE_ITEMS.map((id) => itemCheckbox(id, t(CORE_LABEL_KEYS[id]), CORE_ICONS[id])),
  [
    {
      label: t('dock.panels'),
      icon: 'i-lucide-panel-right',
      children: DOCK_PANEL_ITEMS.map((id) =>
        itemCheckbox(id, panelLabel(id), PANEL_DEFS.get(id)?.icon)
      )
    },
    {
      label: t('dock.size'),
      icon: 'i-lucide-scaling',
      children: DOCK_SIZES.map((s) => ({
        type: 'checkbox' as const,
        label: t(`dock.sizes.${s}`),
        checked: dock.size.value === s,
        onSelect: () => { dock.size.value = s }
      }))
    },
    {
      type: 'checkbox' as const,
      label: t('dock.autoHide'),
      icon: 'i-lucide-eye-off',
      checked: dock.autoHide.value,
      onSelect: () => dock.toggleAutoHide()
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
    :data-collapsed="collapsed ? '' : undefined"
    class="dock-glass fixed z-[35] flex touch-none select-none items-center gap-1 p-1.5"
    :class="[
      dock.dragging.value ? 'cursor-grabbing' : '',
      dock.dragging.value || snapping ? '' : 'transition-[left,bottom] duration-200 ease-out'
    ]"
    :style="{ left: `${dock.dockLeft.value}px`, bottom: `${dockBottom}px` }"
    @pointerenter="onPointerEnter"
    @pointerleave="hovering = false"
    @focusin="focusWithin = true"
    @focusout="onFocusOut"
    @pointerdown="dock.onPointerDown"
    @pointermove="dock.onPointerMove"
    @pointerup="dock.onPointerUp"
    @pointercancel="dock.onPointerUp"
    @contextmenu.prevent="menu.show($event.clientX, $event.clientY)"
  >
    <UChip
      v-if="collapsed"
      :show="puckUnread > 0"
      color="primary"
      inset
      :text="puckUnread > 9 ? '9+' : String(puckUnread)"
      :ui="dockChipUi"
    >
      <button
        type="button"
        data-dock-puck
        class="grid place-items-center rounded-full text-highlighted transition-colors hover:bg-elevated/70 focus:outline-none focus-visible:ring-2 focus-visible:ring-primary/60"
        :class="buttonSize"
        :aria-label="t('dock.expand')"
        @click="dock.wake()"
      >
        <UIcon name="i-lucide-dock" :class="iconSize" />
      </button>
    </UChip>

    <template v-else>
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

      <UTooltip v-for="id in panelShortcuts" :key="id" :text="panelLabel(id)">
        <button
          type="button"
          class="grid place-items-center rounded-full transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-primary/60"
          :class="[buttonSize, isPanelOpen(id)
            ? 'bg-primary text-inverted hover:bg-primary/90'
            : 'text-highlighted hover:bg-elevated/70']"
          :aria-label="panelLabel(id)"
          @click="setPanelOpen(id, !isPanelOpen(id))"
        >
          <UIcon :name="PANEL_DEFS.get(id)!.icon" :class="iconSize" />
        </button>
      </UTooltip>

      <UTooltip v-if="dock.isItemVisible('notifications')" :text="t('community.notifications.title')">
        <UChip
          :show="notifications.unreadCount.value > 0"
          color="primary"
          inset
          :text="notifications.unreadCount.value > 9 ? '9+' : String(notifications.unreadCount.value)"
          :ui="dockChipUi"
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
          inset
          :text="messagesUnread > 9 ? '9+' : String(messagesUnread)"
          :ui="dockChipUi"
        >
          <button
            type="button"
            class="grid place-items-center rounded-full transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-primary/60"
            :class="[buttonSize, messagesOpen
              ? 'bg-primary text-inverted hover:bg-primary/90'
              : 'text-highlighted hover:bg-elevated/70']"
            :aria-label="t('account.messages.title')"
            @click="toggleMessages"
          >
            <UIcon name="i-lucide-message-circle" :class="iconSize" />
          </button>
        </UChip>
      </UTooltip>
    </template>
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

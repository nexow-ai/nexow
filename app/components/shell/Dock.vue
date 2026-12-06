<script setup lang="ts">
import type { ContextMenuItem } from '@nuxt/ui'
import { bootSplashUp } from '~/widgets/bootGate'
import { DOCK_PANEL_ITEMS, DOCK_SIZES, toolbarUnderDock, type DockItemId, type DockSize } from '~/composables/ui-chrome/useDock'
import { reportCanvasChromeBottom } from '~/composables/ui-chrome/useCanvasChromeInset'
import { PANEL_ACTIONS } from '~/composables/ui-chrome/usePanels'
import { preloadPanelChunk } from '~/composables/ui-chrome/panelChunks'
import { useFollowPanelSlide } from '~/composables/ui-chrome/useFollowPanelSlide'
import type { CommunityNotification } from '~/types/profileFeed'
import { notify } from '~/utils/notify'
import { onReputationActivity } from '~/utils/reputationActivity'
import { kwamiVoiceLive, kwamiWakeArmed, toggleKwamiVoice } from '~/kwami/voice/voiceLive'

// The bottom dock: a glassy, draggable pill hosting Copilot (dashboard only),
// Notifications and Messages. Geometry + configuration live in useDock (travel
// range, panel rules, item visibility); this renders the pill, forwards the
// drag pointer events and hosts the right-click customize menu. It sits UNDER
// the side panels: the panel stack (z-[70]) floats above its z-[35], and in
// push mode useDock stops the travel at the open panel strip's left edge. The
// Messages / Notifications cards teleport to <body> at z-[90] so they can slide
// over that strip when the pill is pinned left — never clipped by the panel
// border or the left screen edge.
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
const { notificationsOpen, toggleNotifications, openNotifications } = useNotificationsPopup()
const friends = useCommunityFriends()
const friendTags = useFriendTags()
const dmGroups = useDmGroups()
const notifications = useCommunityNotifications()
const widgetInvites = useWidgetShareInvites()
const reputation = useReputation()
const dock = useDock()
const { dockVisible } = useDockVisibility()
const { edge: toolbarEdge, span: toolbarSpan } = useToolbarPosition()
const { trayVisible: toolbarTrayVisible } = useToolbar()
const { setPanelOpen, isPanelOpen } = usePanelBehavior()
const { haptic } = useHaptics()
const menu = useScopedOverlayContextMenu('dock')
const { kbdsFor } = useShortcutConfig()

// Sit above the fast-action toolbar only when the toolbar is on the window floor AND
// UNDER the pill (same 1.5rem chrome bar as HeaderToolbarDock); side by side on the floor,
// both keep the bottom. Overlap is judged against the UNFOLDED pill (dock.expandedSpan) so
// the dock doesn't hop as it folds into its puck; a toolbar not yet measured counts as
// underneath, so the first frame never puts one on the other.
const DOCK_BOTTOM_GAP = 12
const TOOLBAR_BAR_SIZE = 24
const liftForToolbar = computed(() =>
  toolbarEdge.value === 'bottom'
  && toolbarTrayVisible.value
  && toolbarUnderDock(toolbarSpan.value, dock.expandedSpan.value)
)
// And above the header itself when the theme puts it on the bottom edge (canvas
// only — the app shell has no such bar), unless auto-hide has slid it away.
const { headerBottom } = useChromeLayout()
const { autoHide: headerAutoHide } = useHeaderChrome()
const liftForHeader = computed(() => headerBottom.value && !headerAutoHide.value && route.path === '/')
const dockBottom = computed(() =>
  DOCK_BOTTOM_GAP
  + (liftForToolbar.value ? TOOLBAR_BAR_SIZE : 0)
  + (liftForHeader.value ? TOOLBAR_BAR_SIZE : 0)
)

// Signed-in workspace only — and not switched off from the header's right-click
// menu. Hidden while boot is still pending/hydrating so a splash that fades a
// frame early never reveals a lone dock on a black stage. Popups stay mounted
// either way — they anchor to the pill's spot but don't need it on screen.
const { bootState } = useAppBoot()
const visible = computed(() =>
  auth.isAuthenticated.value && dockVisible.value && bootState.value === 'ready'
)
const onDashboard = computed(() => route.path === '/')
const messagesUnread = computed(() => friends.totalUnread.value + dmGroups.unreadGroupCount.value)

// Likes, comments and follows land while the app just sits open, and each
// moves a badge stat. Re-snapshot shortly after an arrival — one pending
// check at a time, spaced by a cooldown so a like burst costs one snapshot.
const REPUTATION_RECHECK_DELAY = 4_000
const REPUTATION_RECHECK_COOLDOWN = 20_000
// The user's OWN actions (a post, a comment, a like given, a follow, a board, a publish)
// move the stats behind most badges too. They are observed at the Supabase client
// (plugins/reputation-activity.client.ts) and land here. A periodic look while the tab
// is visible catches what no write announces: the local widget count (architect), the
// account's age (pioneer).
const REPUTATION_PERIODIC_MS = 5 * 60_000
let reputationTimer: ReturnType<typeof setTimeout> | null = null
let lastReputationCheck = 0

function scheduleReputationCheck() {
  if (reputationTimer) return
  const wait = Math.max(
    REPUTATION_RECHECK_DELAY,
    lastReputationCheck + REPUTATION_RECHECK_COOLDOWN - Date.now()
  )
  reputationTimer = setTimeout(() => {
    reputationTimer = null
    lastReputationCheck = Date.now()
    void reputation.load()
  }, wait)
}

let stopReputationActivity: (() => void) | null = null
let reputationPeriodic: ReturnType<typeof setInterval> | null = null
function onVisibleForReputation() {
  if (document.visibilityState === 'visible') scheduleReputationCheck()
}
function startReputationLive() {
  stopReputationLive()
  stopReputationActivity = onReputationActivity(() => scheduleReputationCheck())
  reputationPeriodic = setInterval(() => {
    if (document.visibilityState === 'visible') scheduleReputationCheck()
  }, REPUTATION_PERIODIC_MS)
  document.addEventListener('visibilitychange', onVisibleForReputation)
}
function stopReputationLive() {
  stopReputationActivity?.()
  stopReputationActivity = null
  if (reputationPeriodic) clearInterval(reputationPeriodic)
  reputationPeriodic = null
  if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', onVisibleForReputation)
}
onBeforeUnmount(stopReputationLive)

// The boot snapshot must wait for hydration: widgetsBuilt counts the local
// widget library, and reading it mid-hydrate sees an empty store — which once
// baselined a signed-in device at zero and made the next accurate snapshot
// re-announce badges the user already had.
let stopReputationBootWatch: (() => void) | null = null
function loadReputationWhenReady() {
  stopReputationBootWatch?.()
  stopReputationBootWatch = null
  if (bootState.value === 'ready') {
    lastReputationCheck = Date.now()
    void reputation.load()
    return
  }
  stopReputationBootWatch = watch(bootState, (state) => {
    if (state !== 'ready') return
    stopReputationBootWatch?.()
    stopReputationBootWatch = null
    lastReputationCheck = Date.now()
    void reputation.load()
  })
}

// Badge-backing singletons (DM unread + notification inbox) follow auth, not
// any panel: both bubbles show their unread chips on every page, so their
// realtime feeds are wired here — the dock is always mounted (app.vue).
watch(
  () => auth.isAuthenticated.value,
  (authed) => {
    if (!import.meta.client) return
    if (authed) {
      void friends.loadUnread()
      friends.startRealtime()
      void dmGroups.load()
      dmGroups.startRealtime()
      void notifications.load()
      notifications.startRealtime()
      void widgetInvites.loadIncoming()
      widgetInvites.startRealtime()
      // Badge unlocks earned since the last session announce at boot, not
      // only when a reputation surface happens to load (see useReputation).
      loadReputationWhenReady()
      startReputationLive()
    } else {
      stopReputationLive()
      friends.stopRealtime()
      dmGroups.stopRealtime()
      notifications.stopRealtime()
      widgetInvites.stopRealtime()
      messagesOpen.value = false
      notificationsOpen.value = false
      if (reputationTimer) {
        clearTimeout(reputationTimer)
        reputationTimer = null
      }
      stopReputationBootWatch?.()
      stopReputationBootWatch = null
    }
  },
  { immediate: true }
)

// Friend tags are private notes about other people, so they follow the ACCOUNT,
// not the session: switching accounts without a reload must not leave one
// person's "Family" chips hanging off another's friends. The dock is the one
// component always mounted, so the rebind is wired here rather than in any of
// the surfaces that happen to render chips.
watch(
  () => auth.userId.value,
  () => {
    if (!import.meta.client) return
    void friendTags.rebind()
  }
)

// Opt-in OS toasts (hidden-tab only): a rise in DM unread, or a genuinely new
// inbox item. Bulk (re)loads are skipped so a boot with existing unread doesn't
// replay stale items.
const osNotify = useOsNotifications()

// Inbox types that earn an in-app toast; a reply is a comment to the reader.
const ENGAGEMENT_TOAST_TITLES: Partial<Record<CommunityNotification['type'], string>> = {
  follow: 'community.notifications.newFollowerTitle',
  like: 'community.notifications.newLikeTitle',
  comment: 'community.notifications.newCommentTitle',
  reply: 'community.notifications.newCommentTitle',
  install: 'community.notifications.newInstallTitle',
  // A room going live is only worth anything while it lasts.
  room_live: 'community.notifications.roomLiveTitle',
  room_live_soon: 'community.notifications.roomLiveSoonTitle',
  room_mention: 'community.notifications.roomMentionTitle',
  room_reply: 'community.notifications.roomReplyTitle'
}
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
  // In-app counterpart for the visible tab: engagement on your work gets a
  // real toast (mentions stay inbox-only). Likes skip `force` so a like burst
  // collapses into one toast via notify's identical-title throttle.
  const titleKey = ENGAGEMENT_TOAST_TITLES[head.type]
  if (titleKey) {
    notify({
      level: 'success',
      title: t(titleKey),
      description: `${actor} ${t(`community.notifications.actions.${head.type}`)}`,
      force: head.type !== 'like'
    })
  }
  scheduleReputationCheck()
})

// A widget sent privately just landed (heard through the DM that carries its link).
// The toast names who and what, and the whole of it — or its button — opens the
// inbox on that invitation, where it can be added or declined on the spot.
watch(widgetInvites.arrival, (landed) => {
  if (!landed) return
  const invite = widgetInvites.entries.value[landed.shareId]?.invite
  if (!invite) return
  const name = invite.sender?.display_name || invite.sender?.username || t('community.post.unnamed')
  const widget = invite.title || t('community.widgetSharePage.title')
  notify({
    level: 'info',
    source: 'share',
    title: t('community.widgetInvite.toastTitle'),
    description: t('community.widgetInvite.toastBody', { name, widget }),
    // Something to ACT on: it should not vanish before it has been read.
    duration: 12_000,
    force: true,
    onClick: openNotifications,
    actions: [{ label: t('community.widgetInvite.toastAction'), onClick: openNotifications }]
  })
})

// Bell badge: unread notifications plus invitations not looked at yet.
const bellCount = computed(() => notifications.unreadCount.value + widgetInvites.unseenCount.value)

function openCopilot() {
  haptic('tap')
  if (copilotOpen.value) {
    copilotOpen.value = false
    return
  }
  copilotTab.value = 'chat'
  copilotOpen.value = true
}

// The dock is the app's primary touch furniture — on a phone it's often the only
// chrome on screen — so every one of its buttons confirms the hit. The wrappers
// exist because the toggles themselves are shared composable state used from
// keyboard shortcuts too, where a buzz would be wrong.
function tapNotifications() {
  haptic('tap')
  toggleNotifications()
}

function tapMessages() {
  haptic('tap')
  toggleMessages()
}

function tapPanel(id: DockItemId) {
  haptic('tap')
  setPanelOpen(id, !isPanelOpen(id))
}

// The pill is width-driven so folding can animate: the container gets an
// explicit width (the row's natural size, or the puck's) and the row inside
// keeps its own, so it clips away instead of reflowing. Measuring the ROW —
// not the container, whose width we now dictate — is what keeps that honest,
// and it stays correct while folded, so an item toggled from the menu still
// lands the right unfolded width. Plain refs — useTemplateRef breaks
// mountSuspended.
const dockEl = ref<HTMLElement | null>(null)
const rowEl = ref<HTMLElement | null>(null)
// Docked against the panels (push mode reserves their width): ride a panel's slide
// rather than gliding after it on the main thread (see useFollowPanelSlide).
useFollowPanelSlide(dockEl, () => !dock.dragging.value)
// The pill's own chrome around the row: p-1.5 both sides plus the 1px border
// (border-box, so it counts).
const PILL_CHROME = 14
// The explicit size only goes on once the row has been measured, so the first
// paint can't clip itself against the pre-measure guess.
const measured = ref(false)
const rowHeight = ref(0)
let widthObserver: ResizeObserver | null = null
watch(rowEl, (el) => {
  widthObserver?.disconnect()
  widthObserver = null
  if (!el) return
  const measure = () => {
    if (!el.offsetWidth) return
    dock.dockWidth.value = el.offsetWidth + PILL_CHROME
    rowHeight.value = el.offsetHeight
    measured.value = true
  }
  if (typeof ResizeObserver !== 'undefined') {
    widthObserver = new ResizeObserver(measure)
    widthObserver.observe(el)
    // Under the boot splash the document is still being built and the offsetWidth read
    // forces a style and layout pass over all of it (106ms in a cold-boot trace); the
    // observer's first notification, right after the next layout, measures for free.
    // After the boot the tree is clean and the read is cheap — take it at once.
    if (bootSplashUp()) return
  }
  measure()
})
onBeforeUnmount(() => widthObserver?.disconnect())

// ---- auto-hide ------------------------------------------------------------

const hovering = ref(false)
const focusWithin = ref(false)
const collapsed = computed(() => dock.collapsed.value)
// Height is explicit for the same reason width is — and folded it equals the
// width, which is what makes the puck a true circle at every size (at xs the
// drag grip is taller than the buttons, so a content-driven height would fold
// into an oval).
const renderedHeight = computed(() =>
  collapsed.value ? dock.renderedWidth.value : rowHeight.value + PILL_CHROME
)

// Reserve the EXPANDED pill so a fullscreen widget does not grow when the
// dock auto-hides into the puck. +GAP keeps the overlay's rounded edge from
// kissing the glass. The toolbar's window-floor band is already inside
// dockBottom when the tray is down there.
const OVERLAY_GAP = 12
const FALLBACK_PILL_H: Record<DockSize, number> = {
  xs: 42, sm: 50, md: 58, lg: 62, xl: 70
}
const expandedPillH = computed(() =>
  rowHeight.value > 0 ? rowHeight.value + PILL_CHROME : FALLBACK_PILL_H[dock.size.value]
)
watchEffect(() => {
  if (!visible.value) {
    reportCanvasChromeBottom(
      toolbarEdge.value === 'bottom' && toolbarTrayVisible.value
        ? TOOLBAR_BAR_SIZE + OVERLAY_GAP
        : 0
    )
    return
  }
  reportCanvasChromeBottom(dockBottom.value + expandedPillH.value + OVERLAY_GAP)
})
onBeforeUnmount(() => reportCanvasChromeBottom(0))

const keepOpen = computed(() =>
  hovering.value || focusWithin.value || dock.dragging.value
  || messagesOpen.value || notificationsOpen.value || menu.open.value
)
watch(keepOpen, (on) => dock.hold(on), { immediate: true })
// Anything that unfolds the pill from outside (account switch, the pref flip)
// still owes it a countdown, so it doesn't stay open forever.
watch(collapsed, (folded) => {
  if (!folded && !keepOpen.value) dock.armIdle()
})
onBeforeUnmount(() => dock.cancelIdle())

// Fold / unfold animation. `left` is a linear function of the width (the pill
// hangs off its travel fraction), so transitioning both with the same curve
// holds the anchored edge — and the puck pinned to it — perfectly still while
// the glass closes onto it. The row and the puck cross-fade: whichever is
// arriving waits out the leaver's fade before it starts.
// Opening decelerates — the pill rushes out and settles; closing runs the
// standard ease-in-out so the glass eases shut instead of snapping.
const morph = computed(() => collapsed.value
  ? 'transition-[left,bottom,width,height] duration-[280ms] ease-[cubic-bezier(0.4,0,0.2,1)] motion-reduce:transition-none'
  : 'transition-[left,bottom,width,height] duration-[320ms] ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none')

// Arriving unfolds it; the hold only keeps the countdown at bay. Touch has no
// hover to leave, so a tap wakes it without ever holding.
function onPointerEnter(e: PointerEvent) {
  if (e.pointerType !== 'touch') hovering.value = true
  dock.wake()
}

function onFocusIn() {
  focusWithin.value = true
  dock.wake()
}

function onFocusOut(e: FocusEvent) {
  const next = e.relatedTarget
  if (next instanceof Node && dockEl.value?.contains(next)) return
  focusWithin.value = false
}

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
// The folded puck wears the Nexow mark (favicon, light/dark), sized to fill it:
// the mark is a thin diagonal needle in a portrait canvas, so its tips reach
// ~1.175× the box's half-width — these land them at ~80% of the puck's radius,
// a tight ring rather than a logo adrift in glass. (A lucide-sized box also
// renders the needle as a faint smudge.)
const MARK_CLASSES: Record<DockSize, string> = {
  xs: 'size-6', sm: 'size-7.5', md: 'size-9', lg: 'size-9.5', xl: 'size-11'
}
const buttonSize = computed(() => BUTTON_CLASSES[dock.size.value])
const iconSize = computed(() => ICON_CLASSES[dock.size.value])
const markSize = computed(() => MARK_CLASSES[dock.size.value])

// UChip size variants tie height == font-size (fine for a bare dot, useless for
// "9+"). Override the badge so the count stays small and padded inside the pill.
// pointer-events-none: the count disc sits over the button's corner (`inset`), and a
// tap that landed on it hit the chip's span instead of the button — the bell or the
// messages button "sometimes" did nothing, exactly when there was something to read.
const dockChipUi = {
  base: 'pointer-events-none h-3.5 min-w-3.5 px-1 text-[8px] leading-none font-semibold ring-1'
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
const CORE_ITEMS = ['copilot', 'kwami', 'notifications', 'messages'] as const
const CORE_ICONS: Record<(typeof CORE_ITEMS)[number], string> = {
  copilot: 'i-lucide-sparkles',
  kwami: 'i-lucide-audio-lines',
  notifications: 'i-lucide-bell',
  messages: 'i-lucide-message-circle'
}
const CORE_LABEL_KEYS: Record<(typeof CORE_ITEMS)[number], string> = {
  copilot: 'header.copilot',
  kwami: 'kwami.voice.dock.start',
  notifications: 'community.notifications.title',
  messages: 'account.messages.title'
}

// Kwami's mic: the ONE tap that starts a hands-free session (everything after it is
// spoken). Reads the leaf flag; the voice stack loads on the first tap.
function tapKwami() {
  void toggleKwamiVoice()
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
      label: t('dock.minimize'),
      icon: 'i-lucide-minimize-2',
      checked: collapsed.value,
      onSelect: () => dock.toggleMinimized()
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
    data-tour="dock"
    :data-collapsed="collapsed ? '' : undefined"
    class="dock-glass fixed z-[35] flex touch-none select-none items-center justify-end overflow-hidden p-1.5"
    :class="dock.dragging.value ? 'cursor-grabbing' : morph"
    :style="{
      left: `${dock.dockLeft.value}px`,
      bottom: `${dockBottom}px`,
      width: measured ? `${dock.renderedWidth.value}px` : undefined,
      height: measured ? `${renderedHeight}px` : undefined
    }"
    @pointerenter="onPointerEnter"
    @pointerleave="hovering = false"
    @focusin="onFocusIn"
    @focusout="onFocusOut"
    @pointerdown="dock.onPointerDown"
    @pointermove="dock.onPointerMove"
    @pointerup="dock.onPointerUp"
    @pointercancel="dock.onPointerUp"
    @contextmenu.prevent="menu.show($event.clientX, $event.clientY)"
  >
    <!-- Folded: just the puck, pinned to the anchored edge so it stays put while
         the glass closes onto it, and out of the flow so it never widens the
         pill. Deliberately badge-free — the whole point of the fold is a quiet
         corner, so unread counts wait until it unfolds. Its own fade-in delay
         (220ms) is deliberately close to the container's 280ms collapse — any
         earlier and the mark shows up while the pill is still an elongated
         shape mid-morph, which reads as an off-center icon in a circle that
         hasn't actually formed yet. -->
    <button
      type="button"
      data-dock-puck
      class="absolute right-[3px] top-1/2 grid -translate-y-1/2 place-items-center rounded-full text-highlighted transition-[opacity,background-color] hover:bg-elevated/70 focus:outline-none focus-visible:ring-2 focus-visible:ring-primary/60 motion-reduce:transition-none"
      :class="[buttonSize, collapsed
        ? 'opacity-100 delay-[220ms] duration-100'
        : 'pointer-events-none opacity-0 duration-100']"
      :inert="!collapsed || undefined"
      :aria-label="t('dock.expand')"
      @click="dock.wake()"
    >
      <!-- Optical, not geometric: tuned by eye inside this tight ring. Half a
           pixel right — the earlier 1.5px-left nudge overshot and sat it
           off-center — and vertically as the PNG centers it (the old 1px drop
           sat it low). -->
      <UiNexowMarkIcon :size-class="markSize" class="translate-x-[0.5px]" />
    </button>

    <!-- The row keeps its natural width (shrink-0) and hangs off the pill's
         right edge, so folding clips it away instead of squashing it. -->
    <div
      ref="rowEl"
      class="flex shrink-0 items-center gap-1 transition-opacity motion-reduce:transition-none"
      :class="collapsed
        ? 'pointer-events-none opacity-0 duration-100'
        : 'opacity-100 delay-100 duration-200'"
      :inert="collapsed || undefined"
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

      <UTooltip v-if="onDashboard && dock.isItemVisible('copilot')" :text="t('header.copilot')" :kbds="kbdsFor('toggle-copilot')">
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

      <UTooltip v-if="onDashboard && dock.isItemVisible('kwami')" :text="kwamiVoiceLive ? t('kwami.voice.dock.end') : kwamiWakeArmed ? t('kwami.voice.wake.armed') : t('kwami.voice.dock.start')">
        <button
          type="button"
          class="relative grid place-items-center rounded-full transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-primary/60"
          :class="[buttonSize, kwamiVoiceLive
            ? 'bg-primary text-inverted hover:bg-primary/90'
            : 'text-highlighted hover:bg-elevated/70']"
          :aria-label="kwamiVoiceLive ? t('kwami.voice.dock.end') : t('kwami.voice.dock.start')"
          :aria-pressed="kwamiVoiceLive"
          @click="tapKwami"
        >
          <span v-if="kwamiVoiceLive" class="dock-kwami-live pointer-events-none absolute inset-0 rounded-full" aria-hidden="true" />
          <!-- Listening for "Hey Nexow": a dot, so an armed microphone is never invisible. -->
          <span v-else-if="kwamiWakeArmed" class="pointer-events-none absolute right-0.5 top-0.5 size-1.5 rounded-full bg-primary ring-2 ring-default" aria-hidden="true" />
          <UIcon name="i-lucide-audio-lines" :class="iconSize" />
        </button>
      </UTooltip>

      <UTooltip v-for="id in panelShortcuts" :key="id" :text="panelLabel(id)" :kbds="kbdsFor(`toggle-${id}`)">
        <button
          type="button"
          class="grid place-items-center rounded-full transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-primary/60"
          :class="[buttonSize, isPanelOpen(id)
            ? 'bg-primary text-inverted hover:bg-primary/90'
            : 'text-highlighted hover:bg-elevated/70']"
          :aria-label="panelLabel(id)"
          @pointerenter="preloadPanelChunk(id)"
          @focusin="preloadPanelChunk(id)"
          @click="tapPanel(id)"
        >
          <UIcon :name="PANEL_DEFS.get(id)!.icon" :class="iconSize" />
        </button>
      </UTooltip>

      <UTooltip v-if="dock.isItemVisible('notifications')" :text="t('community.notifications.title')">
        <UChip
          :show="bellCount > 0"
          color="primary"
          inset
          :text="bellCount > 9 ? '9+' : String(bellCount)"
          :ui="dockChipUi"
        >
          <button
            type="button"
            class="grid place-items-center rounded-full transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-primary/60"
            :class="[buttonSize, notificationsOpen
              ? 'bg-primary text-inverted hover:bg-primary/90'
              : 'text-highlighted hover:bg-elevated/70']"
            :aria-label="t('community.notifications.title')"
            @click="tapNotifications"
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
            @click="tapMessages"
          >
            <UIcon name="i-lucide-message-circle" :class="iconSize" />
          </button>
        </UChip>
      </UTooltip>
    </div>
  </div>

  <UiContextMenu
    :open="menu.open"
    :x="menu.x"
    :y="menu.y"
    :items="menuItems"
    :header="{ icon: 'i-lucide-dock', title: t('dock.title'), description: t('dock.description') }"
    @close="menu.close()"
  />

  <ShellMessagesPopup />
  <ShellNotificationsPopup />
  <CommunityForwardPostModal />
</template>

<style scoped>
.dock-kwami-live {
  box-shadow: 0 0 0 0 color-mix(in oklab, var(--ui-primary) 55%, transparent);
  animation: dock-kwami-pulse 1.8s ease-out infinite;
}
@keyframes dock-kwami-pulse {
  0% { box-shadow: 0 0 0 0 color-mix(in oklab, var(--ui-primary) 55%, transparent); }
  100% { box-shadow: 0 0 0 9px transparent; }
}
@media (prefers-reduced-motion: reduce) {
  .dock-kwami-live { animation: none; }
}
</style>

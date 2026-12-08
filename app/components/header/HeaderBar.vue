<script setup lang="ts">
import type { ContextMenuItem } from '@nuxt/ui'

// The header composes the brand, screen tabs and the sidebar panel toggles. The
// configurable fast-action toolbar no longer hangs under the bar — it lives in a
// free-floating dock (HeaderToolbarDock, mounted in AppWorkspace) that rides the
// canvas perimeter. This root wires the responsive measurement layer
// (useHeaderResponsive) and keeps the auto-hide behaviour + its context menu.
const { clearWidgets, activeDashboard } = useDashboards()
const { t } = useI18n({ useScope: 'global' })
// The canvas header's Pages menu (the app shell's navigation).
const pagesOpen = ref(false)

// Responsive chrome: `compact` tightens the header padding/gaps, brandMode
// downgrades the wordmark to the square icon (view only), and the ResizeObserver
// is attached to the <header> root.
const { compact, brandMode, registerHeaderEl, reportChromeEls, lock, unlock } = useHeaderResponsive()

// On phones the workspace rail is hidden, so the brand logo doubles as the
// workspace switcher: tapping it opens a popover listing the workspaces. That
// stays true in `account` brand mode — the rail has no other entry point on a
// phone, and the account panel is one tap away on the right.
const { isPhone } = usePanelBehavior()
const workspacesOpen = ref(false)

// `account` brand mode (Supporter/Sponsor): the corner shows your avatar and
// opens the on-device account switcher. brandMode is already entitlement-gated
// upstream, so reaching 'account' here means the plan allows it — we only still
// need a signed-in user to have an avatar to show.
const auth = useAuth()
const accounts = useAccounts()
const accountBrand = computed(() => brandMode.value === 'account' && auth.isAuthenticated.value)
// Hover switcher used to live on the header Account panel button; it now
// opens from the brand (wordmark / mark / avatar) when other accounts are
// parked on this device. Account-avatar mode still click-opens even alone.
const showAccountHover = computed(() =>
  auth.isAuthenticated.value && accounts.hasOtherAccounts.value && brandMode.value !== 'none'
)
const accountSwitchOpen = ref(false)
watch(accountSwitchOpen, (open) => { open ? lock() : unlock() })
const accountAvatarUrl = computed(() => auth.profile.value?.avatar_url ?? undefined)
const accountName = computed(() =>
  auth.profile.value?.display_name
  || (auth.profile.value?.username ? `@${auth.profile.value.username}` : null)
  || auth.email.value
  || t('header.account')
)

const headerEl = ref<HTMLElement | null>(null)
const brandEl = ref<HTMLElement | null>(null)
let disposeObserver: (() => void) | null = null

// Re-report the brand element as it mounts/unmounts (logo pref changes swap it),
// so the composable measures the live wordmark width for the logo-collapse savings.
watch(brandEl, el => reportChromeEls({ brand: el }))

// ---- Header visibility (auto-hide) -----------------------------------------
// Right-clicking the header (outside the toolbar/tabs, which own their own menus)
// opens a menu to toggle auto-hide. The bar is an absolute glass overlay: in
// auto-hide mode it slides out of view and peeks back over the canvas (no reflow)
// when the cursor reaches the top edge. An in-flow spacer reserves its height, so
// toggling the mode grows/shrinks the dashboard smoothly.
const { autoHide, toggleAutoHide, reportShown } = useHeaderChrome()
const { railOpen, railAutoHide, toggleAutoHide: toggleRailAutoHide, railWidth } = useWorkspaceRail()
const { inRail: panelButtonsInRail } = usePanelButtonsPlacement()
// The brand column is as wide as the rail below it (see the template). That width
// is the rail's own measurement now — its squares grow to fit a workspace name —
// so the column follows it while the rail is docked, and falls back to the bare
// chrome square when the rail is hidden or floating over the canvas.
// Only when the brand sits over the rail, though: a mirrored header or a right-hand
// rail (theme layout) can put the two on opposite edges.
const { headerBottom, headerRtl, railRight, headerMenuSide } = useChromeLayout()
const brandColumnW = computed(() =>
  railOpen.value && !railAutoHide.value && headerRtl.value === railRight.value ? `${railWidth.value}px` : undefined
)
// Search and Pages can be hidden from the panel buttons' right-click menu; they
// share its hidden map (ids 'search' / 'pages', never panel ids).
const { isVisible: buttonVisible } = usePanels()
const { trayVisible, toggleTray } = useToolbar()
const { dockVisible, toggleDockVisible } = useDockVisibility()
const { active: fullscreen, toggle: toggleFullscreen } = useFullscreen()
const { kbdsFor } = useShortcutConfig()
const finderOpen = useWidgetFinderOpen()
const showPanelLabels = usePersistedBooleanState('nexow-panel-button-labels', false)

const {
  open: headerMenuOpen,
  x: headerMenuX,
  y: headerMenuY,
  show: showHeaderMenu,
  close: closeHeaderMenu
} = useScopedOverlayContextMenu('header')

const headerMenuItems = computed<ContextMenuItem[][]>(() => [
  [
    {
      label: t('header.autohideHeader'),
      icon: 'i-lucide-panel-top-dashed',
      type: 'checkbox' as const,
      checked: autoHide.value,
      kbds: kbdsFor('toggle-header-autohide'),
      onSelect: () => toggleAutoHide()
    },
    {
      label: t('header.autohideWorkspace'),
      icon: 'i-lucide-panel-left-dashed',
      type: 'checkbox' as const,
      checked: railAutoHide.value,
      kbds: kbdsFor('toggle-workspace-autohide'),
      onSelect: () => toggleRailAutoHide()
    },
    {
      label: t('header.showToolbar'),
      icon: 'i-lucide-sliders-horizontal',
      type: 'checkbox' as const,
      checked: trayVisible.value,
      kbds: kbdsFor('toggle-toolbar'),
      onSelect: () => toggleTray()
    },
    {
      label: t('header.showDock'),
      icon: 'i-lucide-dock',
      type: 'checkbox' as const,
      checked: dockVisible.value,
      onSelect: () => toggleDockVisible()
    },
    {
      label: t('header.panelButtons.showLabels'),
      icon: 'i-lucide-text',
      type: 'checkbox' as const,
      checked: showPanelLabels.value,
      onSelect: () => { showPanelLabels.value = !showPanelLabels.value }
    },
    {
      label: t('header.fullscreen'),
      icon: 'i-lucide-maximize',
      type: 'checkbox' as const,
      checked: fullscreen.value,
      kbds: [...FULLSCREEN_KBDS],
      onSelect: () => { void toggleFullscreen() }
    }
  ]
])

function onHeaderContextMenu(e: MouseEvent) {
  showHeaderMenu(e.clientX, e.clientY)
}

// Reveal-on-hover: a hidden bar is off-screen, so a top-edge trigger strip (a real
// element above the canvas iframes) catches the cursor and slides the bar in;
// leaving the bar slides it back. A short close delay avoids flicker when the
// pointer crosses between the strip and the bar.
const revealed = ref(false)
let hideTimer: ReturnType<typeof setTimeout> | null = null

function revealHeader() {
  if (hideTimer) { clearTimeout(hideTimer); hideTimer = null }
  revealed.value = true
}
function scheduleHideHeader() {
  if (hideTimer) clearTimeout(hideTimer)
  hideTimer = setTimeout(() => { revealed.value = false; hideTimer = null }, 150)
}

// Keep the bar shown while its own menu is open so the toggle stays clickable —
// and while a widget is being dragged, since the screen tabs are its drop targets
// and a captured pointer never fires the hover that would reveal them.
const { dragging: teleportDragging } = useWidgetTeleport()
const headerVisible = computed(
  () => !autoHide.value || revealed.value || headerMenuOpen.value || !!teleportDragging.value
)
// The accent rule is not part of this bar — it is an overlay that measures the
// chrome. Tell it when the bar has actually left so the stroke does not stay.
watch(headerVisible, (v) => reportShown(v), { immediate: true })

onMounted(() => {
  reportChromeEls({ brand: brandEl.value })
  if (headerEl.value) disposeObserver = registerHeaderEl(headerEl.value)
})

onBeforeUnmount(() => {
  if (hideTimer) clearTimeout(hideTimer)
  disposeObserver?.()
  if (accountSwitchOpen.value) unlock()
})

// Clean-dashboard confirmation (the toolbar's clear action is destructive).
const confirmClearOpen = ref(false)
async function confirmClear() {
  await clearWidgets()
}
</script>

<template>
  <!-- In-flow spacer reserving the bar's height. Collapsing it on the auto-hide
       toggle is what grows/shrinks the dashboard smoothly; the bar itself is an
       absolute overlay, so revealing it on hover never reflows the canvas. -->
  <div
    class="shrink-0 transition-[height] duration-200 ease-out"
    :class="autoHide ? 'h-0' : 'h-(--nexow-chrome-bar-size)'"
  />

  <!-- data-tour: the tip demos point here (app/tips/demos.ts). -->
  <header
    ref="headerEl"
    data-tour="header"
    class="chrome-header absolute inset-x-0 z-50 h-(--nexow-chrome-bar-size) shrink-0 transition-[translate,transform,padding] duration-200 ease-out"
    :class="[headerBottom ? 'bottom-0' : 'top-0', headerVisible ? 'translate-y-0' : headerBottom ? 'translate-y-full' : '-translate-y-full']"
    @contextmenu.prevent.stop="onHeaderContextMenu"
    @mouseenter="revealHeader"
    @mouseleave="scheduleHideHeader"
  >
    <!-- Header bar surface — paints above the toolbar tray so a tucked tray never
         bleeds through, even when this layer is translucent. -->
    <div
      class="relative z-10 flex h-full w-full items-center bg-default/80 backdrop-blur"
      :class="headerRtl ? ['flex-row-reverse', compact ? 'pl-1' : 'pl-1.5'] : compact ? 'pr-1' : 'pr-1.5'"
    >
      <!-- 1. Brand — full wordmark / square icon / hidden. `brandMode` follows the
           Appearance pref but downgrades full→icon while the header is compact.
           It sits in a leading column exactly as wide as the rail (and holds the
           column even when there's no logo), so the tab strip starts on the rail's
           edge: the accent rule then climbs straight out of the rail into the first
           tab instead of jogging a few pixels sideways to reach it. The full wordmark
           is wider than the column and simply takes the room it needs. -->
      <div
        ref="brandEl"
        class="flex h-full shrink-0 items-center justify-center transition-opacity duration-200 ease-out"
        :class="brandMode === 'full' ? 'px-1.5' : 'w-(--nexow-chrome-bar-size)'"
        :style="brandMode === 'full' ? undefined : { width: brandColumnW }"
      >
        <!-- Phone: the logo is the workspace switcher (the rail is hidden). It always
             shows at least the mark icon so there's a tap target even if the logo
             pref is otherwise hidden. -->
        <UPopover
          v-if="isPhone"
          v-model:open="workspacesOpen"
          :content="{ side: headerMenuSide, align: 'start' }"
        >
          <!-- data-tour="rail": on phones the rail is gone and THIS is the workspace
               switcher, so the onboarding tour's rail stop points here instead. The
               two are mutually exclusive (v-if isPhone), so one selector is right on
               both layouts — see app/onboarding/script.ts. -->
          <button
            type="button"
            data-tour="rail"
            class="flex h-full w-full items-center justify-center rounded-md transition-colors hover:bg-elevated"
            :class="workspacesOpen ? 'bg-elevated' : ''"
            :aria-label="t('workspaces.switch')"
          >
            <UColorModeImage
              v-if="brandMode === 'full'"
              light="/logo-black.png"
              dark="/logo-white.png"
              alt="Nexow"
              class="h-5 w-auto"
              @load="reportChromeEls({})"
            />
            <UAvatar
              v-else-if="accountBrand"
              :src="accountAvatarUrl"
              :alt="accountName"
              size="2xs"
            />
            <UiNexowMarkIcon v-else size="md" />
          </button>

          <template #content>
            <WorkspaceMenu @select="workspacesOpen = false" />
          </template>
        </UPopover>

        <!-- Brand account switcher: avatar mode click-opens; hover-opens when
             other accounts live on this device (moved off the Account panel
             button). Signed out / logo hidden / unentitled falls through. -->
        <UPopover
          v-else-if="accountBrand || showAccountHover"
          v-model:open="accountSwitchOpen"
          :mode="showAccountHover ? 'hover' : 'click'"
          :enable-touch="showAccountHover"
          :open-delay="200"
          :close-delay="200"
          :content="{ side: headerMenuSide, align: 'start', sideOffset: 2, collisionPadding: 0 }"
        >
          <button
            type="button"
            class="flex h-full w-full items-center justify-center rounded-md transition-colors hover:bg-elevated"
            :class="accountSwitchOpen ? 'bg-elevated' : ''"
            :aria-label="t('account.switcher.openSwitcher', { name: accountName })"
          >
            <UAvatar
              v-if="accountBrand"
              :src="accountAvatarUrl"
              :alt="accountName"
              size="2xs"
            />
            <UColorModeImage
              v-else-if="brandMode === 'full'"
              light="/logo-black.png"
              dark="/logo-white.png"
              alt="Nexow"
              class="h-5 w-auto"
              @load="reportChromeEls({})"
            />
            <UiNexowMarkIcon v-else size="md" />
          </button>

          <template #content>
            <div class="w-56 p-2">
              <AccountSwitcher />
            </div>
          </template>
        </UPopover>

        <template v-else>
          <UColorModeImage
            v-if="brandMode === 'full'"
            light="/logo-black.png"
            dark="/logo-white.png"
            alt="Nexow"
            class="h-5 w-auto"
            @load="reportChromeEls({})"
          />
          <UiNexowMarkIcon
            v-else-if="brandMode === 'short' || brandMode === 'account'"
            size="md"
          />
        </template>
      </div>

      <!-- 2. Screen tabs — `self-stretch` runs the tab row the full height of the
           bar, so the active tab's foot lands on the accent rule and the rule can
           break around it rather than box it. -->
      <div data-tour="screen-tabs" class="flex min-w-0 flex-1 items-stretch self-stretch">
        <HeaderScreenTabs />
      </div>

      <HeaderNetworkChip />

      <UTooltip v-if="buttonVisible('search')" :text="t('header.findWidget')" :kbds="['meta', 'K']">
        <UButton icon="i-lucide-search" color="neutral" variant="ghost" size="sm" class="shrink-0" :aria-label="t('header.findWidget')" @click="finderOpen = true" />
      </UTooltip>

      <!-- The way out of the canvas into the app shell: every panel as a page
           (/copilot, /settings…), listed by the same navigation the shell shows. -->
      <UPopover v-if="buttonVisible('pages')" v-model:open="pagesOpen" :content="{ side: headerMenuSide, align: 'end' }">
        <UTooltip :text="t('header.pages')">
          <UButton
            icon="i-lucide-app-window"
            color="neutral"
            variant="ghost"
            size="sm"
            class="shrink-0"
            :aria-label="t('header.pages')"
            data-header-pages
          />
        </UTooltip>
        <template #content>
          <div class="flex w-56 flex-col p-1.5">
            <ShellNav mode="list" @select="pagesOpen = false" />
          </div>
        </template>
      </UPopover>

      <!-- 3. Sidebar panel toggles. The header has no `gap` (it would push the tab
           strip off the rail's edge), so the trailing group spaces itself. -->
      <HeaderPanels
        v-if="!panelButtonsInRail"
        data-tour="panel-strip"
        :class="headerRtl ? (compact ? 'mr-1.5' : 'mr-3') : (compact ? 'ml-1.5' : 'ml-3')"
      />
    </div>

    <!-- Header right-click menu (header + workspace auto-hide toggles) -->
    <UiContextMenu
      :open="headerMenuOpen"
      :x="headerMenuX"
      :y="headerMenuY"
      :items="headerMenuItems"
      @close="closeHeaderMenu"
    />

    <!-- Confirm before clearing the active screen. -->
    <UiConfirmModal
      :open="confirmClearOpen"
      :title="$t('widget.cleanDashboardConfirm')"
      :description="activeDashboard
        ? $t('widget.cleanDashboardDescription', { count: activeDashboard.widgets.length, name: activeDashboard.name })
        : ''"
      :confirm-label="$t('widget.removeAll')"
      @update:open="(v) => { if (!v) confirmClearOpen = false }"
      @confirm="confirmClear"
    />
  </header>

  <!-- Edge trigger: in auto-hide mode, reveals the bar when the cursor reaches
       the app column's edge the bar lives on (top, or bottom per the theme).
       Sits above the canvas iframes (which would otherwise swallow pointer moves)
       but below the header. -->
  <div
    v-if="autoHide"
    class="absolute inset-x-0 z-40 h-3"
    :class="headerBottom ? 'bottom-0' : 'top-0'"
    @mouseenter="revealHeader"
    @mouseleave="scheduleHideHeader"
    @pointerenter="revealHeader"
  />
</template>

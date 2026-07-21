<script setup lang="ts">
import type { ContextMenuItem } from '@nuxt/ui'

// The header composes the brand, screen tabs and the sidebar panel toggles; the
// configurable toolbar hangs under the bar as a rounded tray (see the tray block
// below). The toolbar and panel groups own their own logic (see HeaderToolbar /
// HeaderPanels); this root wires the responsive measurement layer
// (useHeaderResponsive) and keeps the auto-hide behaviour + its context menu.
const { clearWidgets, activeDashboard } = useDashboards()
const { t } = useI18n({ useScope: 'global' })

// Responsive chrome: `compact` tightens the header padding/gaps, brandMode
// downgrades the wordmark to the square icon (view only), and the ResizeObserver
// is attached to the <header> root.
const { compact, brandMode, registerHeaderEl, reportChromeEls } = useHeaderResponsive()

// The hanging toolbar tray — freely draggable anywhere along the bar; it stays
// where it is dropped (useToolbarPosition keeps the fraction of the travel, so
// resizes preserve the relative spot). In overlay mode open panels float over
// the canvas while the header keeps full width, so the tray's right bound
// shifts in by the panels' width to stay over the canvas.
const {
  x: toolbarTrayX,
  dragging: draggingToolbar,
  setRightShift: setToolbarRightShift,
  reportEls: reportToolbarTrayEls,
  onPointerDown: onToolbarTrayPointerDown,
  onPointerMove: onToolbarTrayPointerMove,
  onPointerUp: onToolbarTrayPointerUp
} = useToolbarPosition()
const { overlayActive, openPanelsWidth } = usePanelBehavior()

watchEffect(() => {
  setToolbarRightShift(overlayActive.value ? openPanelsWidth.value : 0)
})

// Until the first client measure resolves an x, anchor at the trailing edge —
// byte-identical to the SSR markup (pos defaults to 1 = docked right).
const toolbarTrayStyle = computed(() =>
  toolbarTrayX.value == null ? { right: '6px' } : { left: `${toolbarTrayX.value}px` }
)

const toolbarTrayEl = ref<HTMLElement | null>(null)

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
const { autoHide, toggleAutoHide } = useHeaderChrome()
const { railAutoHide, toggleAutoHide: toggleRailAutoHide } = useWorkspaceRail()
const { trayVisible, toggleTray } = useToolbar()
const { active: fullscreen, toggle: toggleFullscreen } = useFullscreen()
const { kbdsFor } = useShortcutConfig()
const showPanelLabels = usePersistedBooleanState('nexow-panel-button-labels', true)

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

// Keep the bar shown while its own menu is open so the toggle stays clickable.
const headerVisible = computed(
  () => !autoHide.value || revealed.value || headerMenuOpen.value
)

onMounted(() => {
  reportChromeEls({ brand: brandEl.value })
  if (headerEl.value) disposeObserver = registerHeaderEl(headerEl.value)
  reportToolbarTrayEls({ header: headerEl.value, tray: toolbarTrayEl.value })
})

onBeforeUnmount(() => {
  if (hideTimer) clearTimeout(hideTimer)
  disposeObserver?.()
})

// Clean-dashboard confirmation (the toolbar's clear action is destructive).
const confirmClearOpen = ref(false)
function confirmClear() {
  clearWidgets()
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

  <header
    ref="headerEl"
    class="chrome-header absolute inset-x-0 top-0 z-50 h-(--nexow-chrome-bar-size) shrink-0 transition-[translate,transform,padding] duration-200 ease-out"
    :class="[
      // 200%: the hanging toolbar tray is exactly one bar-height tall, so the
      // hidden bar must climb two bar-heights to take the tray with it.
      headerVisible ? 'translate-y-0' : '-translate-y-[200%]'
    ]"
    @contextmenu.prevent.stop="onHeaderContextMenu"
    @mouseenter="revealHeader"
    @mouseleave="scheduleHideHeader"
  >
    <!-- Header bar surface — paints above the toolbar tray so a tucked tray never
         bleeds through, even when this layer is translucent. -->
    <div
      class="relative z-10 flex h-full w-full items-center bg-default/80 backdrop-blur"
      :class="compact ? 'pr-1' : 'pr-1.5'"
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
      >
        <UColorModeImage
          v-if="brandMode === 'full'"
          light="/logo-black.png"
          dark="/logo-white.png"
          alt="Nexow"
          class="h-5 w-auto"
          @load="reportChromeEls({})"
        />
        <UiNexowMarkIcon
          v-else-if="brandMode === 'short'"
          size="md"
        />
      </div>

      <!-- 2. Screen tabs — `self-stretch` runs the tab row the full height of the
           bar, so the active tab's foot lands on the accent rule and the rule can
           break around it rather than box it. -->
      <div class="flex min-w-0 flex-1 items-stretch self-stretch">
        <HeaderScreenTabs />
      </div>

      <!-- 3. Sidebar panel toggles. The header has no `gap` (it would push the tab
           strip off the rail's edge), so the trailing group spaces itself. -->
      <HeaderPanels :class="compact ? 'ml-1.5' : 'ml-3'" />
    </div>

    <!-- Toolbar clip slot — behind the bar, clipped at the viewport top so a
         hidden tray is fully off-screen (not merely behind a glass header). -->
    <div
      class="pointer-events-none absolute inset-x-0 top-0 z-0 h-[calc(var(--nexow-chrome-bar-size)*2)] overflow-hidden"
    >
      <!-- 4. The toolbar tray — hangs under the bar as a rounded drawer: flat on
           top (the accent rule caps it — no top border of its own), rounded along
           the bottom on the chrome radius. Grab a grip (or any non-button pixel)
           and drag: the tray tracks the pointer 1:1 and stays wherever it is
           dropped, anywhere between the rail's corner and the trailing edge (the
           dock menu items jump to the extremes). As a child of the header it
           rides its auto-hide transform. -->
      <div
        ref="toolbarTrayEl"
        class="group/toolbar-tray pointer-events-auto absolute top-(--nexow-chrome-bar-size) flex h-(--nexow-chrome-bar-size) touch-none select-none items-center rounded-b-(--nexow-chrome-radius) border border-t-0 border-default bg-default/80 px-1 backdrop-blur transition-[left,translate,transform] duration-200 ease-out"
        :class="[
          draggingToolbar ? 'cursor-grabbing transition-none' : 'cursor-grab',
          // 200%: slide the whole tray above the clip edge (viewport top), not just
          // behind the translucent header bar.
          trayVisible ? 'translate-y-0' : '-translate-y-[200%] pointer-events-none'
        ]"
        :style="toolbarTrayStyle"
        @pointerdown="onToolbarTrayPointerDown"
        @pointermove="onToolbarTrayPointerMove"
        @pointerup="onToolbarTrayPointerUp"
        @pointercancel="onToolbarTrayPointerUp"
      >
        <span class="group/grip flex w-4 shrink-0 items-center justify-start">
          <UIcon
            name="i-lucide-grip-vertical"
            class="size-3.5 -translate-x-1.5 transition-colors"
            :class="draggingToolbar ? 'text-default' : 'text-dimmed group-hover/grip:text-muted'"
          />
        </span>
        <HeaderToolbar />
        <span class="group/grip flex w-4 shrink-0 items-center justify-end">
          <UIcon
            name="i-lucide-grip-vertical"
            class="size-3.5 translate-x-1.5 transition-colors"
            :class="draggingToolbar ? 'text-default' : 'text-dimmed group-hover/grip:text-muted'"
          />
        </span>
      </div>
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

  <!-- Top-edge trigger: in auto-hide mode, reveals the bar when the cursor
       reaches the very top of the app column. Sits above the canvas iframes
       (which would otherwise swallow pointer moves) but below the header. -->
  <div
    v-if="autoHide"
    class="absolute inset-x-0 top-0 z-40 h-3"
    @mouseenter="revealHeader"
    @mouseleave="scheduleHideHeader"
    @pointerenter="revealHeader"
  />
</template>

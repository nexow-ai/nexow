<script setup lang="ts">
import type { ContextMenuItem } from '@nuxt/ui'

// The header composes the brand, screen tabs, the configurable toolbar and the
// sidebar panel toggles. The toolbar and panel groups own their own logic (see
// HeaderToolbar / HeaderPanels); this root wires the responsive measurement layer
// (useHeaderResponsive) and keeps the auto-hide behaviour + its context menu.
const { clearWidgets, activeDashboard } = useDashboards()
const { t } = useI18n()

// Responsive chrome: `compact` tightens the header padding/gaps, brandMode
// downgrades the wordmark to the square icon (view only), and the ResizeObserver
// is attached to the <header> root.
const { compact, brandMode, registerHeaderEl, reportChromeEls } = useHeaderResponsive()
const {
  offset: toolbarOffset,
  canMove: canMoveToolbar,
  dragging: draggingToolbar,
  onPointerDown: onToolbarSlotPointerDown,
  onPointerMove: onToolbarSlotPointerMove,
  onPointerUp: onToolbarSlotPointerUp
} = useToolbarPosition()

const toolbarSlotStyle = computed(() => ({
  ...(toolbarOffset.value > 0 ? { marginLeft: `-${toolbarOffset.value}px` } : {}),
  transition: draggingToolbar.value ? 'none' : undefined
}))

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
const { railOpen, railAutoHide, toggleAutoHide: toggleRailAutoHide } = useWorkspaceRail()
const railDocked = computed(() => railOpen.value && !railAutoHide.value)

// Where the header's half of the accent rule begins. Docked, it starts a pixel
// inside the rail's edge so its stroke and the rail's overlap at the corner rather
// than leaving a hole there; undocked, the rail is an overlay that never meets the
// header, so the rule just spans the bar.
const { railWidth } = useChromeAccent()
const accentStart = computed(() =>
  railDocked.value && railWidth.value > 0 ? railWidth.value - 1 : 0
)
const { active: fullscreen, toggle: toggleFullscreen } = useFullscreen()
const { kbdsFor } = useShortcutConfig()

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
    :class="autoHide ? 'h-0' : 'h-9'"
  />

  <header
    ref="headerEl"
    class="chrome-header absolute inset-x-0 top-0 z-50 flex h-9 shrink-0 items-center bg-default/80 backdrop-blur transition-[transform,gap,padding] duration-200 ease-out"
    :class="[
      headerVisible ? 'translate-y-0' : '-translate-y-full',
      compact ? 'gap-1.5 px-1' : 'gap-3 px-1.5'
    ]"
    @contextmenu.prevent.stop="onHeaderContextMenu"
    @mouseenter="revealHeader"
    @mouseleave="scheduleHideHeader"
  >
    <!-- The accent rule: along the header's bottom, breaking to surround the active
         screen tab. It starts on the docked rail's edge so the two halves meet at
         the corner and read as one line; undocked, it spans the full width. -->
    <UiChromeAccentLine
      half="header"
      tab-selector=".chrome-tab-screen--active"
      :start="accentStart"
    />

    <!-- 1. Brand — full wordmark / square icon / hidden. `brandMode` follows the
         Appearance pref but downgrades full→icon while the header is compact. -->
    <template v-if="brandMode !== 'none'">
      <div ref="brandEl" class="flex shrink-0 items-center transition-opacity duration-200 ease-out">
        <UColorModeImage
          v-if="brandMode === 'full'"
          light="/logo-black.png"
          dark="/logo-white.png"
          alt="Nexow"
          class="h-7 w-auto"
          @load="reportChromeEls({})"
        />
        <UiNexowMarkIcon
          v-else
          size="md"
        />
      </div>
    </template>

    <!-- 2. Screen tabs + toolbar — the toolbar slides left into tab slack when there
         is room; panel toggles stay pinned at the trailing edge.
         `self-stretch` runs the tab row the full height of the bar, so the active
         tab's foot lands on the accent rule and the rule can break around it rather
         than box it. The toolbar keeps its own height, centred, so it doesn't grow
         with the row. -->
    <div class="flex min-w-0 flex-1 items-stretch self-stretch">
      <HeaderScreenTabs />

      <div
        class="flex h-7 shrink-0 touch-none select-none items-stretch self-center transition-[margin-left] duration-200 ease-out"
        :class="canMoveToolbar ? (draggingToolbar ? 'cursor-grabbing' : 'cursor-grab') : ''"
        :style="toolbarSlotStyle"
        @pointerdown="onToolbarSlotPointerDown"
        @pointermove="onToolbarSlotPointerMove"
        @pointerup="onToolbarSlotPointerUp"
        @pointercancel="onToolbarSlotPointerUp"
      >
        <div class="mx-1 w-px shrink-0 self-stretch bg-border" aria-hidden="true" />
        <HeaderToolbar />
        <div class="mx-1 w-px shrink-0 self-stretch bg-border" aria-hidden="true" />
      </div>
    </div>

    <!-- 3. Sidebar panel toggles -->
    <HeaderPanels />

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

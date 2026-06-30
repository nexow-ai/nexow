<script setup lang="ts">
import type { ContextMenuItem } from '@nuxt/ui'

const {
  addWidget,
  toggleLock,
  clearWidgets,
  activeDashboard,
  undo,
  redo,
  canUndo,
  canRedo
} = useDashboards()
const { connections } = useConnectors()
const { connectorsOpen } = useConnectorsPanel()

// Badge on the Connectors button: how many providers have a stored connection.
const connectedCount = computed(() => Object.keys(connections.value).length)
const { libraryOpen } = useWidgetLibrary()
const { accountOpen } = useAccount()
const { communityOpen } = useCommunity()
const { settingsOpen } = useSettings()
const { kbdsFor } = useShortcutConfig()
const { t } = useI18n()

const colorMode = useColorMode()
const { prefs, toggleMode } = useAppearance()
const isDark = computed(() => colorMode.value === 'dark')

// ---- Toolbar (configurable fast actions) -----------------------------------
const { isVisible, toggle, visibleActions } = useToolbar()
const { railOpen, toggleRail } = useWorkspaceRail()

interface ToolbarButton {
  id: string
  icon: string
  tooltip: string
  kbds: string[]
  color: 'primary' | 'neutral'
  variant: 'solid' | 'ghost'
  disabled?: boolean
  active?: boolean
  onClick: () => void
}

// Resolve one action id into a fully-evaluated button descriptor. Reads reactive
// state (lock, undo/redo availability, color mode) so it re-runs inside the
// computed below whenever that state changes.
function toolbarButton(id: string): ToolbarButton | null {
  switch (id) {
    case 'add-widget':
      return {
        id,
        icon: 'i-lucide-plus',
        tooltip: t('header.addWidget'),
        kbds: kbdsFor('add-widget'),
        color: 'neutral',
        variant: 'ghost',
        onClick: () => addWidget()
      }
    case 'undo':
      return {
        id,
        icon: 'i-lucide-undo-2',
        tooltip: t('header.toolbar.undo'),
        kbds: kbdsFor('undo'),
        color: 'neutral',
        variant: 'ghost',
        disabled: !canUndo.value,
        onClick: () => undo()
      }
    case 'redo':
      return {
        id,
        icon: 'i-lucide-redo-2',
        tooltip: t('header.toolbar.redo'),
        kbds: kbdsFor('redo'),
        color: 'neutral',
        variant: 'ghost',
        disabled: !canRedo.value,
        onClick: () => redo()
      }
    case 'toggle-lock': {
      const locked = !!activeDashboard.value?.locked
      return {
        id,
        icon: locked ? 'i-lucide-lock' : 'i-lucide-lock-open',
        tooltip: locked ? t('widget.unlockDashboard') : t('widget.lockDashboard'),
        kbds: kbdsFor('toggle-lock'),
        color: 'neutral',
        variant: 'ghost',
        active: locked,
        onClick: () => toggleLock()
      }
    }
    case 'toggle-color-mode':
      return {
        id,
        icon: isDark.value ? 'i-lucide-moon' : 'i-lucide-sun',
        tooltip: t('header.toggleColorMode'),
        kbds: kbdsFor('toggle-color-mode'),
        color: 'neutral',
        variant: 'ghost',
        onClick: () => toggleMode()
      }
  }
  return null
}

const toolbarButtons = computed(() =>
  visibleActions.value
    .map(a => toolbarButton(a.id))
    .filter((b): b is ToolbarButton => b !== null)
)

// Right-click menu on the toolbar: a checkbox per action that hides or shows it.
// Checkbox items keep the menu open (toggle several at once) and dismiss only on
// an outside click. Uses the app's shared single-overlay menu system so it also
// closes any other open context menu, exactly like the tab/canvas menus.
const {
  open: toolbarMenuOpen,
  x: toolbarMenuX,
  y: toolbarMenuY,
  show: showToolbarMenu,
  close: closeToolbarMenu
} = useScopedOverlayContextMenu('toolbar')

const toolbarMenuItems = computed<ContextMenuItem[][]>(() => [
  TOOLBAR_ACTIONS.map(a => ({
    label: t(`header.toolbar.${a.labelKey}`),
    icon: a.icon,
    type: 'checkbox' as const,
    checked: isVisible(a.id),
    onSelect: () => toggle(a.id)
  })),
  // Panels group: show/hide the workspace rail, same checkbox style.
  [
    {
      label: t('header.toolbar.workspaceSidebar'),
      icon: 'i-lucide-panel-left',
      type: 'checkbox' as const,
      checked: railOpen.value,
      onSelect: () => toggleRail()
    }
  ]
])

function onToolbarContextMenu(e: MouseEvent) {
  showToolbarMenu(e.clientX, e.clientY)
}

// ---- Header visibility (auto-hide) -----------------------------------------
// Right-clicking the header (outside the toolbar/tabs, which own their own menus)
// opens a menu to toggle auto-hide. The bar is an absolute glass overlay: in
// auto-hide mode it slides out of view and peeks back over the canvas (no reflow)
// when the cursor reaches the top edge. An in-flow spacer reserves its height, so
// toggling the mode grows/shrinks the dashboard smoothly.
const { autoHide, toggleAutoHide } = useHeaderChrome()

const {
  open: headerMenuOpen,
  x: headerMenuX,
  y: headerMenuY,
  show: showHeaderMenu,
  close: closeHeaderMenu
} = useScopedOverlayContextMenu('header')

// A plain action (not a checkbox), so selecting it dismisses the menu. Its label
// flips with the current state: hide it when shown, show it when auto-hiding.
const headerMenuItems = computed<ContextMenuItem[][]>(() => [
  [{
    label: autoHide.value ? t('header.showHeader') : t('header.hideHeader'),
    icon: autoHide.value ? 'i-lucide-panel-top' : 'i-lucide-panel-top-dashed',
    onSelect: () => toggleAutoHide()
  }]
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

onBeforeUnmount(() => { if (hideTimer) clearTimeout(hideTimer) })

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
    class="absolute inset-x-0 top-0 z-50 flex h-9 shrink-0 items-center gap-3 border-b border-default bg-default/80 px-3 backdrop-blur transition-transform duration-200 ease-out"
    :class="headerVisible ? 'translate-y-0' : '-translate-y-full'"
    @contextmenu.prevent.stop="onHeaderContextMenu"
    @mouseenter="revealHeader"
    @mouseleave="scheduleHideHeader"
  >
    <!-- 1. Brand (full wordmark / square icon / hidden, per Appearance settings) -->
    <template v-if="prefs.logo !== 'none'">
      <div class="flex shrink-0 items-center pr-1">
        <UColorModeImage
          v-if="prefs.logo === 'full'"
          light="/logo-black.png"
          dark="/logo-white.png"
          alt="Nexow"
          class="h-7 w-auto"
        />
        <NuxtImg v-else src="/favicon.png" alt="Nexow" class="h-7 w-auto" />
      </div>

      <div class="h-6 w-px bg-default" />
    </template>

    <!-- 2. Screen tabs -->
    <HeaderScreenTabs />

    <!-- Divider: screen tabs | toolbar -->
    <div class="h-full w-px shrink-0 bg-border" />

    <!-- 3. Toolbar — configurable fast actions, set off as its own filled group
         (no flanking dividers needed). Right-click to hide/show them. -->
    <div
      class="flex shrink-0 items-center gap-1 rounded-lg px-1 py-0.5"
      @contextmenu.prevent.stop="onToolbarContextMenu"
    >
      <template v-if="toolbarButtons.length">
        <UTooltip
          v-for="btn in toolbarButtons"
          :key="btn.id"
          :text="btn.tooltip"
          :kbds="btn.kbds"
        >
          <UButton
            :icon="btn.icon"
            :color="btn.color"
            :variant="btn.variant"
            size="sm"
            square
            :disabled="btn.disabled"
            :aria-label="btn.tooltip"
            :class="btn.active ? 'bg-elevated' : ''"
            @click="btn.onClick"
          />
        </UTooltip>
      </template>

      <!-- Every action hidden: a dimmed placeholder keeps a right-click (and
           click) target so the toolbar can always be brought back. -->
      <UTooltip v-else :text="$t('header.toolbar.empty')">
        <UButton
          icon="i-lucide-ellipsis"
          color="neutral"
          variant="ghost"
          size="sm"
          square
          class="opacity-40"
          :aria-label="$t('header.toolbar.empty')"
          @click="onToolbarContextMenu($event)"
        />
      </UTooltip>
    </div>

    <!-- Divider: toolbar | sidebar buttons -->
    <div class="h-full w-px shrink-0 bg-border" />

    <!-- 4. Sidebar panel buttons -->
    <div class="flex shrink-0 items-center gap-1">
      <UTooltip :text="$t('header.connectors')" :kbds="kbdsFor('toggle-connectors')">
        <UButton
          icon="i-lucide-plug"
          color="neutral"
          variant="ghost"
          size="sm"
          square
          :aria-label="$t('header.connectors')"
          :class="connectorsOpen ? 'bg-elevated' : ''"
          @click="connectorsOpen = !connectorsOpen"
        />
      </UTooltip>
      <UTooltip :text="$t('header.library')" :kbds="kbdsFor('toggle-library')">
        <UButton
          icon="i-lucide-library"
          color="neutral"
          variant="ghost"
          size="sm"
          square
          :aria-label="$t('header.library')"
          :class="libraryOpen ? 'bg-elevated' : ''"
          @click="libraryOpen = !libraryOpen"
        />
      </UTooltip>
      <UTooltip :text="$t('header.account')" :kbds="kbdsFor('toggle-account')">
        <UButton
          icon="i-lucide-circle-user"
          color="neutral"
          variant="ghost"
          size="sm"
          square
          :aria-label="$t('header.account')"
          :class="accountOpen ? 'bg-elevated' : ''"
          @click="accountOpen = !accountOpen"
        />
      </UTooltip>
      <UTooltip :text="$t('header.community')" :kbds="kbdsFor('toggle-community')">
        <UButton
          icon="i-lucide-users"
          color="neutral"
          variant="ghost"
          size="sm"
          square
          :aria-label="$t('header.community')"
          :class="communityOpen ? 'bg-elevated' : ''"
          @click="communityOpen = !communityOpen"
        />
      </UTooltip>
      <UTooltip :text="$t('header.settings')" :kbds="kbdsFor('toggle-settings')">
        <UButton
          icon="i-lucide-settings"
          color="neutral"
          variant="ghost"
          size="sm"
          square
          :aria-label="$t('header.settings')"
          :class="settingsOpen ? 'bg-elevated' : ''"
          @click="settingsOpen = !settingsOpen"
        />
      </UTooltip>
    </div>

    <!-- Toolbar show/hide menu -->
    <UiWidgetContextMenu
      :open="toolbarMenuOpen"
      :x="toolbarMenuX"
      :y="toolbarMenuY"
      :items="toolbarMenuItems"
      @close="closeToolbarMenu"
    />

    <!-- Header right-click menu (auto-hide toggle) -->
    <UiWidgetContextMenu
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
    class="absolute inset-x-0 top-0 z-40 h-1.5"
    @mouseenter="revealHeader"
    @mouseleave="scheduleHideHeader"
  />
</template>

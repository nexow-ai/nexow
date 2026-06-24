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
    case 'clear-widgets': {
      const d = activeDashboard.value
      return {
        id,
        icon: 'i-lucide-trash-2',
        tooltip: t('widget.cleanDashboard'),
        kbds: [],
        color: 'neutral',
        variant: 'ghost',
        disabled: !d || !!d.locked || !d.widgets.length,
        onClick: () => { confirmClearOpen.value = true }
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

// Right-click menu on the toolbar: an eye / eye-off toggle per action that
// hides or shows it. Uses the app's shared single-overlay menu system so it
// dismisses any other open context menu, exactly like the tab/canvas menus.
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
    icon: isVisible(a.id) ? 'i-lucide-eye' : 'i-lucide-eye-off',
    onSelect: () => toggle(a.id)
  }))
])

function onToolbarContextMenu(e: MouseEvent) {
  showToolbarMenu(e.clientX, e.clientY)
}

// Clean-dashboard confirmation (the toolbar's clear action is destructive).
const confirmClearOpen = ref(false)
function confirmClear() {
  clearWidgets()
}
</script>

<template>
  <header
    class="relative z-50 flex h-9 shrink-0 items-center gap-3 border-b border-default bg-default/80 px-3 backdrop-blur"
  >
    <!-- Left zone: brand + screen tabs. Grows to fill (tabs scroll within it) so
         the centered toolbar balances against an equal-width right zone. -->
    <div class="flex min-w-0 flex-1 items-center gap-3">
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
          <img v-else src="/favicon.png" alt="Nexow" class="h-7 w-auto">
        </div>

        <div class="h-6 w-px bg-default" />
      </template>

      <!-- 2. Screen tabs -->
      <ScreenTabs />
    </div>

    <!-- 3. Toolbar — configurable fast actions, set off as its own filled group
         (no flanking dividers needed). Right-click to hide/show them. -->
    <div
      class="flex shrink-0 items-center gap-1 rounded-lg bg-elevated/60 px-1 py-0.5"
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

    <!-- 4. Sidebar panel buttons (right zone: mirrors the left zone's flex-1 so
         the toolbar stays centered, with the buttons pinned to the far edge). -->
    <div class="flex flex-1 items-center justify-end gap-1">
      <UTooltip :text="$t('header.connectors')" :kbds="kbdsFor('toggle-connectors')">
        <UChip :text="connectedCount" :show="connectedCount > 0" color="primary" size="sm">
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
        </UChip>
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
    <WidgetContextMenu
      :open="toolbarMenuOpen"
      :x="toolbarMenuX"
      :y="toolbarMenuY"
      :items="toolbarMenuItems"
      @close="closeToolbarMenu"
    />

    <!-- Confirm before clearing the active screen. -->
    <ConfirmModal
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
</template>

<script setup lang="ts">
import { COMMUNITY_ICON } from '~/composables/ui-chrome/useCommunity'
import { KWAMI_ICON } from '~/composables/ui-chrome/useKwamiPanel'
import type { SettingsTab } from '~/composables/settings/useSettings'
import { usePanelSettled } from '~/composables/ui-chrome/usePanelLife'

const { t } = useI18n({ useScope: 'global' })
// `settingsTab` is shared state so other surfaces (e.g. the keyless nudge) can
// deep-link to a tab when opening the panel.
const { settingsOpen, settingsTab: tab } = useSettings()
const { widthFor, overlayActive, panelResizable, isResizing } = usePanelBehavior()
const { isPanelExpanded } = usePanelExpand()
// A page of the app shell (/settings) instead of a side panel — see usePanelPage.
const { page: pagePanel, columnClass: pageColumnClass } = usePanelPage()
// Two columns once the column is wide enough — page, maximized or dragged wide (usePanelWide).
const { el: panelColumn, wide: panelWide } = usePanelWide()
/** On screen: open as a side panel, or always as a page. */
const settingsOpenShown = computed(() => pagePanel || settingsOpen.value)
// Maximized: this panel's column is lifted into a fullscreen sheet over the app
// (see `.chrome-panel-expanded`). Same DOM, repositioned — never a remount.
const expanded = computed(() => !pagePanel && settingsOpen.value && isPanelExpanded('settings'))
const panelInfo = usePanelInfoMenu('settings')
const { recording, kbdsFor, isCustomized, resetOne, resetAll: resetShortcuts } = useShortcutConfig()

const tabItems = computed(() => [
  { value: 'general', label: t('settings.tabs.general'), icon: 'i-lucide-sliders-horizontal' },
  { value: 'themes', label: t('settings.tabs.themes'), icon: 'i-lucide-swatch-book' },
  { value: 'security', label: t('settings.tabs.security'), icon: 'i-lucide-shield' },
  { value: 'device', label: t('settings.tabs.device'), icon: 'i-lucide-smartphone' },
  { value: 'devices', label: t('settings.tabs.devices'), icon: 'i-lucide-monitor-smartphone' },
  { value: 'shortcuts', label: t('settings.tabs.shortcuts'), icon: 'i-lucide-keyboard' },
  { value: 'performance', label: t('settings.tabs.performance'), icon: 'i-lucide-activity' }
])

interface ShortcutRow {
  id: string
  label: string
  icon: string
  configurable: boolean
  kbds: string[]
}

interface ShortcutGroupDisplay {
  title: string
  icon: string
  items: ShortcutRow[]
}

// Mirrors the iconography already used for these concepts elsewhere in the
// chrome (the Settings tab strip, the header tray, the Themes editor), so a
// shortcut group reads as "the same Widgets" rather than introducing a new symbol.
const GROUP_ICONS: Record<(typeof SHORTCUT_GROUPS)[number], string> = {
  General: 'i-lucide-sliders-horizontal',
  Widgets: 'i-lucide-box',
  Screens: 'i-lucide-layout-dashboard',
  Panels: 'i-lucide-panel-right',
  Copilot: 'i-lucide-sparkles'
}

// Per-shortcut icon, keyed by the same id used in SHORTCUT_DEFS (or
// `fixed-<key>` for FIXED_SHORTCUTS). Picked to match the icon already used
// for that exact action elsewhere (toolbar, widget menu, header tray, copilot
// composer) rather than inventing a new symbol per row.
const SHORTCUT_ICONS: Record<string, string> = {
  'undo': 'i-lucide-undo-2',
  'redo': 'i-lucide-redo-2',
  'toggle-color-mode': 'i-lucide-sun-moon',
  'toggle-lock': 'i-lucide-lock',
  'toggle-header-autohide': 'i-lucide-panel-top-dashed',
  'toggle-workspace-autohide': 'i-lucide-panel-left-dashed',
  'toggle-toolbar': 'i-lucide-sliders-horizontal',
  'lock-app': 'i-lucide-lock-keyhole',

  'add-widget': 'i-lucide-plus',
  'toggle-edit': 'i-lucide-message-square',
  'toggle-widget-lock': 'i-lucide-lock',
  'toggle-tile': 'i-lucide-minimize',
  'minimize-widget': 'i-lucide-minimize-2',
  'toggle-maximize': 'i-lucide-maximize-2',
  'toggle-widget-fullscreen': 'i-lucide-maximize',
  'toggle-header': 'i-lucide-panel-top',
  'remove-widget': 'i-lucide-trash-2',
  'deselect-widget': 'i-lucide-x',

  'add-screen': 'i-lucide-plus',
  'prev-screen': 'i-lucide-chevron-left',
  'next-screen': 'i-lucide-chevron-right',
  'canvas-zoom-in': 'i-lucide-zoom-in',
  'canvas-zoom-out': 'i-lucide-zoom-out',
  'canvas-zoom-reset': 'i-lucide-scan',

  'toggle-connectors': 'i-lucide-plug',
  'toggle-library': 'i-lucide-box',
  'toggle-copilot': 'i-lucide-sparkles',
  'toggle-kwami': KWAMI_ICON,
  'toggle-account': 'i-lucide-circle-user',
  'toggle-reputation': 'i-lucide-award',
  'toggle-community': COMMUNITY_ICON,
  'toggle-marketplace': 'i-lucide-store',
  'toggle-store': 'i-lucide-shopping-bag',
  'toggle-themes': 'i-lucide-swatch-book',
  'toggle-monitor': 'i-lucide-activity',
  'toggle-settings': 'i-lucide-settings',

  'copilot-new-chat': 'i-lucide-plus',
  'copilot-toggle-controls': 'i-lucide-settings-2',
  'copilot-toggle-connectors': 'i-lucide-plug',
  'copilot-toggle-widgets': 'i-lucide-layout-dashboard',
  'copilot-toggle-web': 'i-lucide-globe',
  'copilot-toggle-trading': 'i-lucide-trending-up',
  'copilot-toggle-app': 'i-lucide-app-window',
  'copilot-toggle-crt': 'i-lucide-scan-line',
  'copilot-reasoning-fast': 'i-lucide-zap',
  'copilot-reasoning-balanced': 'i-lucide-scale',
  'copilot-reasoning-deep': 'i-lucide-telescope',

  'fixed-toggle-fullscreen': 'i-lucide-maximize',
  'fixed-zoom-in': 'i-lucide-zoom-in',
  'fixed-zoom-out': 'i-lucide-zoom-out',
  'fixed-zoom-reset': 'i-lucide-rotate-ccw',
  'fixed-screen-1-9': 'i-lucide-hash',
  'fixed-submit-prompt': 'i-lucide-corner-down-left'
}

const shortcutGroups = computed<ShortcutGroupDisplay[]>(() => {
  const groups: ShortcutGroupDisplay[] = []

  for (const groupName of SHORTCUT_GROUPS) {
    const items: ShortcutRow[] = []

    for (const def of SHORTCUT_DEFS) {
      if (def.group === groupName) {
        items.push({
          id: def.id,
          label: t(`settings.shortcuts.defs.${def.id}`),
          icon: SHORTCUT_ICONS[def.id] ?? 'i-lucide-keyboard',
          configurable: true,
          kbds: kbdsFor(def.id)
        })
      }
    }

    for (const fixed of FIXED_SHORTCUTS) {
      if (fixed.group === groupName) {
        const id = `fixed-${fixed.key}`
        items.push({
          id,
          label: t(`settings.shortcuts.fixed.${fixed.key}`),
          icon: SHORTCUT_ICONS[id] ?? 'i-lucide-keyboard',
          configurable: false,
          kbds: [...fixed.kbds]
        })
      }
    }

    if (items.length) groups.push({ title: t(`settings.shortcuts.groups.${groupName}`), icon: GROUP_ICONS[groupName], items })
  }

  return groups
})

const hasAnyOverride = computed(() => SHORTCUT_DEFS.some(d => isCustomized(d.id)))

// The reset control lives in the header (not floating over the scroll area),
// behind a confirmation modal. Only Shortcuts has one; resetting the appearance
// lives with the rest of theming in the Themes tab's library.
const canReset = computed(() => tab.value === 'shortcuts' && hasAnyOverride.value)
const resetOpen = ref(false)
function resetActiveTab() {
  if (tab.value === 'shortcuts') resetShortcuts()
}

watch(settingsOpen, (v) => { if (!v) recording.value = null })
watch(tab, () => { recording.value = null })

// Sticky "has this tab ever been SHOWN" flags — see the v-ifs on the lazy tabs below.
// Shown means picked while the panel is open and done sliding in: the stack warms
// this panel in the background, and a persisted tab preference used to mount (and
// load) that tab at boot for a panel nobody had opened. It also keeps the heaviest
// mounts (Themes) off the frames of the slide-in.
const panelSettled = usePanelSettled(settingsOpen)
function seenFlag(id: SettingsTab) {
  const seen = ref(false)
  watch([tab, panelSettled], ([current, onScreen]) => {
    if (onScreen && current === id) seen.value = true
  }, { immediate: true })
  return seen
}
const devicesSeen = seenFlag('devices')
const deviceSeen = seenFlag('device')
// Themes: lazy for the same reason — the library + full editor is the heaviest
// tree in the panel.
const themesSeen = seenFlag('themes')
// Security: re-reads two-factor state, the security overview, recovery snapshots
// and connected apps at mount — on open, never at boot.
const securitySeen = seenFlag('security')
</script>

<template>
  <aside
    class="relative h-full shrink-0 overflow-hidden"
    :class="pagePanel ? 'w-full bg-transparent' : [
      !expanded && overlayActive ? 'bg-default/80 backdrop-blur' : 'bg-default',
      settingsOpen ? 'border-l border-default' : '',
      'transition-[background-color,backdrop-filter] duration-200 ease-out',
      isResizing ? '' : 'transition-[width] duration-200 ease-out'
    ]"
    :style="pagePanel ? undefined : { width: settingsOpen ? widthFor('settings') + 'px' : '0px' }"
    @contextmenu.prevent="panelInfo.onContextMenu"
  >
    <UiPanelResizeHandle v-if="panelResizable && !expanded && !pagePanel" :panel-id="'settings'" />
    <UiPanelInfoMenu :panel-id="'settings'" />
    <div
      class="flex flex-col"
      ref="panelColumn"
      :class="[expanded ? 'chrome-panel-expanded' : ['h-full', pageColumnClass], { 'panel-wide': panelWide, 'panel-wide--nav': panelWide && !pagePanel }]"
      :style="expanded || pagePanel ? undefined : { width: widthFor('settings') + 'px' }"
    >
      <header class="chrome-panel-header">
        <UiPanelTitle icon="i-lucide-settings" :title="$t('settings.title')" panel-id="settings" />
        <div class="flex items-center gap-1">
          <UButton
            v-if="canReset"
            :label="t('settings.reset.shortcuts')"
            icon="i-lucide-rotate-ccw"
            color="neutral"
            variant="ghost"
            size="xs"
            :ui="{ leadingIcon: 'size-3' }"
            @click="resetOpen = true"
          />
          <UiPanelExpandButton :panel-id="'settings'" />
          <UButton
            v-if="!pagePanel"
            icon="i-lucide-x"
            color="neutral"
            variant="ghost"
            size="xs"
            square
            :aria-label="$t('settings.close')"
            @click="settingsOpen = false"
          />
        </div>
      </header>

      <UiPanelTabs v-model="tab" :items="tabItems" :vertical="panelWide && !pagePanel" />

      <!-- Tab content. Themes owns its own scroller (its Save / Revert bar is
           pinned under it) and so does Performance (its sub-tabs, then one
           scroller per body), so they get the height instead of the shared scroll. -->
      <div class="panel-page-body min-h-0 flex-1" :class="tab === 'themes' || tab === 'performance' ? 'overflow-hidden' : 'overflow-y-auto'">
        <!-- Tabs stay mounted and toggle with v-show: tab bodies host UModals
             (Teleport) whose unmount mid-switch crashes Vue, and keeping them
             mounted also preserves scroll position. -->
        <!-- General -->
        <SettingsGeneral v-show="tab === 'general'" />

        <!-- Themes: library + editor. Lazy like Devices below, then kept mounted. -->
        <ThemesTab v-if="themesSeen" v-show="tab === 'themes'" />

        <!-- Security: lazy like Devices — its mount is a round of reads. -->
        <div v-if="securitySeen" v-show="tab === 'security'" class="p-2">
          <AccountSecurityTab />
        </div>

        <!-- Devices: mounted lazily (v-if, not v-show, unlike its siblings) because
             it loads the device ledger and goes live the moment it appears — a tab
             nobody has opened must not pull that. Once opened it stays mounted, so
             it keeps the siblings' scroll/Teleport behaviour. -->
        <SettingsDevices v-if="devicesSeen" v-show="tab === 'devices'" />

        <!-- This device: native capabilities. Lazy for the same reason as its
             neighbour — opening it queries permissions and reads the push
             subscription, which a tab nobody visits has no business doing. -->
        <SettingsDevice v-if="deviceSeen" v-show="tab === 'device'" />

        <!-- Shortcuts -->
        <div v-show="tab === 'shortcuts'" class="p-2">
          <div v-for="group in shortcutGroups" :key="group.title" class="mb-4 last:mb-0">
            <div class="mb-1.5 flex items-center gap-1.5 px-1 text-sm font-semibold text-muted">
              <UIcon :name="group.icon" class="size-4 shrink-0" />
              {{ group.title }}
            </div>
            <div class="divide-y divide-default overflow-hidden rounded-lg border border-default">
              <div
                v-for="s in group.items"
                :key="s.id"
                class="flex items-center justify-between gap-2 px-2.5 py-2 text-[13px] text-highlighted transition-colors hover:bg-elevated/50"
              >
                <span class="flex min-w-0 items-center gap-2">
                  <UIcon :name="s.icon" class="size-3.5 shrink-0 text-dimmed" />
                  <span class="truncate" :class="{ 'text-muted': !s.configurable }">{{ s.label }}</span>
                </span>
                <span class="flex shrink-0 items-center gap-1">
                  <!-- Reset button for customized shortcuts -->
                  <UButton
                    v-if="s.configurable && isCustomized(s.id) && recording !== s.id"
                    icon="i-lucide-rotate-ccw"
                    size="3xs"
                    color="neutral"
                    variant="ghost"
                    square
                    :aria-label="$t('settings.shortcuts.resetToDefault')"
                    @click.stop="resetOne(s.id)"
                  />

                  <!-- Clickable key display for configurable shortcuts -->
                  <button
                    v-if="s.configurable"
                    class="flex items-center gap-0.5 rounded px-1.5 py-0.5 transition-colors"
                    :class="recording === s.id ? 'ring-2 ring-primary bg-elevated' : 'hover:bg-accented'"
                    @click="recording = s.id"
                  >
                    <template v-if="recording === s.id">
                      <span class="text-xs text-primary animate-pulse">{{ $t('settings.shortcuts.pressKeys') }}</span>
                    </template>
                    <template v-else-if="s.kbds.length">
                      <UKbd v-for="(key, i) in s.kbds" :key="i" :value="key" size="sm" />
                    </template>
                    <template v-else>
                      <span class="text-xs text-dimmed italic">{{ $t('settings.shortcuts.notSet') }}</span>
                    </template>
                  </button>

                  <!-- Fixed shortcut display -->
                  <span v-else class="flex items-center gap-0.5 px-1.5 py-0.5">
                    <UKbd v-for="(key, i) in s.kbds" :key="i" :value="key" size="sm" />
                  </span>
                </span>
              </div>
            </div>
          </div>
        </div>

        <!-- Performance (the old Monitor panel): mounted ONLY while Settings is open
             on it — v-if, not the v-show its siblings use. Overview runs a 1s
             sampler + rAF loop and Backends a Realtime channel, so a hidden tab or
             a closed panel must tear them down rather than keep them running. -->
        <SettingsPerformance v-if="settingsOpenShown && tab === 'performance'" class="h-full" />
      </div>
    </div>

    <UiConfirmModal
      v-model:open="resetOpen"
      :title="t('settings.reset.shortcutsTitle')"
      :description="t('settings.reset.shortcutsDescription')"
      :confirm-label="$t('settings.reset.confirm')"
      confirm-icon="i-lucide-rotate-ccw"
      @confirm="resetActiveTab()"
    />
  </aside>
</template>

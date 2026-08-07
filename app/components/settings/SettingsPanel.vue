<script setup lang="ts">
const { t } = useI18n({ useScope: 'global' })
// `settingsTab` is shared state so other surfaces (e.g. the keyless nudge) can
// deep-link to a tab when opening the panel.
const { settingsOpen, settingsTab: tab } = useSettings()
const { widthFor, overlayActive, panelResizable, isResizing } = usePanelBehavior()
const panelInfo = usePanelInfoMenu('settings')
const { recording, kbdsFor, isCustomized, resetOne, resetAll: resetShortcuts } = useShortcutConfig()

const tabItems = computed(() => [
  { value: 'general', label: t('settings.tabs.general'), icon: 'i-lucide-sliders-horizontal' },
  { value: 'shortcuts', label: t('settings.tabs.shortcuts'), icon: 'i-lucide-keyboard' },
  { value: 'security', label: t('settings.tabs.security'), icon: 'i-lucide-shield' },
  { value: 'device', label: t('settings.tabs.device'), icon: 'i-lucide-smartphone' },
  { value: 'devices', label: t('settings.tabs.devices'), icon: 'i-lucide-monitor-smartphone' }
])

interface ShortcutRow {
  id: string
  label: string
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

const shortcutGroups = computed<ShortcutGroupDisplay[]>(() => {
  const groups: ShortcutGroupDisplay[] = []

  for (const groupName of SHORTCUT_GROUPS) {
    const items: ShortcutRow[] = []

    for (const def of SHORTCUT_DEFS) {
      if (def.group === groupName) {
        items.push({ id: def.id, label: t(`settings.shortcuts.defs.${def.id}`), configurable: true, kbds: kbdsFor(def.id) })
      }
    }

    for (const fixed of FIXED_SHORTCUTS) {
      if (fixed.group === groupName) {
        items.push({ id: `fixed-${fixed.key}`, label: t(`settings.shortcuts.fixed.${fixed.key}`), configurable: false, kbds: [...fixed.kbds] })
      }
    }

    if (items.length) groups.push({ title: t(`settings.shortcuts.groups.${groupName}`), icon: GROUP_ICONS[groupName], items })
  }

  return groups
})

const hasAnyOverride = computed(() => SHORTCUT_DEFS.some(d => isCustomized(d.id)))

// The reset control lives in the header (not floating over the scroll area),
// behind a confirmation modal. Only Shortcuts has one; resetting the appearance
// lives with the rest of theming in the Themes panel.
const canReset = computed(() => tab.value === 'shortcuts' && hasAnyOverride.value)
const resetOpen = ref(false)
function resetActiveTab() {
  if (tab.value === 'shortcuts') resetShortcuts()
}

watch(settingsOpen, (v) => { if (!v) recording.value = null })
watch(tab, () => { recording.value = null })

// Sticky "has this tab ever been opened" flag — see the v-if on SettingsDevices.
// The persisted tab preference means it can be true on the very first render.
const devicesSeen = ref(tab.value === 'devices')
watch(tab, (v) => { if (v === 'devices') devicesSeen.value = true }, { immediate: true })

const deviceSeen = ref(tab.value === 'device')
watch(tab, (v) => { if (v === 'device') deviceSeen.value = true }, { immediate: true })
</script>

<template>
  <aside
    class="relative h-full shrink-0 overflow-hidden"
    :class="[
      overlayActive ? 'bg-default/80 backdrop-blur' : 'bg-default',
      settingsOpen ? 'border-l border-default' : '',
      'transition-[background-color,backdrop-filter] duration-200 ease-out',
      isResizing ? '' : 'transition-[width] duration-200 ease-out'
    ]"
    :style="{ width: settingsOpen ? widthFor('settings') + 'px' : '0px' }"
    @contextmenu.prevent="panelInfo.onContextMenu"
  >
    <UiPanelResizeHandle v-if="panelResizable" :panel-id="'settings'" />
    <UiPanelInfoMenu :panel-id="'settings'" />
    <div class="flex h-full flex-col" :style="{ width: widthFor('settings') + 'px' }">
      <header class="chrome-panel-header">
        <div class="flex items-center gap-2">
          <UIcon name="i-lucide-settings" class="size-4 text-muted" />
          <span class="text-sm font-semibold text-highlighted">{{ $t('settings.title') }}</span>
        </div>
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
          <UButton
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

      <UiPanelTabs v-model="tab" :items="tabItems" />

      <!-- Tab content -->
      <div class="min-h-0 flex-1 overflow-y-auto">
        <!-- Tabs stay mounted and toggle with v-show: tab bodies host UModals
             (Teleport) whose unmount mid-switch crashes Vue, and keeping them
             mounted also preserves scroll position. -->
        <!-- General -->
        <SettingsGeneral v-show="tab === 'general'" />

        <!-- Security -->
        <div v-show="tab === 'security'" class="p-2">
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
            <div class="mb-1.5 flex items-center gap-1.5 px-1 text-xs font-medium text-muted">
              <UIcon :name="group.icon" class="size-3.5 shrink-0" />
              {{ group.title }}
            </div>
            <div class="divide-y divide-default overflow-hidden rounded-lg border border-default">
              <div
                v-for="s in group.items"
                :key="s.id"
                class="flex items-center justify-between gap-2 px-2.5 py-2 text-sm text-highlighted transition-colors hover:bg-elevated/50"
              >
                <span :class="{ 'text-muted': !s.configurable }">{{ s.label }}</span>
                <span class="flex items-center gap-1">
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

<script setup lang="ts">
const { t } = useI18n()
// `settingsTab` is shared state so other surfaces (e.g. the keyless nudge) can
// deep-link to a tab when opening the panel.
const { settingsOpen, settingsTab: tab } = useSettings()
const { widthFor, overlayActive, panelResizable, isResizing } = usePanelBehavior()
const panelInfo = usePanelInfoMenu('settings')
const { recording, kbdsFor, isCustomized, resetOne, resetAll: resetShortcuts } = useShortcutConfig()
const { resetAll: resetAppearance, isDefault: appearanceIsDefault } = useAppearance()

const tabItems = computed(() => [
  { value: 'general', label: t('settings.tabs.general'), icon: 'i-lucide-sliders-horizontal' },
  { value: 'appearance', label: t('settings.tabs.appearance'), icon: 'i-lucide-palette' },
  { value: 'shortcuts', label: t('settings.tabs.shortcuts'), icon: 'i-lucide-keyboard' }
])

interface ShortcutRow {
  id: string
  label: string
  configurable: boolean
  kbds: string[]
}

interface ShortcutGroupDisplay {
  title: string
  items: ShortcutRow[]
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

    if (items.length) groups.push({ title: t(`settings.shortcuts.groups.${groupName}`), items })
  }

  return groups
})

const hasAnyOverride = computed(() => SHORTCUT_DEFS.some(d => isCustomized(d.id)))

// The reset control lives in the header (not floating over the scroll area) and
// acts on whichever tab is active, behind a confirmation modal.
const canReset = computed(() =>
  (tab.value === 'shortcuts' && hasAnyOverride.value)
  || (tab.value === 'appearance' && !appearanceIsDefault.value)
)
const resetLabel = computed(() => (tab.value === 'shortcuts' ? t('settings.reset.shortcuts') : t('settings.reset.appearance')))
const resetTitle = computed(() => (tab.value === 'shortcuts' ? t('settings.reset.shortcutsTitle') : t('settings.reset.appearanceTitle')))
const resetDescription = computed(() =>
  tab.value === 'shortcuts'
    ? t('settings.reset.shortcutsDescription')
    : t('settings.reset.appearanceDescription')
)
const resetOpen = ref(false)
function resetActiveTab() {
  if (tab.value === 'shortcuts') resetShortcuts()
  else if (tab.value === 'appearance') resetAppearance()
}

watch(settingsOpen, (v) => { if (!v) recording.value = null })
watch(tab, () => { recording.value = null })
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
      <header class="chrome-panel-header flex h-8 shrink-0 items-center justify-between gap-2 border-b border-default px-3">
        <div class="flex items-center gap-2">
          <UIcon name="i-lucide-settings" class="size-4 text-muted" />
          <span class="text-sm font-semibold text-highlighted">{{ $t('settings.title') }}</span>
        </div>
        <div class="flex items-center gap-1">
          <UButton
            v-if="canReset"
            :label="resetLabel"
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

      <!-- Tabs -->
      <div class="chrome-panel-subheader px-3">
        <UiSegmentedControl
          variant="tabs"
          fill
          :model-value="tab"
          :items="tabItems"
          @update:model-value="tab = $event as typeof tab"
        />
      </div>

      <!-- Tab content -->
      <div class="min-h-0 flex-1 overflow-y-auto">
        <!-- Tabs stay mounted and toggle with v-show: the Appearance tab hosts a
             UModal (Teleport) whose unmount mid-switch crashes Vue, and keeping
             them mounted also preserves scroll position. -->
        <!-- General -->
        <SettingsGeneral v-show="tab === 'general'" />

        <!-- Appearance -->
        <SettingsAppearance v-show="tab === 'appearance'" />

        <!-- Shortcuts -->
        <div v-show="tab === 'shortcuts'" class="p-2">
          <div v-for="group in shortcutGroups" :key="group.title" class="mb-3">
            <div class="px-1 pb-1.5 pt-1 text-xs font-medium text-muted">
              {{ group.title }}
            </div>
            <div class="flex flex-col">
              <div
                v-for="s in group.items"
                :key="s.id"
                class="flex items-center justify-between gap-2 rounded-md px-2 py-1.5 text-sm text-highlighted"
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
                    :class="recording === s.id ? 'ring-2 ring-primary bg-elevated' : 'hover:bg-elevated'"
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
      :title="resetTitle"
      :description="resetDescription"
      :confirm-label="$t('settings.reset.confirm')"
      confirm-icon="i-lucide-rotate-ccw"
      @confirm="resetActiveTab()"
    />
  </aside>
</template>

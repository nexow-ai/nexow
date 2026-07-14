<script setup lang="ts">
// The Appearance tab body — non-theme behavior only: the light/dark/system mode
// switch plus canvas + panel behavior toggles. Everything that defines a theme's
// look (colors, fonts, radius, density, logo, splash, widgets) lives in the
// Themes panel, which this tab links to.
import { useAppearance } from '~/composables/settings/useAppearance'

const { prefs, activeKey, setMode } = useAppearance()
const { panelSwitcher, panelOverlay, panelResizable, switcherActive, switcherLocked, overlayActive, overlayLocked } = usePanelBehavior()
const { resizeNeighbors } = useWidgetBehavior()
const { themesOpen } = useThemesPanel()
const { t } = useI18n()

const modeItems = computed(() => [
  { value: 'light', label: t('settings.appearance.light'), icon: 'i-lucide-sun' },
  { value: 'dark', label: t('settings.appearance.dark'), icon: 'i-lucide-moon' },
  { value: 'system', label: t('settings.appearance.system'), icon: 'i-lucide-monitor' }
])
</script>

<template>
  <div class="p-2 pb-3">
    <!-- Mode -->
    <SettingsAppearanceSection :title="t('settings.appearance.mode')" icon="i-lucide-sun-moon">
      <UiSegmentedControl
        :model-value="prefs.mode"
        :items="modeItems"
        @update:model-value="setMode($event as 'light' | 'dark' | 'system')"
      />
      <p class="px-1 pt-1.5 text-xs text-dimmed">
        <i18n-t keypath="settings.appearance.editingTheme" tag="span">
          <template #theme>
            <span class="font-medium text-muted">{{ activeKey }}</span>
          </template>
        </i18n-t>
      </p>
    </SettingsAppearanceSection>

    <!-- Themes (colors, fonts, radius, density, …) are managed in the Themes panel -->
    <SettingsAppearanceSection :title="t('settings.appearance.themesTitle')" icon="i-lucide-swatch-book">
      <div class="flex items-start justify-between gap-2 px-1">
        <p class="min-w-0 text-xs text-dimmed">{{ t('settings.appearance.themesMoved') }}</p>
        <UButton
          :label="t('settings.appearance.openThemesPanel')"
          icon="i-lucide-swatch-book"
          size="xs"
          color="neutral"
          variant="subtle"
          class="shrink-0"
          @click="themesOpen = true"
        />
      </div>
    </SettingsAppearanceSection>

    <!-- Canvas (widget interaction behavior) -->
    <SettingsAppearanceSection :title="t('settings.appearance.canvas.title')" icon="i-lucide-layout-dashboard">
      <div class="flex flex-col gap-2 px-1">
        <div class="flex items-start justify-between gap-2">
          <div class="min-w-0">
            <span class="text-xs text-muted">{{ t('settings.appearance.canvas.resizeNeighbors') }}</span>
            <p class="text-xs text-dimmed">{{ t('settings.appearance.canvas.resizeNeighborsHint') }}</p>
          </div>
          <USwitch v-model="resizeNeighbors" size="sm" class="mt-0.5 shrink-0" />
        </div>
      </div>
    </SettingsAppearanceSection>

    <!-- Panels (behavior: one-at-a-time / overlay / resizable) -->
    <SettingsAppearanceSection :title="t('settings.appearance.panels.title')" icon="i-lucide-panel-left">
      <div class="flex flex-col gap-2 px-1">
        <div class="flex items-start justify-between gap-2">
          <div class="min-w-0">
            <span class="text-xs text-muted">{{ t('settings.appearance.panels.switcher') }}</span>
            <p class="text-xs text-dimmed">{{ t('settings.appearance.panels.switcherHint') }}</p>
          </div>
          <!-- Forced on + locked on small screens; the tooltip explains why. -->
          <UTooltip
            :text="t('settings.appearance.panels.switcherLocked')"
            :disabled="!switcherLocked"
            :content="{ side: 'left' }"
          >
            <span class="mt-0.5 inline-flex shrink-0">
              <USwitch
                :model-value="switcherActive"
                :disabled="switcherLocked"
                size="sm"
                @update:model-value="panelSwitcher = $event"
              />
            </span>
          </UTooltip>
        </div>
        <div class="flex items-start justify-between gap-2">
          <div class="min-w-0">
            <span class="text-xs text-muted">{{ t('settings.appearance.panels.overlay') }}</span>
            <p class="text-xs text-dimmed">{{ t('settings.appearance.panels.overlayHint') }}</p>
          </div>
          <UTooltip
            :text="t('settings.appearance.panels.overlayLocked')"
            :disabled="!overlayLocked"
            :content="{ side: 'left' }"
          >
            <span class="mt-0.5 inline-flex shrink-0">
              <USwitch
                :model-value="overlayActive"
                :disabled="overlayLocked"
                size="sm"
                @update:model-value="panelOverlay = $event"
              />
            </span>
          </UTooltip>
        </div>
        <div class="flex items-start justify-between gap-2">
          <div class="min-w-0">
            <span class="text-xs text-muted">{{ t('settings.appearance.panels.resizable') }}</span>
            <p class="text-xs text-dimmed">{{ t('settings.appearance.panels.resizableHint') }}</p>
          </div>
          <USwitch v-model="panelResizable" size="sm" class="mt-0.5 shrink-0" />
        </div>
      </div>
    </SettingsAppearanceSection>
  </div>
</template>

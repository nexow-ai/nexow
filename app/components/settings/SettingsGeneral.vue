<script setup lang="ts">
// The General tab body: app language (i18n), color mode + canvas/panel behavior
// (the theme LOOK itself lives in the Themes tab next door), and the default AI models
// every chat, widget and the Copilot start from (each can switch at any time).

import { useAiDefaults } from '~/composables/ai/useAiModel'

const { t, locale, locales } = useI18n({ useScope: 'global' })
const auth = useAuth()
const { openConnectorsTab } = useVenueConnectorLink()
const aiDefaults = useAiDefaults()
const { prefs, setMode: setColorMode } = useAppearance()
const { label: uiZoomLabel, canZoomIn, canZoomOut, zoomIn, zoomOut, resetZoom } = useUiZoom()

function fixedShortcutKbds(key: string): string[] {
  const row = FIXED_SHORTCUTS.find(s => s.key === key)
  return row ? [...row.kbds] : []
}
const { panelSwitcher, panelOverlay, panelResizable, panelSameSize, switcherActive, switcherLocked, overlayActive, overlayLocked } = usePanelBehavior()
const { resizeNeighbors } = useWidgetBehavior()
const { urlSync } = useUrlBehavior()
const { sharePerformance } = useSharePerformance()
const { openThemes } = useThemesPanel()
const { restart: replayOnboarding } = useOnboarding()
const { settingsOpen } = useSettings()
const { tipsEnabled } = useTips()
const linkOpensWidget = useLinkOpensWidget()
const { seeding: seedingExamples } = useStarterPack()

/** Replaying the tour needs the chrome to itself — the robot opens and closes the
 *  panels as it goes, and it would immediately close this one anyway. */
function replayTour() {
  settingsOpen.value = false
  replayOnboarding()
}

/** The built-in examples on demand — for accounts that predate the pack, for anyone
 *  who skipped them at setup, and for anyone who wants another category. Opens the
 *  same category grid the onboarding shows; the modal seeds and lands them on it. */
const examplesOpen = ref(false)
/** Mounted on first open and kept, so closing still animates out. */
const examplesMounted = ref(false)
function openExamples() {
  examplesMounted.value = true
  examplesOpen.value = true
}
function onExamplesAdded() {
  settingsOpen.value = false
}

// --- color mode ---
const colorModeItems = computed(() => [
  { value: 'light', label: t('settings.appearance.light'), icon: 'i-lucide-sun' },
  { value: 'dark', label: t('settings.appearance.dark'), icon: 'i-lucide-moon' },
  { value: 'system', label: t('settings.appearance.system'), icon: 'i-lucide-monitor' }
])

// --- language ---
const localePref = useLocalePreference()
const localeItems = computed(() =>
  (locales.value as { code: string, name?: string }[]).map(l => ({ label: l.name ?? l.code, value: l.code }))
)
const selectedLocale = computed({
  get: () => locale.value,
  // Through the account preference so the choice follows the account to other devices.
  set: (code: string) => { void localePref.choose(code) }
})

</script>

<template>
  <!-- One column of grouped cards, the same shape as Security and This device:
       a heading per group, one row per setting (name + one line on the left,
       its control on the right). It used to be a two-column wall of tiny text
       with the switches floating above their own titles. -->
  <div class="mx-auto flex w-full max-w-3xl flex-col gap-6 p-2">
    <!-- Language and display -->
    <section class="flex flex-col gap-2">
      <h3 class="settings-heading">
        <UIcon name="i-lucide-languages" class="size-4 text-muted" />
        {{ t('settings.general.sections.display') }}
      </h3>
      <div class="settings-card divide-y divide-default">
        <SettingsOptionRow :title="$t('settings.general.language.title')" :description="$t('settings.general.language.hint')">
          <USelect v-model="selectedLocale" :items="localeItems" size="sm" class="w-44" />
        </SettingsOptionRow>
        <!-- Color mode; the full look (colors, fonts, radius, …) is themed in the Themes tab -->
        <SettingsOptionRow :title="t('settings.appearance.mode')" :description="t('settings.appearance.themesMoved')">
          <template #note>
            <UButton
              :label="t('settings.appearance.openThemesPanel')"
              icon="i-lucide-swatch-book"
              size="xs"
              color="primary"
              variant="link"
              class="-ms-1.5 mt-1 px-1.5"
              @click="openThemes()"
            />
          </template>
          <UiSegmentedControl
            :model-value="prefs.mode"
            :items="colorModeItems"
            @update:model-value="setColorMode($event as 'light' | 'dark' | 'system')"
          />
        </SettingsOptionRow>
        <!-- Interface zoom: whole-app scale (browser-zoom equivalent) -->
        <SettingsOptionRow :title="t('settings.appearance.zoom.label')" :description="t('settings.appearance.zoom.hint')">
          <div class="flex items-center gap-0.5">
            <UTooltip :text="t('settings.appearance.zoom.zoomOut')" :kbds="fixedShortcutKbds('zoom-out')">
              <UButton
                icon="i-lucide-minus"
                size="xs"
                color="neutral"
                variant="subtle"
                square
                :disabled="!canZoomOut"
                :aria-label="t('settings.appearance.zoom.zoomOut')"
                @click="zoomOut"
              />
            </UTooltip>
            <UTooltip :text="t('settings.appearance.zoom.reset')" :kbds="fixedShortcutKbds('zoom-reset')">
              <UButton
                size="xs"
                color="neutral"
                variant="ghost"
                class="min-w-12 justify-center tabular-nums"
                :aria-label="t('settings.appearance.zoom.reset')"
                @click="resetZoom"
              >
                {{ uiZoomLabel }}
              </UButton>
            </UTooltip>
            <UTooltip :text="t('settings.appearance.zoom.zoomIn')" :kbds="fixedShortcutKbds('zoom-in')">
              <UButton
                icon="i-lucide-plus"
                size="xs"
                color="neutral"
                variant="subtle"
                square
                :disabled="!canZoomIn"
                :aria-label="t('settings.appearance.zoom.zoomIn')"
                @click="zoomIn"
              />
            </UTooltip>
          </div>
        </SettingsOptionRow>
      </div>
    </section>

    <!-- Workspace behaviour: links, canvas, panels, address bar -->
    <section class="flex flex-col gap-2">
      <h3 class="settings-heading">
        <UIcon name="i-lucide-layout-dashboard" class="size-4 text-muted" />
        {{ t('settings.general.sections.workspace') }}
      </h3>
      <div class="settings-card divide-y divide-default">
        <!-- A per-device behaviour switch, not part of the theme snapshot — installing
             someone's theme must not change what your links do. -->
        <SettingsOptionRow
          :title="t('settings.general.links.openAsWidget')"
          :description="linkOpensWidget ? t('settings.general.links.hint') : t('settings.general.links.offHint')"
        >
          <USwitch v-model="linkOpensWidget" :aria-label="t('settings.general.links.openAsWidget')" />
        </SettingsOptionRow>
        <SettingsOptionRow :title="t('settings.appearance.canvas.resizeNeighbors')" :description="t('settings.appearance.canvas.resizeNeighborsHint')">
          <USwitch v-model="resizeNeighbors" :aria-label="t('settings.appearance.canvas.resizeNeighbors')" />
        </SettingsOptionRow>
        <SettingsOptionRow :title="t('settings.appearance.panels.switcher')" :description="t('settings.appearance.panels.switcherHint')">
          <!-- Forced on + locked on small screens; the tooltip explains why. -->
          <UTooltip
            :text="t('settings.appearance.panels.switcherLocked')"
            :disabled="!switcherLocked"
            :content="{ side: 'left' }"
          >
            <span class="inline-flex">
              <USwitch
                :model-value="switcherActive"
                :disabled="switcherLocked"
                :aria-label="t('settings.appearance.panels.switcher')"
                @update:model-value="panelSwitcher = $event"
              />
            </span>
          </UTooltip>
        </SettingsOptionRow>
        <SettingsOptionRow :title="t('settings.appearance.panels.overlay')" :description="t('settings.appearance.panels.overlayHint')">
          <UTooltip
            :text="t('settings.appearance.panels.overlayLocked')"
            :disabled="!overlayLocked"
            :content="{ side: 'left' }"
          >
            <span class="inline-flex">
              <USwitch
                :model-value="overlayActive"
                :disabled="overlayLocked"
                :aria-label="t('settings.appearance.panels.overlay')"
                @update:model-value="panelOverlay = $event"
              />
            </span>
          </UTooltip>
        </SettingsOptionRow>
        <SettingsOptionRow :title="t('settings.appearance.panels.resizable')" :description="t('settings.appearance.panels.resizableHint')">
          <USwitch v-model="panelResizable" :aria-label="t('settings.appearance.panels.resizable')" />
        </SettingsOptionRow>
        <SettingsOptionRow :title="t('settings.appearance.panels.sameSize')" :description="t('settings.appearance.panels.sameSizeHint')">
          <USwitch v-model="panelSameSize" :aria-label="t('settings.appearance.panels.sameSize')" />
        </SettingsOptionRow>
        <!-- Address bar: mirror the app's location as query params, or keep it clean -->
        <SettingsOptionRow
          :title="t('settings.general.urlSync.enabled')"
          :description="urlSync ? t('settings.general.urlSync.hint') : t('settings.general.urlSync.hintOff')"
        >
          <USwitch v-model="urlSync" :aria-label="t('settings.general.urlSync.enabled')" />
        </SettingsOptionRow>
      </div>
    </section>

    <!-- Default AI models (text / image / video); every surface can switch from them. -->
    <section class="flex flex-col gap-2">
      <h3 class="settings-heading">
        <UIcon name="i-lucide-sparkles" class="size-4 text-muted" />
        {{ t('settings.general.ai.title') }}
      </h3>
      <p class="px-1 text-sm text-muted">{{ t('settings.general.ai.hint') }}</p>
      <div class="settings-card divide-y divide-default">
        <SettingsOptionRow
          v-for="category in (['text', 'image', 'video'] as const)"
          :key="category"
          :title="t(`settings.general.ai.${category}`)"
        >
          <AiModelSelect v-model="aiDefaults[category].value" :category="category" class="w-56" />
        </SettingsOptionRow>
        <SettingsOptionRow :title="t('settings.general.ai.openConnectors')" :description="t('settings.general.ai.keysHint')">
          <UButton
            :label="t('settings.general.ai.openConnectors')"
            icon="i-lucide-key-round"
            size="sm"
            color="neutral"
            variant="outline"
            @click="openConnectorsTab('ai')"
          />
        </SettingsOptionRow>
      </div>
    </section>

    <!-- Help and discovery: the tour, the examples, the tips -->
    <section class="flex flex-col gap-2">
      <h3 class="settings-heading">
        <UIcon name="i-lucide-life-buoy" class="size-4 text-muted" />
        {{ t('settings.general.sections.help') }}
      </h3>
      <div class="settings-card divide-y divide-default">
        <!-- Guided tour: meet NEXO again (AccountOnboardingTour hosts the flow) -->
        <SettingsOptionRow :title="t('account.onboarding.replay.title')" :description="t('account.onboarding.replay.hint')">
          <UButton
            :label="t('account.onboarding.replay.action')"
            icon="i-lucide-bot"
            size="sm"
            color="neutral"
            variant="outline"
            @click="replayTour"
          />
        </SettingsOptionRow>
        <!-- The built-in examples, by category, with the chats that built them -->
        <SettingsOptionRow :title="t('account.starterPack.settingsTitle')" :description="t('account.starterPack.settingsHint')">
          <UButton
            :label="t('account.starterPack.settingsAction')"
            icon="i-lucide-sparkles"
            size="sm"
            color="neutral"
            variant="outline"
            :loading="seedingExamples"
            @click="openExamples"
          />
        </SettingsOptionRow>
        <!-- Product tips: periodic toasts; can be turned off from a tip, reactivated here -->
        <SettingsOptionRow
          :title="t('settings.general.tips.enabled')"
          :description="tipsEnabled ? t('settings.general.tips.hint') : t('settings.general.tips.reactivate')"
        >
          <USwitch v-model="tipsEnabled" :aria-label="t('settings.general.tips.enabled')" />
        </SettingsOptionRow>
      </div>
      <LazyAccountTemplateCategoriesModal v-if="examplesMounted" v-model:open="examplesOpen" @added="onExamplesAdded" />
    </section>

    <!-- Privacy: anonymous performance samples (boot timings, Web Vitals, device buckets).
         On by default but gated on the cookie notice and off in privacy mode; see
         docs/performance-telemetry.md. -->
    <section class="flex flex-col gap-2">
      <h3 class="settings-heading">
        <UIcon name="i-lucide-shield" class="size-4 text-muted" />
        {{ t('settings.general.sections.privacy') }}
      </h3>
      <div class="settings-card divide-y divide-default">
        <SettingsOptionRow
          :title="t('settings.general.performance.enabled')"
          :description="sharePerformance ? t('settings.general.performance.hint') : t('settings.general.performance.hintOff')"
        >
          <USwitch v-model="sharePerformance" :aria-label="t('settings.general.performance.enabled')" />
        </SettingsOptionRow>
      </div>
    </section>

    <!-- Backup & restore -->
    <SettingsBackup />

    <!-- Official community profiles -->
    <SettingsSocials />

    <!-- Report a bug + version / Beta -->
    <SettingsAbout />

    <!-- Danger zone: delete the account for real (signed-in accounts only) -->
    <SettingsDangerZone v-if="auth.isAuthenticated.value" />
  </div>
</template>

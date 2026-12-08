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
const settingsPage = usePanelPage()
const { tipsEnabled } = useTips()
const linkOpensWidget = useLinkOpensWidget()
const { seeding: seedingExamples } = useStarterPack()

/** Replaying the tour needs the chrome to itself — the robot opens and closes the
 *  panels as it goes, and it would immediately close this one anyway. */
function replayTour() {
  settingsOpen.value = false
  // The tour walks the canvas: from the /settings page, go there first.
  if (settingsPage.page) void Promise.resolve(navigateTo('/')).then(() => replayOnboarding())
  else replayOnboarding()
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
  // The examples land on the canvas: from the /settings page, show them there.
  if (settingsPage.page) void navigateTo('/')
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
  <div class="panel-page-sections p-2">
    <!-- Language -->
    <section class="mb-3">
      <div class="px-1 pb-1.5 pt-1 text-xs font-medium text-muted">{{ $t('settings.general.language.title') }}</div>
      <div class="px-1">
        <USelect v-model="selectedLocale" :items="localeItems" size="xs" class="w-full" />
        <p class="pt-1.5 text-xs text-dimmed">{{ $t('settings.general.language.hint') }}</p>
      </div>
    </section>

    <!-- Guided tour: meet NEXO again (AccountOnboardingTour hosts the flow) -->
    <section class="mb-3">
      <div class="px-1 pb-1.5 pt-1 text-xs font-medium text-muted">{{ t('account.onboarding.replay.title') }}</div>
      <div class="flex items-start justify-between gap-2 px-1">
        <p class="min-w-0 text-xs text-dimmed">{{ t('account.onboarding.replay.hint') }}</p>
        <UButton
          :label="t('account.onboarding.replay.action')"
          icon="i-lucide-bot"
          size="xs"
          color="neutral"
          variant="soft"
          class="shrink-0"
          @click="replayTour"
        />
      </div>
    </section>

    <!-- The built-in examples, by category, with the chats that built them -->
    <section class="mb-3">
      <div class="px-1 pb-1.5 pt-1 text-xs font-medium text-muted">{{ t('account.starterPack.settingsTitle') }}</div>
      <div class="flex items-start justify-between gap-2 px-1">
        <p class="min-w-0 text-xs text-dimmed">{{ t('account.starterPack.settingsHint') }}</p>
        <UButton
          :label="t('account.starterPack.settingsAction')"
          icon="i-lucide-sparkles"
          size="xs"
          color="neutral"
          variant="soft"
          class="shrink-0"
          :loading="seedingExamples"
          @click="openExamples"
        />
      </div>
      <LazyAccountTemplateCategoriesModal v-if="examplesMounted" v-model:open="examplesOpen" @added="onExamplesAdded" />
    </section>

    <!-- Product tips: periodic toasts; can be turned off from a tip, reactivated here -->
    <section class="mb-3">
      <div class="px-1 pb-1.5 pt-1 text-xs font-medium text-muted">{{ t('settings.general.tips.title') }}</div>
      <div class="flex items-start justify-between gap-2 px-1">
        <div class="min-w-0">
          <span class="text-xs text-muted">{{ t('settings.general.tips.enabled') }}</span>
          <p class="text-xs text-dimmed">
            {{ tipsEnabled ? t('settings.general.tips.hint') : t('settings.general.tips.reactivate') }}
          </p>
        </div>
        <USwitch v-model="tipsEnabled" size="sm" class="mt-0.5 shrink-0" />
      </div>
    </section>

    <!-- Links inside widgets. A per-device behaviour switch, not part of the theme
         snapshot — installing someone's theme must not change what your links do. -->
    <section class="mb-3">
      <div class="px-1 pb-1.5 pt-1 text-xs font-medium text-muted">{{ t('settings.general.links.title') }}</div>
      <div class="flex items-start justify-between gap-2 px-1">
        <div class="min-w-0">
          <span class="text-xs text-muted">{{ t('settings.general.links.openAsWidget') }}</span>
          <p class="text-xs text-dimmed">
            {{ linkOpensWidget ? t('settings.general.links.hint') : t('settings.general.links.offHint') }}
          </p>
        </div>
        <USwitch
          v-model="linkOpensWidget"
          size="sm"
          class="mt-0.5 shrink-0"
          :aria-label="t('settings.general.links.openAsWidget')"
        />
      </div>
    </section>

    <!-- Color mode; the full look (colors, fonts, radius, …) is themed in the Themes tab -->
    <section class="mb-3">
      <div class="px-1 pb-1.5 pt-1 text-xs font-medium text-muted">{{ t('settings.appearance.mode') }}</div>
      <div class="px-1">
        <UiSegmentedControl
          :model-value="prefs.mode"
          :items="colorModeItems"
          @update:model-value="setColorMode($event as 'light' | 'dark' | 'system')"
        />
        <div class="flex items-start justify-between gap-2 pt-2">
          <p class="min-w-0 text-xs text-dimmed">{{ t('settings.appearance.themesMoved') }}</p>
          <UButton
            :label="t('settings.appearance.openThemesPanel')"
            icon="i-lucide-swatch-book"
            size="xs"
            color="neutral"
            variant="subtle"
            class="shrink-0"
            @click="openThemes()"
          />
        </div>
      </div>
    </section>

    <!-- Interface zoom: whole-app scale, ±25% steps (browser-zoom equivalent) -->
    <section class="mb-3">
      <div class="px-1 pb-1.5 pt-1 text-xs font-medium text-muted">{{ t('settings.appearance.zoom.title') }}</div>
      <div class="flex items-start justify-between gap-2 px-1">
        <div class="min-w-0">
          <span class="text-xs text-muted">{{ t('settings.appearance.zoom.label') }}</span>
          <p class="text-xs text-dimmed">{{ t('settings.appearance.zoom.hint') }}</p>
        </div>
        <div class="mt-0.5 flex shrink-0 items-center gap-0.5">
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
              class="min-w-12 tabular-nums"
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
      </div>
    </section>

    <!-- Canvas (widget interaction behavior) -->
    <section class="mb-3">
      <div class="px-1 pb-1.5 pt-1 text-xs font-medium text-muted">{{ t('settings.appearance.canvas.title') }}</div>
      <div class="flex flex-col gap-2 px-1">
        <div class="flex items-start justify-between gap-2">
          <div class="min-w-0">
            <span class="text-xs text-muted">{{ t('settings.appearance.canvas.resizeNeighbors') }}</span>
            <p class="text-xs text-dimmed">{{ t('settings.appearance.canvas.resizeNeighborsHint') }}</p>
          </div>
          <USwitch v-model="resizeNeighbors" size="sm" class="mt-0.5 shrink-0" />
        </div>
      </div>
    </section>

    <!-- Panels (behavior: one-at-a-time / overlay / resizable / same-size) -->
    <section class="mb-3">
      <div class="px-1 pb-1.5 pt-1 text-xs font-medium text-muted">{{ t('settings.appearance.panels.title') }}</div>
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
        <div class="flex items-start justify-between gap-2">
          <div class="min-w-0">
            <span class="text-xs text-muted">{{ t('settings.appearance.panels.sameSize') }}</span>
            <p class="text-xs text-dimmed">{{ t('settings.appearance.panels.sameSizeHint') }}</p>
          </div>
          <USwitch v-model="panelSameSize" size="sm" class="mt-0.5 shrink-0" />
        </div>
      </div>
    </section>

    <!-- Address bar: mirror the app's location as query params, or keep it clean -->
    <section class="mb-3">
      <div class="px-1 pb-1.5 pt-1 text-xs font-medium text-muted">{{ t('settings.general.urlSync.title') }}</div>
      <div class="flex items-start justify-between gap-2 px-1">
        <div class="min-w-0">
          <span class="text-xs text-muted">{{ t('settings.general.urlSync.enabled') }}</span>
          <p class="text-xs text-dimmed">
            {{ urlSync ? t('settings.general.urlSync.hint') : t('settings.general.urlSync.hintOff') }}
          </p>
        </div>
        <USwitch v-model="urlSync" size="sm" class="mt-0.5 shrink-0" />
      </div>
    </section>

    <!-- Anonymous performance samples (boot timings, Web Vitals, device buckets). On by default
         but gated on the cookie notice and off in privacy mode; see docs/performance-telemetry.md. -->
    <section class="mb-3">
      <div class="px-1 pb-1.5 pt-1 text-xs font-medium text-muted">{{ t('settings.general.performance.title') }}</div>
      <div class="flex items-start justify-between gap-2 px-1">
        <div class="min-w-0">
          <span class="text-xs text-muted">{{ t('settings.general.performance.enabled') }}</span>
          <p class="text-xs text-dimmed">
            {{ sharePerformance ? t('settings.general.performance.hint') : t('settings.general.performance.hintOff') }}
          </p>
        </div>
        <USwitch
          v-model="sharePerformance"
          size="sm"
          class="mt-0.5 shrink-0"
          :aria-label="t('settings.general.performance.enabled')"
        />
      </div>
    </section>

    <!-- Default AI models (text / image / video); every surface can switch from them. -->
    <section class="mb-3">
      <div class="px-1 pb-1.5 pt-1 text-xs font-medium text-muted">{{ t('settings.general.ai.title') }}</div>
      <p class="px-1 pb-2 text-xs text-dimmed">{{ t('settings.general.ai.hint') }}</p>
      <div class="flex flex-col gap-2 px-1">
        <div v-for="category in (['text', 'image', 'video'] as const)" :key="category" class="flex items-center justify-between gap-2">
          <span class="text-xs text-highlighted">{{ t(`settings.general.ai.${category}`) }}</span>
          <AiModelSelect v-model="aiDefaults[category].value" :category="category" class="w-56 max-w-[60%]" />
        </div>
      </div>
      <div class="mt-2 flex items-start justify-between gap-2 px-1">
        <p class="min-w-0 text-[11px] text-dimmed">{{ t('settings.general.ai.keysHint') }}</p>
        <UButton
          :label="t('settings.general.ai.openConnectors')"
          icon="i-lucide-key-round"
          size="xs"
          color="neutral"
          variant="subtle"
          class="shrink-0"
          @click="openConnectorsTab('ai')"
        />
      </div>
    </section>

    <!-- Backup & restore -->
    <SettingsBackup />

    <!-- Official community profiles -->
    <SettingsSocials />

    <!-- Report a bug + version / Testnet -->
    <SettingsAbout />

    <!-- Danger zone: delete the account for real (signed-in accounts only) -->
    <SettingsDangerZone v-if="auth.isAuthenticated.value" />
  </div>
</template>

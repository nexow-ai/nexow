<script setup lang="ts">
// The General tab body: app language (i18n), color mode + canvas/panel behavior
// (the theme LOOK itself lives in the Themes panel) and the AI provider mode.
//
// "Private" mode lets the user run codegen with their own Anthropic key, straight
// from the browser (see useApiKey / useAnthropicStream). "Platform" mode uses
// Nexow's server-side keys and requires sign-in.

import { CODEGEN_MODELS } from '~/codegen/config'

const { t, locale, locales, setLocale } = useI18n({ useScope: 'global' })
const auth = useAuth()
const { mode, model, apiKey, hasKey, setMode, setModel, setKey, clearKey, validateKey } = useApiKey()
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
const { themesOpen } = useThemesPanel()
const { restart: replayOnboarding } = useOnboarding()
const { settingsOpen } = useSettings()
const { tipsEnabled } = useTips()
const linkOpensWidget = useLinkOpensWidget()
const { seedStarterPack, seeding: seedingExamples } = useStarterPack()
const { setActiveWorkspace } = useDashboards()
const toast = useToast()

/** Replaying the tour needs the chrome to itself — the robot opens and closes the
 *  panels as it goes, and it would immediately close this one anyway. */
function replayTour() {
  settingsOpen.value = false
  replayOnboarding()
}

/** Add the built-in examples on demand — for accounts that predate the pack, and for
 *  anyone who deleted the workspace and wants it back. Forced: they asked for it, so
 *  neither the once-per-account flag nor a canvas already in use should refuse them. */
async function addExamples() {
  const workspaceId = await seedStarterPack({ force: true })
  if (!workspaceId) {
    toast.add({ title: t('account.starterPack.addFailed'), icon: 'i-lucide-triangle-alert', color: 'error' })
    return
  }
  // Land them on it: adding ten widgets they can't see is indistinguishable from
  // nothing happening.
  settingsOpen.value = false
  setActiveWorkspace(workspaceId)
  toast.add({ title: t('account.starterPack.added'), icon: 'i-lucide-check', color: 'primary' })
}

// --- color mode ---
const colorModeItems = computed(() => [
  { value: 'light', label: t('settings.appearance.light'), icon: 'i-lucide-sun' },
  { value: 'dark', label: t('settings.appearance.dark'), icon: 'i-lucide-moon' },
  { value: 'system', label: t('settings.appearance.system'), icon: 'i-lucide-monitor' }
])

// --- language ---
const localeItems = computed(() =>
  (locales.value as { code: string, name?: string }[]).map(l => ({ label: l.name ?? l.code, value: l.code }))
)
const selectedLocale = computed({
  get: () => locale.value,
  set: (code: string) => { setLocale(code as typeof locale.value) }
})

// --- model ---
const modelItems = CODEGEN_MODELS.map(m => ({ label: m.label, value: m.id }))
const selectedModel = computed({
  get: () => model.value,
  set: (id: string) => { setModel(id) }
})
const modelHint = computed(() => CODEGEN_MODELS.find(m => m.id === model.value)?.hint ?? '')

// --- AI key ---
const keyDraft = ref('')
const busy = ref(false)
const testState = ref<'idle' | 'ok' | 'fail'>('idle')
const testError = ref('')
const justSaved = ref(false)

// Mirror the stored key (it's the user's own, already in this browser's
// IndexedDB) into the field so a saved key renders as dots instead of looking
// empty after a refresh. Hydration is async; the !keyDraft guard avoids
// clobbering anything the user is mid-typing.
watch(apiKey, (val) => { if (val && !keyDraft.value) keyDraft.value = val }, { immediate: true })

watch(keyDraft, () => { testState.value = 'idle'; testError.value = '' })

// Nothing to save when the field is empty or matches the stored key verbatim.
const canSave = computed(() => {
  const v = keyDraft.value.trim()
  return !!v && v !== apiKey.value
})

async function save() {
  busy.value = true
  try {
    await setKey(keyDraft.value)
    // Keep the (trimmed) key in the field so it stays shown as dots.
    keyDraft.value = keyDraft.value.trim()
    justSaved.value = true
    setTimeout(() => { justSaved.value = false }, 1500)
  } finally {
    busy.value = false
  }
}

async function clear() {
  busy.value = true
  try {
    await clearKey()
    keyDraft.value = ''
    testState.value = 'idle'
  } finally {
    busy.value = false
  }
}

async function test() {
  busy.value = true
  testState.value = 'idle'
  testError.value = ''
  try {
    await validateKey(keyDraft.value.trim() || undefined)
    testState.value = 'ok'
  } catch (e) {
    testState.value = 'fail'
    testError.value = e instanceof Error ? e.message : String(e)
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <div class="p-2">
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

    <!-- The built-in examples: ten finished widgets with the chats that built them -->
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
          @click="addExamples"
        />
      </div>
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

    <!-- Color mode; the full look (colors, fonts, radius, …) is themed in the Themes panel -->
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
            @click="themesOpen = true"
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

    <!-- AI provider -->
    <section class="mb-3">
      <div class="px-1 pb-1.5 pt-1 text-xs font-medium text-muted">{{ $t('settings.general.ai.title') }}</div>

      <!-- Mode selector -->
      <div class="flex flex-col gap-1 px-1">
        <button
          type="button"
          class="flex items-start gap-2 rounded-md border px-2 py-1.5 text-left transition-colors"
          :class="mode === 'private' ? 'border-primary bg-primary/5' : 'border-default hover:bg-elevated'"
          @click="setMode('private')"
        >
          <UIcon
            :name="mode === 'private' ? 'i-lucide-circle-check' : 'i-lucide-circle'"
            class="mt-0.5 size-4 shrink-0"
            :class="mode === 'private' ? 'text-primary' : 'text-dimmed'"
          />
          <span class="flex flex-col">
            <span class="text-sm text-highlighted">{{ $t('settings.general.ai.modePrivate') }}</span>
            <span class="text-xs text-muted">{{ $t('settings.general.ai.modePrivateHint') }}</span>
          </span>
        </button>

        <button
          type="button"
          :disabled="!auth.isAuthenticated.value"
          class="flex items-start gap-2 rounded-md border px-2 py-1.5 text-left transition-colors"
          :class="[
            mode === 'platform'
              ? 'border-primary bg-primary/5'
              : auth.isAuthenticated.value
                ? 'border-default hover:bg-elevated'
                : 'border-dashed border-default opacity-60',
          ]"
          @click="setMode('platform')"
        >
          <UiNexowMarkIcon class="mt-0.5" />
          <span class="flex flex-col">
            <span class="text-sm" :class="mode === 'platform' || auth.isAuthenticated.value ? 'text-highlighted' : 'text-muted'">
              {{ $t('settings.general.ai.modePlatform') }}
            </span>
            <span class="text-xs" :class="mode === 'platform' ? 'text-muted' : 'text-dimmed'">
              {{ auth.isAuthenticated.value ? $t('settings.general.ai.modePlatformHint') : $t('settings.general.ai.modePlatformSoon') }}
            </span>
          </span>
        </button>
      </div>

      <!-- Model (both modes) -->
      <div class="mt-2 flex flex-col gap-2 px-1">
        <label class="text-xs font-medium text-muted" for="anthropic-model">
          {{ $t('settings.general.ai.modelLabel') }}
        </label>
        <USelect id="anthropic-model" v-model="selectedModel" :items="modelItems" size="xs" class="w-full" />
        <p class="-mt-1 text-xs text-dimmed">{{ modelHint }}</p>
      </div>

      <!-- API key entry (private mode only) -->
      <div v-if="mode === 'private'" class="mt-2 flex flex-col gap-2 px-1">
        <label class="mt-1 text-xs font-medium text-muted" for="anthropic-key">
          {{ $t('settings.general.ai.keyLabel') }}
        </label>
        <UInput
          id="anthropic-key"
          v-model="keyDraft"
          type="password"
          autocomplete="off"
          :placeholder="$t('settings.general.ai.keyPlaceholder')"
          size="xs"
          class="w-full font-mono"
        />

        <div class="flex flex-wrap items-center gap-1">
          <UButton
            :label="$t('settings.general.ai.save')"
            icon="i-lucide-check"
            size="xs"
            color="primary"
            variant="solid"
            :loading="busy"
            :disabled="!canSave"
            @click="save"
          />
          <UButton
            :label="$t('settings.general.ai.test')"
            icon="i-lucide-plug"
            size="xs"
            color="neutral"
            variant="subtle"
            :loading="busy"
            :disabled="!keyDraft.trim() && !hasKey"
            @click="test"
          />
          <UButton
            v-if="hasKey"
            :label="$t('settings.general.ai.clear')"
            icon="i-lucide-trash-2"
            size="xs"
            color="error"
            variant="ghost"
            :disabled="busy"
            @click="clear"
          />
        </div>

        <!-- Status line -->
        <p v-if="justSaved" class="flex items-center gap-1 text-xs text-primary">
          <UIcon name="i-lucide-check" class="size-3.5" /> {{ $t('settings.general.ai.saved') }}
        </p>
        <p v-else-if="testState === 'ok'" class="flex items-center gap-1 text-xs text-success">
          <UIcon name="i-lucide-circle-check" class="size-3.5" /> {{ $t('settings.general.ai.testOk') }}
        </p>
        <p v-else-if="testState === 'fail'" class="flex items-center gap-1 text-xs text-error">
          <UIcon name="i-lucide-circle-x" class="size-3.5 shrink-0" />
          <span>{{ $t('settings.general.ai.testFail') }}<template v-if="testError">: {{ testError }}</template></span>
        </p>
        <p v-else-if="hasKey" class="flex items-center gap-1 text-xs text-muted">
          <UIcon name="i-lucide-key-round" class="size-3.5" /> {{ $t('settings.general.ai.stored') }}
        </p>

        <p class="text-xs text-dimmed">{{ $t('settings.general.ai.privacyNote') }}</p>
        <a
          href="https://console.anthropic.com/settings/keys"
          target="_blank"
          rel="noopener noreferrer"
          class="inline-flex w-fit items-center gap-1 text-xs text-primary hover:underline"
        >
          {{ $t('settings.general.ai.getKey') }}
          <UIcon name="i-lucide-external-link" class="size-3" />
        </a>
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

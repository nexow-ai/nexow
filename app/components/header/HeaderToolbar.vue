<script setup lang="ts">
// The configurable fast-action toolbar that lives in the draggable dock. Owns the
// action descriptors only; the right-click show/hide + dock menu belongs to the dock
// wrapper (HeaderToolbarDock). Visible actions always render inline — users dock the
// tray and hide tools themselves, so the header's responsive collapse never merges
// this strip into a popover.
//
// `edge` names the ring edge the dock sits on: it drives the layout axis (vertical on
// left/right) and which way tooltips/popovers open (toward the canvas interior).
import type { ToolbarEdge } from '~/composables/ui-chrome/useToolbarPosition'
import { LAYOUT_STYLES, type LayoutStyle } from '~/utils/dashboard/autoLayout'
import { formatElapsed } from '~/capture/recorderLimits'
import type { RecordScope } from '~/composables/ui-chrome/useScreenRecorder'

const props = withDefaults(defineProps<{ edge?: ToolbarEdge }>(), { edge: 'top' })

const vertical = computed(() => props.edge === 'left' || props.edge === 'right')
const menuSide = computed(
  () => (({ top: 'bottom', bottom: 'top', left: 'right', right: 'left' }) as const)[props.edge]
)

const {
  addWidget,
  applyAutoLayout,
  toggleLock,
  activeDashboard,
  undo,
  redo,
  canUndo,
  canRedo
} = useDashboards()
const { kbdsFor } = useShortcutConfig()
const { t } = useI18n({ useScope: 'global' })
const toast = useToast()
const screenCapture = useScreenCapture()
const recorder = useScreenRecorder()
const communityCompose = useCommunityCompose()

const colorMode = useColorMode()
const { toggleMode } = useAppearance()
const isDark = computed(() => colorMode.value === 'dark')
const capturingScreenshot = ref(false)
const screenshotToastId = ref<string | number | null>(null)

const { isVisible, visibleActions } = useToolbar()
const quickInsert = useQuickInsert()
const { lock, unlock } = useHeaderResponsive()
const { rerenderAll } = useWidgetRerender()

interface ToolbarButton {
  id: string
  icon: string
  tooltip: string
  kbds: string[]
  color: 'primary' | 'neutral' | 'error'
  variant: 'solid' | 'ghost'
  disabled?: boolean
  active?: boolean
  /** Spin the icon once — the visible receipt that widgets were re-booted. */
  spinning?: boolean
  /** The button opens this popover instead of firing onClick. */
  popover?: 'layout' | 'capture'
  onClick: () => unknown
}

// ---- Layout tool -----------------------------------------------------------
// Rearranges the whole screen into a full-bleed composition (see
// utils/dashboard/autoLayout). One undo step, so trying a style costs nothing.
const layoutOpen = ref(false)

/** Top-level boxes on the active screen — nothing to arrange below two. */
const arrangeableCount = computed(() => {
  const d = activeDashboard.value
  if (!d) return 0
  return (
    d.widgets.filter(w => !w.groupId).length
    + (d.groups?.length ?? 0)
    + (d.boardElements?.length ?? 0)
  )
})

function runLayout(style: LayoutStyle) {
  layoutOpen.value = false
  applyAutoLayout(style)
}

// ---- Refresh all -----------------------------------------------------------
// Re-boots every widget iframe on the active screen (same counter WidgetBox
// and GroupBox bump for a single box). Disabled with nothing to restart.
const widgetCount = computed(() => activeDashboard.value?.widgets.length ?? 0)
const refreshSpinning = ref(false)
let refreshSpinTimer: ReturnType<typeof setTimeout> | null = null

function refreshAllWidgets() {
  const widgets = activeDashboard.value?.widgets ?? []
  if (!widgets.length) return
  rerenderAll(widgets.map(w => w.id))
  refreshSpinning.value = true
  if (refreshSpinTimer) clearTimeout(refreshSpinTimer)
  refreshSpinTimer = setTimeout(() => { refreshSpinning.value = false; refreshSpinTimer = null }, 620)
}

// ---- Capture tool ----------------------------------------------------------
// One camera button covering a still and a recording. The popover exists because
// recording has pre-flight choices a bare click can't express.
const captureOpen = ref(false)

/** Options whose device this browser doesn't have are shown, disabled, with the
 *  reason — a missing switch reads as a bug, a disabled one reads as the truth. */
const { isSupported } = useNativeCapabilities()
const canRecord = computed(() => recorder.supported.value)
const canUseCamera = computed(() => isSupported('camera'))
const canUseMic = computed(() => isSupported('microphone'))

/** What a recording keeps in frame. Labels and hints live in i18n by value. */
const RECORD_SCOPES = [
  { value: 'canvas', icon: 'i-lucide-layout-dashboard' },
  { value: 'tab', icon: 'i-lucide-app-window' },
  { value: 'screen', icon: 'i-lucide-monitor' }
] as const satisfies readonly { value: RecordScope, icon: string }[]

function startRecording() {
  captureOpen.value = false
  void recorder.start()
}

function shootFromPopover() {
  captureOpen.value = false
  void takeScreenshot()
}

function screenshotErrorKey(error: unknown): 'unsupported' | 'failed' | 'cancelled' {
  if (error instanceof Error && (error.message === 'unsupported' || error.message === 'cancelled')) {
    return error.message
  }
  return 'failed'
}

async function takeScreenshot() {
  if (capturingScreenshot.value) return
  capturingScreenshot.value = true
  try {
    const { file } = await screenCapture.startCapture()
    if (screenshotToastId.value !== null) toast.remove(screenshotToastId.value)

    const added = toast.add({
      title: t('screenshot.toast.title'),
      description: t('screenshot.toast.description', { name: file.name }),
      icon: 'i-lucide-camera',
      color: 'info',
      duration: 0,
      actions: [
        {
          label: t('screenshot.toast.save'),
          icon: 'i-lucide-download',
          color: 'primary',
          onClick: () => {
            // Fire-and-forget: the picker (where it exists) is its own UI, and a
            // cancelled dialog is an outcome, not a failure worth a second toast.
            void screenCapture.download(file)
            if (screenshotToastId.value !== null) toast.remove(screenshotToastId.value)
            screenshotToastId.value = null
          }
        },
        {
          label: t('screenshot.toast.publish'),
          icon: 'i-lucide-send',
          color: 'neutral',
          variant: 'subtle',
          onClick: () => {
            communityCompose.open()
            communityCompose.addFiles([file])
            if (screenshotToastId.value !== null) toast.remove(screenshotToastId.value)
            screenshotToastId.value = null
          }
        },
        {
          label: t('screenshot.toast.cancel'),
          color: 'neutral',
          variant: 'ghost',
          onClick: () => {
            if (screenshotToastId.value !== null) toast.remove(screenshotToastId.value)
            screenshotToastId.value = null
          }
        }
      ]
    })
    screenshotToastId.value = added.id
  }
  catch (error) {
    const key = screenshotErrorKey(error)
    if (key !== 'cancelled') {
      toast.add({
        title: t(`screenshot.errors.${key}`),
        color: 'error',
        icon: 'i-lucide-circle-alert'
      })
    }
  }
  finally {
    capturingScreenshot.value = false
  }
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
    case 'quick-insert':
      // Flashes the empty-screen add composition over the live canvas for a few
      // seconds (DashboardQuickInsert): anything on the board — a widget, an
      // image, a note, a shape — is then one more click away. A second press
      // takes it back down.
      return {
        id,
        icon: 'i-lucide-shapes',
        tooltip: t('header.toolbar.quickInsert'),
        kbds: [],
        color: 'neutral',
        variant: 'ghost',
        disabled: !!activeDashboard.value?.locked,
        active: quickInsert.visible.value,
        onClick: () => quickInsert.toggle()
      }
    case 'auto-layout':
      return {
        id,
        icon: 'i-lucide-layout-dashboard',
        tooltip: t('header.toolbar.autoLayout'),
        kbds: kbdsFor('auto-layout'),
        color: 'neutral',
        variant: 'ghost',
        disabled: !!activeDashboard.value?.locked || arrangeableCount.value < 2,
        popover: 'layout',
        onClick: () => applyAutoLayout('auto')
      }
    case 'refresh-all':
      return {
        id,
        icon: 'i-lucide-refresh-cw',
        tooltip: t('header.toolbar.refreshAll'),
        kbds: [],
        color: 'neutral',
        variant: 'ghost',
        disabled: widgetCount.value === 0,
        spinning: refreshSpinning.value,
        onClick: refreshAllWidgets
      }
    case 'screenshot':
      // One button, two jobs. While a recording runs it turns into the stop
      // control (red square + elapsed time) so the most urgent action is also the
      // one already under the pointer.
      if (recorder.recording.value) {
        return {
          id,
          icon: 'i-lucide-square',
          tooltip: t('capture.toolbar.stop', { time: formatElapsed(recorder.elapsedMs.value) }),
          kbds: [],
          color: 'error',
          variant: 'solid',
          disabled: recorder.busy.value,
          onClick: () => recorder.stop()
        }
      }
      return {
        id,
        icon: 'i-lucide-camera',
        tooltip: t('capture.toolbar.tooltip'),
        kbds: kbdsFor('screenshot'),
        color: 'neutral',
        variant: 'ghost',
        disabled: capturingScreenshot.value || recorder.busy.value,
        // Recording needs pre-flight choices (camera, mic, tab audio) that a bare
        // click can't express, so the button opens the picker rather than firing.
        popover: 'capture',
        onClick: () => takeScreenshot()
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

// Every action, including hidden ones — used by the empty-state popover so tools
// stay usable even when nothing is pinned to the strip.
const allToolbarButtons = computed(() =>
  TOOLBAR_ACTIONS
    .map(a => toolbarButton(a.id))
    .filter((b): b is ToolbarButton => b !== null)
)

const toolbarEmpty = computed(() => toolbarButtons.value.length === 0)

// Empty-state / layout popovers take the header interaction lock so a resize
// can't reshuffle chrome while the menu is open.
const popoverOpen = ref(false)
watch(popoverOpen, (open) => { open ? lock() : unlock() })
watch(layoutOpen, (open) => { open ? lock() : unlock() })
watch(captureOpen, (open) => { open ? lock() : unlock() })

function runAction(btn: ToolbarButton) {
  if (btn.disabled) return
  btn.onClick()
  popoverOpen.value = false
}

onBeforeUnmount(() => {
  if (popoverOpen.value) unlock()
  if (layoutOpen.value) unlock()
  if (captureOpen.value) unlock()
  if (refreshSpinTimer) clearTimeout(refreshSpinTimer)
})
</script>

<template>
  <div
    class="toolbar-grid flex shrink-0 items-center gap-0.5 transition-[width,height,opacity,padding] duration-200 ease-out"
    :class="[
      // Fill the tray's content box — a fixed w-6/h-6 overflows the 1px border
      // on each side and paints over it, which is why only the grip caps showed
      // an outline. Button padding is p-0.5 (not the xs square default p-1) so the
      // active/hover fill stays inside the 22px inner height of the 24px tray.
      vertical ? 'w-full flex-col' : 'h-full',
      toolbarEmpty ? '' : (vertical ? 'py-1' : 'px-1')
    ]"
  >
    <!-- Visible actions always render inline. -->
    <template v-if="toolbarButtons.length">
      <template v-for="btn in toolbarButtons" :key="btn.id">
        <!-- Layout tool: the button opens the arrangement picker instead of
             firing straight away, so a style is one click either way. -->
        <UPopover
          v-if="btn.popover === 'layout'"
          v-model:open="layoutOpen"
          :content="{ side: menuSide, align: 'center' }"
        >
          <UTooltip :text="btn.tooltip" :kbds="btn.kbds" :content="{ side: menuSide }">
            <UButton
              :icon="btn.icon"
              :color="btn.color"
              :variant="btn.variant"
              size="xs"
              square
              :disabled="btn.disabled"
              :aria-label="btn.tooltip"
              :data-tour="`toolbar-${btn.id}`"
              :class="['!p-0.5', layoutOpen ? 'bg-elevated' : '']"
            />
          </UTooltip>

          <template #content>
            <div class="flex w-64 flex-col p-1">
              <p class="px-2 pb-1 pt-1.5 text-xs text-muted">
                {{ t('header.toolbar.layouts.hint') }}
              </p>
              <button
                v-for="style in LAYOUT_STYLES"
                :key="style.style"
                type="button"
                class="flex items-start gap-2 rounded-md px-2 py-1.5 text-left text-sm text-default transition-colors hover:bg-elevated"
                @click="runLayout(style.style)"
              >
                <UIcon :name="style.icon" class="mt-0.5 size-4 shrink-0" />
                <span class="flex min-w-0 flex-1 flex-col">
                  <span class="truncate">{{ t(`header.toolbar.layouts.${style.labelKey}`) }}</span>
                  <span class="truncate text-xs text-dimmed">
                    {{ t(`header.toolbar.layouts.${style.labelKey}Hint`) }}
                  </span>
                </span>
              </button>
            </div>
          </template>
        </UPopover>

        <!-- Capture tool: a still is one click away, a recording needs its
             pre-flight choices (camera bubble, mic, tab audio) first. -->
        <UPopover
          v-else-if="btn.popover === 'capture'"
          v-model:open="captureOpen"
          :content="{ side: menuSide, align: 'center' }"
        >
          <UTooltip :text="btn.tooltip" :kbds="btn.kbds" :content="{ side: menuSide }">
            <UButton
              :icon="btn.icon"
              :color="btn.color"
              :variant="btn.variant"
              size="xs"
              square
              :disabled="btn.disabled"
              :aria-label="btn.tooltip"
              :data-tour="`toolbar-${btn.id}`"
              :class="['!p-0.5', captureOpen ? 'bg-elevated' : '']"
            />
          </UTooltip>

          <template #content>
            <div class="flex w-64 flex-col p-1">
              <button
                type="button"
                class="flex items-start gap-2 rounded-md px-2 py-1.5 text-left text-sm text-default transition-colors hover:bg-elevated"
                @click="shootFromPopover"
              >
                <UIcon name="i-lucide-camera" class="mt-0.5 size-4 shrink-0" />
                <span class="flex min-w-0 flex-1 flex-col">
                  <span class="truncate">{{ t('capture.options.screenshot') }}</span>
                  <span class="truncate text-xs text-dimmed">{{ t('capture.options.screenshotHint') }}</span>
                </span>
              </button>

              <button
                type="button"
                class="flex items-start gap-2 rounded-md px-2 py-1.5 text-left text-sm text-default transition-colors hover:bg-elevated disabled:opacity-40 disabled:hover:bg-transparent"
                :disabled="!canRecord"
                @click="startRecording"
              >
                <UIcon name="i-lucide-circle-dot" class="mt-0.5 size-4 shrink-0" />
                <span class="flex min-w-0 flex-1 flex-col">
                  <span class="truncate">{{ t('capture.options.record') }}</span>
                  <span class="truncate text-xs text-dimmed">
                    {{ canRecord ? t('capture.options.recordHint') : t('capture.options.recordUnsupported') }}
                  </span>
                </span>
              </button>

              <template v-if="canRecord">
                <div class="my-1 h-px bg-default" />
                <!-- What ends up in frame. Rows rather than the side-by-side cards
                     this started as: a third rung leaves ~58px per column in a w-64
                     popover, which is narrower than the word "Dashboard". -->
                <p class="px-2 pb-1 text-xs text-muted">{{ t('capture.options.scopeLabel') }}</p>
                <div class="flex flex-col gap-1 px-2 pb-1.5">
                  <button
                    v-for="option in RECORD_SCOPES"
                    :key="option.value"
                    type="button"
                    class="flex items-start gap-2 rounded-md border px-2 py-1.5 text-left transition-colors"
                    :class="recorder.scope.value === option.value
                      ? 'border-primary bg-primary/10 text-highlighted'
                      : 'border-default text-default hover:bg-elevated'"
                    :aria-pressed="recorder.scope.value === option.value"
                    @click="recorder.scope.value = option.value"
                  >
                    <UIcon :name="option.icon" class="mt-0.5 size-4 shrink-0" />
                    <span class="flex min-w-0 flex-col">
                      <span class="text-xs font-medium">{{ t(`capture.options.scope.${option.value}`) }}</span>
                      <span class="text-[11px] leading-tight text-dimmed">
                        {{ t(`capture.options.scope.${option.value}Hint`) }}
                      </span>
                    </span>
                  </button>
                </div>

                <div class="my-1 h-px bg-default" />
                <p class="px-2 pb-1 text-xs text-muted">{{ t('capture.options.includeLabel') }}</p>

                <USwitch
                  v-model="recorder.cameraRequested.value"
                  :disabled="!canUseCamera"
                  :label="t('capture.options.camera')"
                  :description="!canUseCamera ? t('capture.options.noCamera') : recorder.cameraBlocked.value ? t('capture.hud.cameraBlocked') : undefined"
                  size="sm"
                  class="px-2 py-1.5"
                />
                <USwitch
                  v-model="recorder.micRequested.value"
                  :disabled="!canUseMic"
                  :label="t('capture.options.mic')"
                  :description="canUseMic ? undefined : t('capture.options.noMic')"
                  size="sm"
                  class="px-2 py-1.5"
                />
                <USwitch
                  v-model="recorder.tabAudioRequested.value"
                  :label="t('capture.options.tabAudio')"
                  size="sm"
                  class="px-2 py-1.5"
                />
              </template>
            </div>
          </template>
        </UPopover>

        <UTooltip
          v-else
          :text="btn.tooltip"
          :kbds="btn.kbds"
          :content="{ side: menuSide }"
        >
          <UButton
            :icon="btn.icon"
            :color="btn.color"
            :variant="btn.variant"
            size="xs"
            square
            :disabled="btn.disabled"
            :aria-label="btn.tooltip"
            :data-tour="`toolbar-${btn.id}`"
            :class="['!p-0.5', btn.active ? 'bg-elevated' : '', btn.spinning ? 'toolbar-refresh-spin' : '']"
            @click="runAction(btn)"
          />
        </UTooltip>
      </template>
    </template>

    <!-- Every action hidden: popover lists all tools (click); the dock wrapper's
         right-click menu toggles visibility. -->
    <UPopover v-else v-model:open="popoverOpen" :content="{ side: menuSide, align: vertical ? 'center' : 'end' }">
      <UButton
        icon="i-lucide-sliders-horizontal"
        color="neutral"
        variant="ghost"
        size="xs"
        square
        class="!p-0.5 opacity-40"
        :aria-label="t('header.toolbar.empty')"
        :class="popoverOpen ? 'bg-elevated' : ''"
      />

      <template #content>
        <div class="flex w-52 flex-col p-1">
          <button
            v-for="btn in allToolbarButtons"
            :key="btn.id"
            type="button"
            :disabled="btn.disabled"
            class="flex items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm transition-colors disabled:opacity-40"
            :class="[
              btn.active
                ? 'bg-elevated text-highlighted'
                : 'text-default hover:bg-elevated disabled:hover:bg-transparent',
              btn.spinning ? 'toolbar-refresh-spin' : ''
            ]"
            @click="runAction(btn)"
          >
            <UIcon :name="btn.icon" class="size-4 shrink-0" />
            <span class="flex-1 truncate">{{ btn.tooltip }}</span>
            <span v-if="btn.kbds.length" class="flex shrink-0 items-center gap-0.5">
              <UKbd v-for="(key, ki) in btn.kbds" :key="ki" :value="key" size="sm" />
            </span>
          </button>
        </div>
      </template>
    </UPopover>

    <!-- Platform credits — balance + top-up popover; also hidden when signed out or
         billing is off. Sits before cloud sync at the toolbar's trailing edge. -->
    <HeaderCreditsButton v-if="isVisible('credits')" />

    <!-- Cloud-sync Save button — standalone (own state + popover). Sits at the
         toolbar's trailing edge. -->
    <HeaderSyncButton v-if="isVisible('cloud-sync')" />
  </div>
</template>

<style scoped>
/* One full turn on click — same receipt as the per-widget header button. */
.toolbar-refresh-spin :deep(.iconify),
.toolbar-refresh-spin :deep(span[class*='i-lucide']) {
  animation: toolbar-refresh-spin 0.6s cubic-bezier(0.4, 0, 0.2, 1);
}

@keyframes toolbar-refresh-spin {
  from { transform: rotate(0deg); }
  to { transform: rotate(360deg); }
}

@media (prefers-reduced-motion: reduce) {
  .toolbar-refresh-spin :deep(.iconify),
  .toolbar-refresh-spin :deep(span[class*='i-lucide']) {
    animation: none;
  }
}
</style>

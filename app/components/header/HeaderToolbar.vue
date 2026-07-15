<script setup lang="ts">
// The header's configurable fast-action toolbar. Owns the action descriptors and
// the right-click show/hide menu (moved here from HeaderBar). At the first collapse
// stage (toolbarCollapsed), with ≥2 actions visible, the buttons merge into a single
// trigger + popover listing the same descriptors — so there's exactly one source of
// truth for each action's icon/label/kbd/disabled/active state.
import type { ContextMenuItem } from '@nuxt/ui'

const {
  addWidget,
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
const communityCompose = useCommunityCompose()

const colorMode = useColorMode()
const { toggleMode } = useAppearance()
const isDark = computed(() => colorMode.value === 'dark')
const capturingScreenshot = ref(false)
const screenshotToastId = ref<string | number | null>(null)

const { isVisible, toggle, visibleActions } = useToolbar()
const { toolbarCollapsed, lock, unlock } = useHeaderResponsive()
const { pos: toolbarPos, setPos: setToolbarPos } = useToolbarPosition()

interface ToolbarButton {
  id: string
  icon: string
  tooltip: string
  kbds: string[]
  color: 'primary' | 'neutral'
  variant: 'solid' | 'ghost'
  disabled?: boolean
  active?: boolean
  onClick: () => unknown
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
            screenCapture.download(file)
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
    case 'screenshot':
      return {
        id,
        icon: 'i-lucide-camera',
        tooltip: t('header.toolbar.screenshot'),
        kbds: kbdsFor('screenshot'),
        color: 'neutral',
        variant: 'ghost',
        disabled: capturingScreenshot.value,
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

// Merge into a single popover only when collapsed AND ≥2 actions (a 1-item popover
// would save no width). 0/1 actions keep their inline look.
const merged = computed(() => toolbarCollapsed.value && toolbarButtons.value.length >= 2)

// Right-click menu: a checkbox per action that hides or shows it, plus the tray's
// dock side (also settable by dragging the tray itself). Uses the shared
// single-overlay menu system so it also closes any other open context menu.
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
  [
    {
      label: t('header.toolbar.dockLeft'),
      icon: 'i-lucide-arrow-left-to-line',
      type: 'checkbox' as const,
      checked: toolbarPos.value === 0,
      onSelect: () => setToolbarPos(0)
    },
    {
      label: t('header.toolbar.dockRight'),
      icon: 'i-lucide-arrow-right-to-line',
      type: 'checkbox' as const,
      checked: toolbarPos.value === 1,
      onSelect: () => setToolbarPos(1)
    }
  ]
])

function onToolbarContextMenu(e: MouseEvent) {
  showToolbarMenu(e.clientX, e.clientY)
}

// Popover open state drives the interaction lock so a resize can't un-merge the
// anchor while its popover is open.
const popoverOpen = ref(false)
watch(popoverOpen, (open) => { open ? lock() : unlock() })

function runAction(btn: ToolbarButton) {
  if (btn.disabled) return
  btn.onClick()
  popoverOpen.value = false
}

onBeforeUnmount(() => { if (popoverOpen.value) unlock() })
</script>

<template>
  <div
    class="toolbar-grid flex h-6 shrink-0 items-center gap-1 transition-[width,opacity,padding] duration-200 ease-out"
    :class="toolbarEmpty ? '' : 'px-1.5'"
    @contextmenu.capture.prevent.stop="onToolbarContextMenu"
  >
    <!-- Merged: one trigger + popover listing the same descriptors. -->
    <UPopover v-if="merged" v-model:open="popoverOpen" :content="{ side: 'bottom', align: 'end' }">
      <UButton
        icon="i-lucide-sliders-horizontal"
        color="neutral"
        variant="ghost"
        size="xs"
        square
        :aria-label="t('header.moreActions')"
        :class="popoverOpen ? 'bg-elevated' : ''"
      />

      <template #content>
        <div class="flex w-52 flex-col p-1">
          <button
            v-for="btn in toolbarButtons"
            :key="btn.id"
            type="button"
            :disabled="btn.disabled"
            class="flex items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm transition-colors disabled:opacity-40"
            :class="btn.active
              ? 'bg-elevated text-highlighted'
              : 'text-default hover:bg-elevated disabled:hover:bg-transparent'"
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

    <!-- Inline: the 0..5 fast-action buttons. -->
    <template v-else-if="toolbarButtons.length">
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
          size="xs"
          square
          :disabled="btn.disabled"
          :aria-label="btn.tooltip"
          :class="btn.active ? 'bg-elevated' : ''"
          @click="runAction(btn)"
        />
      </UTooltip>
    </template>

    <!-- Every action hidden: popover lists all tools (click), right-click toggles
         visibility via the root handler above. -->
    <UPopover v-else v-model:open="popoverOpen" :content="{ side: 'bottom', align: 'end' }">
      <UButton
        icon="i-lucide-sliders-horizontal"
        color="neutral"
        variant="ghost"
        size="xs"
        square
        class="opacity-40"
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
            :class="btn.active
              ? 'bg-elevated text-highlighted'
              : 'text-default hover:bg-elevated disabled:hover:bg-transparent'"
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
         toolbar's trailing edge in every collapse state. -->
    <HeaderSyncButton v-if="isVisible('cloud-sync')" />

    <!-- Toolbar show/hide menu -->
    <UiContextMenu
      :open="toolbarMenuOpen"
      :x="toolbarMenuX"
      :y="toolbarMenuY"
      :items="toolbarMenuItems"
      @close="closeToolbarMenu"
    />
  </div>
</template>

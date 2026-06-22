<script setup lang="ts">
import type { ContextMenuItem } from '@nuxt/ui'
import type { Widget } from '~/composables/useDashboards'
import { useDashboards } from '~/composables/useDashboards'
import { useWidgetDrag } from '~/composables/useWidgetDrag'
import { useWidgetLogs } from '~/composables/useWidgetLogs'
import { useWidgetCode } from '~/composables/useWidgetCode'
import { useLinkPick } from '~/composables/useLinkPick'

const props = withDefaults(
  defineProps<{
    widget: Widget
    canvasW: number
    canvasH: number
    active?: boolean
    locked?: boolean
    siblings?: Widget[]
  }>(),
  { siblings: () => [] }
)

const emit = defineEmits<{
  update: [patch: Partial<Widget>]
  resize: [size: { w: number; h: number }]
  resizeStart: []
  resizeEnd: []
  dragStart: []
  dragEnd: []
  remove: []
  focus: []
  toggleLock: []
  toggleHeader: []
}>()

// Read-only when either the dashboard or this individual widget is locked.
const isLocked = computed(() => props.locked || !!props.widget.locked)

// Highlight this widget while its row is hovered in the library panel.
const { highlightWidgetId } = useDashboards()
const { saveWidgetToLibrary } = useWidgetLibrary()
const { kbdsFor } = useShortcutConfig()
const highlighting = computed(() => highlightWidgetId.value === props.widget.id)

// Pixel geometry derived from fractional storage + the live canvas size.
const px = computed(() => ({
  x: props.widget.fx * props.canvasW,
  y: props.widget.fy * props.canvasH,
  w: props.widget.fw * props.canvasW,
  h: props.widget.fh * props.canvasH
}))

// Maximize is an ephemeral, host-side override: the widget fills the canvas
// while its stored fractions stay untouched, so minimizing restores the exact
// original size and position.
const maximized = ref(false)

// Stays true for the full maximize *and* minimize animation, so the widget
// renders above its neighbours until it has settled back into its docked spot.
const raised = ref(false)

function toggleMaximize() {
  if (maximized.value) {
    // Minimize: keep `raised` until the shrink animation ends (see onSettled).
    maximized.value = false
  } else {
    raised.value = true
    maximized.value = true
  }
}

// Geometry transition finished — drop the elevation once fully restored.
function onSettled() {
  if (!maximized.value) raised.value = false
}

// Where the box actually renders — full canvas when maximized, otherwise its
// stored geometry.
const box = computed(() =>
  maximized.value ? { x: 0, y: 0, w: props.canvasW, h: props.canvasH } : px.value
)

// Pointer drag/resize interaction (collision/clamp + cascade resize live in the
// composable). `interacting` toggles the geometry transition while moving.
const { interacting, start } = useWidgetDrag({
  widgetId: () => props.widget.id,
  canvasW: () => props.canvasW,
  canvasH: () => props.canvasH,
  siblings: () => props.siblings,
  blocked: () => isLocked.value || maximized.value,
  px: () => px.value,
  onUpdate: (patch) => emit('update', patch),
  onResize: (size) => emit('resize', size),
  onDragStart: () => emit('dragStart'),
  onDragEnd: () => emit('dragEnd'),
  onResizeStart: () => emit('resizeStart'),
  onResizeEnd: () => emit('resizeEnd'),
  onFocus: () => emit('focus')
})

// Agentic widget: 'ui' renders the active generated code, 'prompt' shows the
// codegen / version-history / logs editor. The active code lives in IndexedDB.
const viewMode = ref<'ui' | 'prompt'>('ui')
const code = useWidgetCode()
const activeCode = code.activeCode

// ---- Linking gestures (context-menu "Link to…" + drag from the link handle) ----
// Both pick a target widget on the canvas; when THIS widget is the source and a
// target is chosen, open its Links tab prefilled with that target.
const linkPick = useLinkPick()
const isPickSource = computed(() => linkPick.sourceId.value === props.widget.id)
const pickTargetable = computed(
  () => !!linkPick.sourceId.value && !isPickSource.value && !isLocked.value
)
// True while THIS widget is the one being dragged from (for the port highlight).
const linkDragging = computed(() => linkPick.dragging.value && isPickSource.value)
const linkTargetId = ref<string | undefined>(undefined)

watch(
  () => linkPick.targetId.value,
  (tid) => {
    if (tid && isPickSource.value) {
      linkTargetId.value = tid
      viewMode.value = 'prompt'
      linkPick.reset()
    }
  }
)

function startLinking() {
  linkPick.start(props.widget.id)
}
// Drag from the bottom rhombus port: just start the drag. The canvas takes over
// from here — it shows a pointer-capturing overlay (so widget iframes can't
// swallow the move/up events) and resolves the drop target by geometry.
function onLinkPortDown(e: PointerEvent) {
  if (isLocked.value) return
  e.preventDefault()
  e.stopPropagation()
  linkPick.startDrag(props.widget.id, e.clientX, e.clientY)
}

// Console output / runtime errors streamed up from WidgetRuntime, buffered + each
// version's history persisted to IndexedDB.
const { logs, onLog, clearLogs, flushLogs, hydrateFor } = useWidgetLogs()

async function loadCode() {
  // Persist the outgoing version's buffered logs before switching away.
  await flushLogs()
  const vid = await code.loadCode(props.widget.id)
  // Hydrate the most recent logs for this version so a refresh keeps history;
  // the running iframe appends new lines on top.
  await hydrateFor(vid)
}

// After generating or restoring a version, show the result in UI mode. A real
// code change (not a plain restore) is also snapshotted into the widget library.
async function onGenerated(opts?: { savedVersion?: boolean }) {
  await loadCode()
  viewMode.value = 'ui'
  if (opts?.savedVersion) void saveWidgetToLibrary(props.widget.id, props.widget.title)
}

onMounted(loadCode)
watch(() => props.widget.id, loadCode)

// Keyboard shortcut actions dispatched by useAppShortcuts.
const { registerHandler, unregisterHandler } = useWidgetFocus()

function handleShortcutAction(action: import('~/composables/useWidgetFocus').WidgetAction) {
  switch (action) {
    case 'toggle-edit':
      if (!isLocked.value) viewMode.value = viewMode.value === 'prompt' ? 'ui' : 'prompt'
      break
    case 'toggle-maximize':
      toggleMaximize()
      break
    case 'toggle-header':
      emit('toggleHeader')
      break
    case 'remove':
      if (!isLocked.value) requestRemove()
      break
  }
}

onMounted(() => registerHandler(props.widget.id, handleShortcutAction))
onBeforeUnmount(() => unregisterHandler(props.widget.id))
watch(() => props.widget.id, (newId, oldId) => {
  unregisterHandler(oldId)
  registerHandler(newId, handleShortcutAction)
})

// Right-click context menu — one overlay open at a time (see useOverlayContextMenu).
const { open: menuOpen, x: menuX, y: menuY, show: showMenu, close: closeMenu } = useWidgetContextMenu(props.widget.id)
const { close: closeAnyOverlayMenu } = useOverlayContextMenu()

function onWidgetPointerDown() {
  closeAnyOverlayMenu()
  emit('focus')
}

function openMenu(clientX: number, clientY: number) {
  emit('focus')
  showMenu(clientX, clientY)
}

function onContextMenu(e: MouseEvent) {
  openMenu(e.clientX, e.clientY)
}

// Closing is non-destructive: a widget with generated code is archived into the
// widget library (browse/restore it from the header's library panel), so there's
// nothing to confirm — it just closes.
function requestRemove() {
  emit('remove')
}

// Full action list for the right-click menu — mirrors every header control plus
// the per-widget lock / header toggles. Separate groups get a divider via
// WidgetContextMenu's viewport (same pattern as the canvas menu).
const menuItems = computed<ContextMenuItem[][]>(() => {
  const main: ContextMenuItem[] = [
    {
      label: viewMode.value === 'prompt' ? 'Show widget' : 'Edit prompt',
      icon: viewMode.value === 'prompt' ? 'i-lucide-layout-dashboard' : 'i-lucide-wand-sparkles',
      kbds: kbdsFor('toggle-edit'),
      onSelect: () => {
        viewMode.value = viewMode.value === 'prompt' ? 'ui' : 'prompt'
      }
    },
    {
      label: maximized.value ? 'Restore' : 'Maximize',
      icon: maximized.value ? 'i-lucide-minimize-2' : 'i-lucide-maximize-2',
      kbds: kbdsFor('toggle-maximize'),
      onSelect: toggleMaximize
    },
    {
      label: props.widget.locked ? 'Unlock widget' : 'Lock widget',
      icon: props.widget.locked ? 'i-lucide-lock-open' : 'i-lucide-lock',
      onSelect: () => emit('toggleLock')
    },
    {
      label: props.widget.headerHidden ? 'Show header' : 'Hide header',
      icon: props.widget.headerHidden ? 'i-lucide-panel-top' : 'i-lucide-panel-top-dashed',
      kbds: kbdsFor('toggle-header'),
      onSelect: () => emit('toggleHeader')
    }
  ]

  if (!isLocked.value && props.siblings.length > 1) {
    main.splice(1, 0, { label: 'Link to…', icon: 'i-lucide-link', onSelect: startLinking })
  }

  if (isLocked.value) return [main]

  return [
    main,
    [
      {
        label: 'Remove widget',
        icon: 'i-lucide-x',
        color: 'error',
        kbds: kbdsFor('remove-widget'),
        onSelect: requestRemove
      }
    ]
  ]
})
</script>

<template>
  <div
    :data-widget-id="widget.id"
    class="group absolute flex flex-col overflow-hidden rounded-xl border bg-elevated/70 shadow-sm backdrop-blur-sm"
    :class="[
      pickTargetable
        ? 'cursor-copy border-primary/60 ring-2 ring-primary/60'
        : isPickSource
          ? 'border-primary ring-2 ring-primary'
          : highlighting
            ? 'border-primary ring-2 ring-primary shadow-lg'
            : active
              ? 'border-primary/60 shadow-lg ring-1 ring-primary/30'
              : 'border-default hover:shadow-md',
      interacting ? 'transition-shadow' : 'transition-[left,top,width,height,box-shadow] duration-300 ease-in-out'
    ]"
    :style="{
      left: `${box.x}px`,
      top: `${box.y}px`,
      width: `${box.w}px`,
      height: `${box.h}px`,
      zIndex: raised ? 40 : active ? 30 : 10
    }"
    @pointerdown="onWidgetPointerDown"
    @contextmenu.prevent.stop="onContextMenu"
    @transitionend.self="onSettled"
  >
    <!-- Drag handle / header. Collapses to zero height (rather than unmounting)
         so showing/hiding it animates smoothly while the body grows to fill. -->
    <div
      class="flex shrink-0 touch-none items-center justify-between gap-1 overflow-hidden border-b bg-default/40 px-2 transition-all duration-300 ease-in-out"
      :class="[
        widget.headerHidden ? 'pointer-events-none h-0 border-transparent opacity-0' : 'h-9 border-default/70 opacity-100',
        isLocked || maximized ? 'cursor-default' : 'cursor-grab active:cursor-grabbing'
      ]"
      @pointerdown="start($event, 'drag')"
    >
      <EditableLabel
        :model-value="widget.title"
        :editable="!isLocked"
        @update:model-value="emit('update', { title: $event })"
      />

      <!-- Controls fade in only while the widget is hovered (matching the close
           cross), keeping the header clean at rest. -->
      <div class="flex items-center gap-1 opacity-0 transition-opacity focus-within:opacity-100 group-hover:opacity-100">
        <UTooltip v-if="!isLocked" :text="viewMode === 'prompt' ? 'Show widget' : 'Edit prompt'" :kbds="kbdsFor('toggle-edit')">
          <UButton
            :icon="viewMode === 'prompt' ? 'i-lucide-layout-dashboard' : 'i-lucide-wand-sparkles'"
            color="neutral"
            variant="ghost"
            size="xs"
            square
            :aria-label="viewMode === 'prompt' ? 'Show widget' : 'Edit widget prompt'"
            @pointerdown.stop
            @click="viewMode = viewMode === 'prompt' ? 'ui' : 'prompt'"
          />
        </UTooltip>
        <UTooltip :text="maximized ? 'Restore' : 'Maximize'" :kbds="kbdsFor('toggle-maximize')">
          <UButton
            :icon="maximized ? 'i-lucide-minimize-2' : 'i-lucide-maximize-2'"
            color="neutral"
            variant="ghost"
            size="xs"
            square
            :aria-label="maximized ? 'Restore widget' : 'Maximize widget'"
            @pointerdown.stop
            @click="toggleMaximize"
          />
        </UTooltip>
        <UTooltip
          v-if="!isLocked || widget.locked"
          :text="widget.locked ? 'Unlock widget' : 'Remove widget'"
          :kbds="widget.locked ? undefined : kbdsFor('remove-widget')"
        >
          <LockCloseButton
            :locked="!!widget.locked"
            :closable="!isLocked"
            close-label="Remove widget"
            unlock-label="Unlock widget"
            @close="requestRemove"
            @unlock="emit('toggleLock')"
          />
        </UTooltip>
      </div>
    </div>

    <!-- Body: agentic widget runtime, or the prompt / codegen / logs editor -->
    <div class="relative min-h-0 flex-1">
      <WidgetPromptPanel
        v-if="viewMode === 'prompt'"
        :widget-id="widget.id"
        :widget-title="widget.title"
        :logs="logs"
        :siblings="siblings"
        :link-target-id="linkTargetId"
        @generated="onGenerated"
        @rename="emit('update', { title: $event })"
        @clear-logs="clearLogs"
        @link-consumed="linkTargetId = undefined"
        @link-generated="viewMode = 'ui'"
      />
      <WidgetRuntime
        v-else-if="activeCode"
        :code="activeCode"
        :widget-id="widget.id"
        @contextmenu="openMenu($event.x, $event.y)"
        @dblclick="toggleMaximize"
        @log="onLog"
      />
      <button
        v-else
        class="flex h-full w-full flex-col items-center justify-center gap-2 select-none text-xs text-dimmed transition-colors hover:text-muted"
        @click="viewMode = 'prompt'"
      >
        <UIcon name="i-lucide-wand-sparkles" class="size-5" />
        <span>Describe this widget</span>
      </button>
    </div>

    <!-- Link port: a small rhombus at the bottom-centre (kept fully inside the
         widget, which clips its overflow). Drag it onto another widget to connect
         them. Fades in on hover; stays lit while this widget is the active drag
         source. Hidden when only one widget exists. -->
    <div
      v-if="!isLocked && !maximized && siblings.length > 1"
      class="absolute bottom-1 left-1/2 z-20 size-3 -translate-x-1/2 rotate-45 cursor-crosshair touch-none rounded-[2px] border border-primary bg-elevated shadow-sm transition-opacity"
      :class="linkDragging ? 'bg-primary opacity-100' : 'opacity-0 group-hover:opacity-100'"
      aria-label="Drag to link to another widget"
      title="Drag to link to another widget"
      @pointerdown="onLinkPortDown"
      @click.stop
    />

    <!-- Resize handle (bottom-right corner) -->
    <div
      v-if="!isLocked && !maximized"
      class="absolute bottom-0 right-0 h-4 w-4 cursor-se-resize touch-none"
      @pointerdown="start($event, 'resize')"
    >
      <svg
        class="absolute bottom-0.5 right-0.5 text-muted"
        width="10"
        height="10"
        viewBox="0 0 10 10"
        fill="none"
      >
        <path d="M9 1 1 9M9 5 5 9" stroke="currentColor" stroke-width="1.2" stroke-linecap="round" />
      </svg>
    </div>

    <WidgetContextMenu :open="menuOpen" :x="menuX" :y="menuY" :items="menuItems" @close="closeMenu" />
  </div>
</template>

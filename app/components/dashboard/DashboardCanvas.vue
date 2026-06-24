<script setup lang="ts">
import type { ContextMenuItem } from '@nuxt/ui'
import type { Dashboard, Widget } from '~/composables/useDashboards'
import { activeLinkCode } from '~/utils/linkDb'

const props = defineProps<{ dashboard: Dashboard }>()

const { t } = useI18n()

const {
  updateWidget,
  removeWidget,
  addWidget,
  resizeWidget,
  startResize,
  endResize,
  setCanvasSize,
  toggleLock,
  toggleWidgetLock,
  toggleWidgetHeader,
  clearWidgets,
  deployFromLibrary,
  deployFromWidget,
  beginGesture,
  endGesture,
  createGroup
} = useDashboards()

const { library } = useWidgetLibrary()
const { readDrop } = useWidgetDnD()
const { links } = useLinks()
const linkPick = useLinkPick()
const selection = useWidgetSelection()
const { focusedWidgetId } = useWidgetFocus()
const { kbdsFor } = useShortcutConfig()

// Canvas-level items: free widgets render as WidgetBoxes; grouped widgets render
// INSIDE their GroupBox (so they're excluded from the flat loop below).
const freeWidgets = computed(() => props.dashboard.widgets.filter((w) => !w.groupId))
const groups = computed(() => props.dashboard.groups ?? [])

// Drag-collision set for both WidgetBox and GroupBox: every canvas-level box
// (free widgets + groups), reduced to the geometry-only shape useWidgetDrag needs.
const topLevelItems = computed<Widget[]>(() => [
  ...freeWidgets.value.map((w) => ({ id: w.id, fx: w.fx, fy: w.fy, fw: w.fw, fh: w.fh, title: w.title })),
  ...groups.value.map((g) => ({ id: g.id, fx: g.fx, fy: g.fy, fw: g.fw, fh: g.fh, title: g.title }))
])

/** The actual member widget objects of a group, in tab order. */
function membersOf(group: { memberIds: string[] }): Widget[] {
  return group.memberIds
    .map((id) => props.dashboard.widgets.find((w) => w.id === id))
    .filter((w): w is Widget => !!w)
}

// Clicking empty canvas (or Escape) cancels an in-progress pick + clears the
// multi-select.
function onCanvasPointerDown() {
  focusedWidgetId.value = null
  linkPick.reset()
  selection.clear()
}
function onKeydown(e: KeyboardEvent) {
  if (e.key !== 'Escape') return
  if (linkPick.sourceId.value) linkPick.reset()
  selection.clear()
}

// While a pick is active (link drag/menu OR "Group with…"), a full-canvas overlay
// captures pointer events — without it, a widget's sandboxed iframe would swallow
// the move/release and the pick would never resolve. The target is found by
// geometry (which box contains the pointer), not elementFromPoint.
const linkPicking = computed(() => !!linkPick.sourceId.value)
// The shield is also up during the "Group with…" / "Join with…" multi-select so
// clicks anywhere on a widget (even over its iframe) toggle selection.
const picking = computed(() => linkPicking.value || selection.selecting.value)
const linkDragging = computed(() => linkPick.dragging.value)

// The canvas point as fractions (0..1), or null when unmeasured / off-canvas.
function pointFrac(clientX: number, clientY: number): { fx: number; fy: number } | null {
  const el = canvasEl.value
  if (!el || !size.value.w || !size.value.h) return null
  const rect = el.getBoundingClientRect()
  return { fx: (clientX - rect.left) / size.value.w, fy: (clientY - rect.top) / size.value.h }
}

// Free widget under the pointer (members live inside groups, not on the canvas,
// so they're excluded). Used by the link-pick drop resolution.
function widgetAt(clientX: number, clientY: number): string | null {
  const p = pointFrac(clientX, clientY)
  if (!p) return null
  const ws = freeWidgets.value
  for (let i = ws.length - 1; i >= 0; i--) {
    const w = ws[i]
    if (w && p.fx >= w.fx && p.fx <= w.fx + w.fw && p.fy >= w.fy && p.fy <= w.fy + w.fh) return w.id
  }
  return null
}

function onPickMove(e: PointerEvent) {
  if (linkPick.dragging.value) linkPick.movePointer(e.clientX, e.clientY)
}
function onPickUp(e: PointerEvent) {
  // Multi-select mode ("Group with…" / "Join with…"): each click toggles a
  // widget's membership in the pending selection; the bottom-right toast
  // confirms. Stay in the mode.
  if (selection.selecting.value) {
    const wid = widgetAt(e.clientX, e.clientY)
    if (wid) selection.toggle(wid)
    return
  }
  // Link pick.
  const tid = widgetAt(e.clientX, e.clientY)
  if (tid && tid !== linkPick.sourceId.value) linkPick.choose(tid)
  else linkPick.reset()
  linkPick.endDrag()
}

/** Wrap the current multi-selection in a new container, then clear it. A 'group'
 *  selection freezes the layout; a 'join' selection builds a tabs Join. */
function createGroupFromSelection() {
  if (!selection.isMulti.value) return
  const layout = selection.mode.value === 'join' ? 'tabs' : 'group'
  createGroup([...selection.selectedIds.value], props.dashboard.id, layout)
  selection.clear()
}

// Subtle lines between linked widgets (both endpoints on this screen). Drawn
// behind the widgets; purely cosmetic, no interaction.
const linkLines = computed(() => {
  const w = size.value.w
  const h = size.value.h
  if (!w || !h) return []
  const byId = new Map(props.dashboard.widgets.map((x) => [x.id, x]))
  // A link endpoint may be a grouped member, which has no canvas position — in
  // that case anchor the line to the member's GROUP centre instead.
  const anchor = (id: string): { x: number; y: number } | null => {
    const wd = byId.get(id)
    if (!wd) return null
    if (wd.groupId) {
      const g = groups.value.find((gr) => gr.id === wd.groupId)
      return g ? { x: (g.fx + g.fw / 2) * w, y: (g.fy + g.fh / 2) * h } : null
    }
    return { x: (wd.fx + wd.fw / 2) * w, y: (wd.fy + wd.fh / 2) * h }
  }
  const out: { id: string; live: boolean; x1: number; y1: number; x2: number; y2: number }[] = []
  for (const l of links.value) {
    const a = anchor(l.sourceWidgetId)
    const b = anchor(l.targetWidgetId)
    if (!a || !b) continue
    out.push({
      id: l.id,
      // "Live" = actually wiring events: enabled AND has generated code. A just-
      // created, not-yet-described link is drawn faint/dashed until it does.
      live: l.enabled && !!activeLinkCode(l),
      x1: a.x,
      y1: a.y,
      x2: b.x,
      y2: b.y
    })
  }
  return out
})

// The live line drawn while dragging from a widget's rhombus port: from the
// source widget's bottom-centre to the current cursor (mapped to canvas coords).
const dragLine = computed(() => {
  if (!linkPick.dragging.value || !linkPick.sourceId.value) return null
  const src = props.dashboard.widgets.find((w) => w.id === linkPick.sourceId.value)
  const el = canvasEl.value
  if (!src || !el) return null
  const rect = el.getBoundingClientRect()
  return {
    x1: (src.fx + src.fw / 2) * size.value.w,
    y1: (src.fy + src.fh) * size.value.h,
    x2: linkPick.pointer.value.x - rect.left,
    y2: linkPick.pointer.value.y - rect.top
  }
})

const canvasEl = ref<HTMLElement | null>(null)
// Live canvas size; widgets derive their pixel geometry from these + fractions,
// so they scale proportionally whenever the screen resizes.
const size = ref({ w: 0, h: 0 })

function measure() {
  const el = canvasEl.value
  if (!el) return
  size.value = { w: el.clientWidth, h: el.clientHeight }
  setCanvasSize(el.clientWidth, el.clientHeight)
}

let observer: ResizeObserver | null = null

onMounted(() => {
  measure()
  if (canvasEl.value && typeof ResizeObserver !== 'undefined') {
    observer = new ResizeObserver(() => measure())
    observer.observe(canvasEl.value)
  }
  window.addEventListener('keydown', onKeydown)
})

onBeforeUnmount(() => {
  observer?.disconnect()
  observer = null
  window.removeEventListener('keydown', onKeydown)
})

const locked = computed(() => !!props.dashboard.locked)

// Show the copy cursor while a library widget hovers the canvas (and, by calling
// preventDefault, mark the canvas as a valid drop target).
function onDragOver(e: DragEvent) {
  if (e.dataTransfer) e.dataTransfer.dropEffect = locked.value ? 'none' : 'copy'
}

// Drop a widget dragged from the library panel — a saved entry (`library:<id>`)
// or an open widget (`open:<id>`) — deploying a copy centred on the drop point.
function onDrop(e: DragEvent) {
  if (locked.value) return
  const payload = readDrop(e)
  const el = canvasEl.value
  if (!payload || !el) return
  const rect = el.getBoundingClientRect()
  const at = { x: e.clientX - rect.left, y: e.clientY - rect.top }
  if (payload.kind === 'library') {
    const entry = library.value.find((x) => x.id === payload.id)
    if (entry) void deployFromLibrary(entry, at)
  } else {
    void deployFromWidget(payload.id, at)
  }
}

// Right-click context menu for the canvas.
const menuItems = computed<ContextMenuItem[][]>(() => [
  [
    {
      label: t('widget.addWidget'),
      icon: 'i-lucide-plus',
      kbds: kbdsFor('add-widget'),
      disabled: locked.value,
      onSelect: () => addWidget(props.dashboard.id)
    },
    {
      label: locked.value ? t('widget.unlockDashboard') : t('widget.lockDashboard'),
      icon: locked.value ? 'i-lucide-lock-open' : 'i-lucide-lock',
      kbds: kbdsFor('toggle-lock'),
      onSelect: () => toggleLock(props.dashboard.id)
    }
  ],
  [
    {
      label: t('widget.cleanDashboard'),
      icon: 'i-lucide-trash-2',
      color: 'error',
      disabled: locked.value || !props.dashboard.widgets.length,
      onSelect: () => {
        confirmClearOpen.value = true
      }
    }
  ]
])

// Right-click context menu for empty canvas areas (widgets handle their own).
const {
  open: canvasMenuOpen,
  x: canvasMenuX,
  y: canvasMenuY,
  show: showCanvasMenu,
  close: closeCanvasMenu
} = useScopedOverlayContextMenu(`canvas:${props.dashboard.id}`)

function onCanvasContextMenu(e: MouseEvent) {
  showCanvasMenu(e.clientX, e.clientY)
}

const confirmClearOpen = ref(false)

function confirmClear() {
  clearWidgets(props.dashboard.id)
}
</script>

<template>
  <div
    ref="canvasEl"
    class="canvas-grid relative h-full w-full overflow-hidden"
    @pointerdown.self="onCanvasPointerDown"
    @contextmenu.self.prevent="onCanvasContextMenu"
    @dragenter.prevent
    @dragover.prevent="onDragOver"
    @drop.prevent="onDrop"
  >
      <!-- Link lines between connected widgets + the live drag line. The live
           line sits above widgets (z-30) so it's visible over them; the resting
           connections sit behind (z-0). -->
      <svg
        v-if="linkLines.length"
        class="pointer-events-none absolute inset-0 z-0 h-full w-full overflow-visible text-primary"
      >
        <line
          v-for="ln in linkLines"
          :key="ln.id"
          :x1="ln.x1"
          :y1="ln.y1"
          :x2="ln.x2"
          :y2="ln.y2"
          stroke="currentColor"
          :stroke-width="1.5"
          :stroke-opacity="ln.live ? 0.35 : 0.15"
          :stroke-dasharray="ln.live ? '0' : '4 4'"
        />
      </svg>
      <svg
        v-if="dragLine"
        class="pointer-events-none absolute inset-0 z-40 h-full w-full overflow-visible text-primary"
      >
        <line
          :x1="dragLine.x1"
          :y1="dragLine.y1"
          :x2="dragLine.x2"
          :y2="dragLine.y2"
          stroke="currentColor"
          :stroke-width="2"
          :stroke-opacity="0.7"
          stroke-dasharray="5 4"
          stroke-linecap="round"
        />
        <circle :cx="dragLine.x2" :cy="dragLine.y2" r="3.5" fill="currentColor" />
      </svg>
      <!-- Empty state -->
      <div
        v-if="!props.dashboard.widgets.length"
        class="pointer-events-none absolute inset-0 flex flex-col items-center justify-center gap-3 text-center"
      >
        <UIcon name="i-lucide-layout-dashboard" class="size-10 text-dimmed" />
        <p class="text-sm text-muted">{{ $t('widget.screenEmpty') }}</p>
        <UButton
          v-if="!locked"
          class="pointer-events-auto"
          icon="i-lucide-plus"
          size="sm"
          variant="soft"
          :label="$t('widget.addAWidget')"
          @click="addWidget(props.dashboard.id)"
        />
      </div>

      <DashboardWidgetBox
        v-for="w in freeWidgets"
        :key="w.id"
        :widget="w"
        :siblings="topLevelItems"
        :canvas-w="size.w"
        :canvas-h="size.h"
        :active="focusedWidgetId === w.id"
        :locked="locked"
        @focus="focusedWidgetId = w.id"
        @update="updateWidget(props.dashboard.id, w.id, $event)"
        @drag-start="beginGesture()"
        @drag-end="endGesture()"
        @resize-start="startResize(props.dashboard.id, w.id)"
        @resize="resizeWidget(props.dashboard.id, w.id, $event.w, $event.h)"
        @resize-end="endResize()"
        @remove="removeWidget(props.dashboard.id, w.id)"
        @toggle-lock="toggleWidgetLock(props.dashboard.id, w.id)"
        @toggle-header="toggleWidgetHeader(props.dashboard.id, w.id)"
      />

      <!-- Grouped widgets render inside their group container. -->
      <DashboardGroupBox
        v-for="g in groups"
        :key="g.id"
        :group="g"
        :members="membersOf(g)"
        :siblings="topLevelItems"
        :canvas-w="size.w"
        :canvas-h="size.h"
        :active="focusedWidgetId === g.id"
        :locked="locked"
        :dashboard-id="props.dashboard.id"
        @focus="focusedWidgetId = g.id"
      />

      <!-- Hidden runtimes for inter-widget Links (no UI; they only wire events). -->
      <LinksHost />

      <!-- Bottom-right confirmation toast during a selection (shift-click,
           "Group with…" or "Join with…"). Sits above the selection shield so its
           buttons work; the label/action follow the selection mode. -->
      <div
        v-if="selection.active.value && !locked"
        class="absolute bottom-4 right-4 z-[60] flex items-center gap-3 rounded-xl border border-default bg-elevated/95 px-3 py-2 shadow-lg backdrop-blur-sm"
      >
        <span class="text-sm text-highlighted">
          {{ $t('widget.selectedCount', { count: selection.selectedIds.value.length }) }}
        </span>
        <div class="flex items-center gap-1.5">
          <UButton size="xs" color="neutral" variant="ghost" :label="$t('widget.cancel')" @click="selection.clear()" />
          <UButton
            size="xs"
            color="primary"
            variant="solid"
            :icon="selection.mode.value === 'join' ? 'i-lucide-columns-3' : 'i-lucide-group'"
            :label="selection.mode.value === 'join' ? $t('widget.createJoin') : $t('widget.createGroup')"
            :disabled="!selection.isMulti.value"
            @click="createGroupFromSelection"
          />
        </div>
      </div>

      <!-- Pointer-capturing shield while creating a link or a group. Sits above
           widgets/iframes so the move/release reaches the host; the target is
           resolved by geometry in onPickUp. -->
      <div
        v-if="picking"
        class="absolute inset-0 z-50"
        :class="linkDragging ? 'cursor-crosshair' : 'cursor-pointer'"
        @pointermove="onPickMove"
        @pointerup="onPickUp"
      />
    </div>

  <UiWidgetContextMenu
    :open="canvasMenuOpen"
    :x="canvasMenuX"
    :y="canvasMenuY"
    :items="menuItems"
    @close="closeCanvasMenu"
  />

  <UiConfirmModal
    v-model:open="confirmClearOpen"
    :title="$t('widget.cleanDashboardConfirm')"
    :description="$t('widget.cleanDashboardDescription', { count: props.dashboard.widgets.length, name: props.dashboard.name })"
    :confirm-label="$t('widget.removeAll')"
    @confirm="confirmClear"
  />
</template>

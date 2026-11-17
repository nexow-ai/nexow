<script setup lang="ts">
import type { ContextMenuItem } from '@nuxt/ui'
import type { Group, Widget } from '~/composables/widgets/useDashboards'
import { useDashboards } from '~/composables/widgets/useDashboards'
import { useCanvasBox } from '~/composables/widgets/useCanvasBox'
import { canvasBoxZIndex } from '~/utils/dashboard/boxLayer'
import { useBoxSwap } from '~/composables/widgets/useBoxSwap'
import { useWidgetView } from '~/composables/widgets/useWidgetView'
import {
  useWidgetEditorTab,
  type WidgetEditorTab
} from '~/composables/widgets/useWidgetEditorTab'
import { useWidgetCapture } from '~/composables/widgets/useWidgetCapture'
import { useWidgetRerender } from '~/composables/widgets/useWidgetRerender'
import { useShortcutConfig } from '~/composables/shortcuts/useShortcutConfig'
import { COPILOT_ICON } from '~/composables/ui-chrome/useCopilotPanel'
import { notify } from '~/utils/notify'

const { kbdsFor } = useShortcutConfig()

const { t } = useI18n({ useScope: 'global' })

const props = withDefaults(
  defineProps<{
    group: Group
    // Member widget objects, in memberIds order.
    members: Widget[]
    active?: boolean
    // Dashboard-wide lock.
    locked?: boolean
    dashboardId: string
  }>(),
  { members: () => [] }
)

const emit = defineEmits<{ focus: [] }>()

// Canvas size + sibling set (free widgets + other groups, for drag collision) come
// from the canvas context instead of prop-drilling (SCALABILITY_BACKLOG #21).
const canvas = useCanvasContext()

const {
  updateGroup,
  updateWidget,
  resizeGroup,
  swapBoxes,
  makeRoomFor,
  swapMobileOrder,
  setMobileHeight,
  startResize,
  endResize,
  beginGesture,
  endGesture,
  setGroupLayout,
  setGroupActiveTab,
  toggleGroupLock,
  toggleGroupHeader,
  ungroup,
  removeGroup
} = useDashboards()

const isLocked = computed(() => props.locked || !!props.group.locked)

// Shared canvas-box scaffolding (see useCanvasBox): the group is just another
// canvas-level rectangle that cascades against free widgets + groups. Unlike
// WidgetBox, the group commits its geometry changes straight to the store.
// User pref: resizing a box pushes adjacent widgets/groups (default on).
const { resizeNeighbors } = useWidgetBehavior()

const { box, maximized, fullscreen, expanded, raised, othersRaised, toggleMaximize, toggleFullscreen, minimize, isMinimized, onSettled, interacting, dragging, cursor, dragOffset, start, cancelGesture } = useCanvasBox({
  id: () => props.group.id,
  item: () => props.group,
  canvasW: () => canvas.size.value.w,
  canvasH: () => canvas.size.value.h,
  siblings: () => canvas.topLevelItems.value,
  locked: () => isLocked.value,
  pushNeighbors: () => resizeNeighbors.value,
  allowXScroll: () => canvas.allowXScroll.value,
  allowYScroll: () => canvas.allowYScroll.value,
  reflow: () => canvas.reflow.value,
  reflowRect: () => canvas.reflowRects.value.get(props.group.id) ?? null,
  reflowRects: () => canvas.reflowRects.value,
  toContentPoint: canvas.toContentPoint,
  edgeAutoScroll: canvas.edgeAutoScroll,
  zoom: () => canvas.zoom.value,
  // Optional-chained: a box mounted standalone (tests) may get a context without it.
  view: () => canvas.view?.value,
  // Reflowing, an arrange drop only trades slots in the phone stack; the desktop
  // rects are left alone (see DashboardCanvas.onSwapBoxes).
  onSwap: (targetId) =>
    canvas.reflow.value
      ? swapMobileOrder(props.dashboardId, props.group.id, targetId)
      : swapBoxes(props.dashboardId, props.group.id, targetId),
  // Dropped on open canvas: the group stays where it was released and shoves
  // whatever it landed on out of the way.
  onArrange: (prefer) => makeRoomFor(props.dashboardId, props.group.id, prefer),
  onUpdate: (patch) => updateGroup(props.group.id, patch, props.dashboardId),
  onResize: (size) =>
    resizeGroup(props.dashboardId, props.group.id, size.w, size.h, size.fromLeft, size.fromTop),
  onDragStart: () => beginGesture(),
  onDragEnd: () => endGesture(),
  onResizeStart: () => startResize(props.dashboardId, props.group.id),
  onResizeEnd: () => endResize(),
  onFocus: () => emit('focus')
})

// A group is a canvas-level box too, so it glides with the same lit edge when the
// screen is being re-composed (see useLayoutChoreography / WidgetBox).
const { arranging } = useLayoutChoreography()
const isArranging = computed(() => !interacting.value && arranging.value.includes(props.group.id))

// Arrange drag: highlight this group while it's the pending drop target.
const boxSwap = useBoxSwap()
const swapTarget = computed(() => boxSwap.targetId.value === props.group.id)

// ---- View-mode fan-out: the group's editor tabs open ALL members at once ----
const view = useWidgetView()
const editorTabs = useWidgetEditorTab()
const allPrompt = computed(
  () => props.members.length > 0 && props.members.every((m) => view.get(m.id) === 'prompt')
)

/** Active editor tab when every member is in the editor on the same tab. */
const allEditorTab = computed((): WidgetEditorTab | null => {
  if (!allPrompt.value || !props.members.length) return null
  const first = editorTabs.get(props.members[0]!.id)
  return props.members.every((m) => editorTabs.get(m.id) === first) ? first : null
})

function openAllEditorTab(tab: WidgetEditorTab) {
  // Don't call editorTabs.open per member — that toggles the first one off when
  // it is already on this tab. Fan out set + view instead.
  if (allEditorTab.value === tab) {
    for (const m of props.members) view.set(m.id, 'ui')
    return
  }
  for (const m of props.members) {
    editorTabs.set(m.id, tab)
    view.set(m.id, 'prompt')
  }
}

function showAllWidgets() {
  for (const m of props.members) view.set(m.id, 'ui')
}

function toggleAllPrompt() {
  if (allPrompt.value) showAllWidgets()
  else openAllEditorTab('prompt')
}

// Re-boot every member's sandbox with its current code (header button + menu).
// Members in prompt view have no iframe, so they simply have nothing to restart.
const { rerender } = useWidgetRerender()
function rerenderMembers() {
  for (const m of props.members) rerender(m.id)
}

// Member shown in 'tabs' layout (falls back to the first member).
const activeMember = computed(
  () => props.members.find((m) => m.id === props.group.activeWidgetId) ?? props.members[0]
)

function memberLocked(m: Widget): boolean {
  return isLocked.value || !!m.locked
}

// ---- Group header context menu ----
const { open: menuOpen, x: menuX, y: menuY, show: showMenu, close: closeMenu } = useScopedOverlayContextMenu(
  computed(() => `group:${props.group.id}`)
)
const { close: closeAnyOverlayMenu } = useOverlayContextMenu()

function onGroupPointerDown() {
  closeAnyOverlayMenu()
  emit('focus')
}
// Single group menu, reachable by right-clicking ANYWHERE in the group box —
// header or any member. This is what keeps a hidden header recoverable: a member
// right-click still opens this menu (which has "Show header").
function onGroupContextMenu(e: MouseEvent) {
  emit('focus')
  showMenu(e.clientX, e.clientY)
}
// Same menu, opened from a member's forwarded (iframe) right-click coordinates.
function showGroupMenuAt(p: { x: number; y: number }) {
  emit('focus')
  showMenu(p.x, p.y)
}

// Touch has no right-click, so a long press on the header opens the same menu —
// standing the drag that press armed back down first (see useLongPress).
const longPress = useLongPress((x, y) => showGroupMenuAt({ x, y }), { onTakeOver: cancelGesture })

function onHeaderPointerDown(e: PointerEvent) {
  longPress.start(e)
  start(e, 'drag')
}

const isJoin = computed(() => props.group.layout === 'tabs' || props.group.layout === 'mosaic')

// "Download image". A Join in tabs mode exports only the active tab; a frozen
// Group or a Mosaic composites every member onto one canvas, laid out from the
// members' live rects inside the body (bodyEl). Each capture runs inside its own
// sandboxed iframe — see useWidgetCapture.
const capture = useWidgetCapture()
const bodyEl = ref<HTMLElement>()
async function downloadImage() {
  try {
    if (props.group.layout === 'tabs') {
      const m = activeMember.value
      if (!m) throw new Error('No active tab')
      await capture.downloadWidget({ id: m.id, title: props.group.title || m.title })
    } else {
      if (!bodyEl.value) throw new Error('Group body not mounted')
      await capture.downloadComposite({
        container: bodyEl.value,
        memberIds: props.members.map((m) => m.id),
        title: props.group.title
      })
    }
  } catch {
    notify({ level: 'error', title: t('widget.downloadImageError') })
  }
}

// "Send image to Copilot": same capture as Download image (active tab, or the whole
// Group/Mosaic composited), forwarded into the Copilot chat instead of downloaded.
const copilot = useCopilot()
async function sendImageToCopilot() {
  try {
    if (props.group.layout === 'tabs') {
      const m = activeMember.value
      if (!m) throw new Error('No active tab')
      const shot = await capture.snapshotWidget({ id: m.id })
      copilot.stageImage({
        dataUrl: shot.dataUrl,
        title: props.group.title || m.title,
        fallback: 'group'
      })
    } else {
      if (!bodyEl.value) throw new Error('Group body not mounted')
      const shot = await capture.snapshotComposite({
        container: bodyEl.value,
        memberIds: props.members.map((m) => m.id)
      })
      copilot.stageImage({
        dataUrl: shot.dataUrl,
        title: props.group.title,
        fallback: 'group'
      })
    }
  } catch {
    notify({ level: 'error', title: t('copilot.sendError') })
  }
}

const menuItems = computed<ContextMenuItem[][]>(() => {
  const main: ContextMenuItem[] = [
    ...(isLocked.value
      ? []
      : [{
          label: t('widget.minimize'),
          icon: 'i-lucide-minimize-2',
          disabled: !expanded.value && isMinimized.value,
          kbds: kbdsFor('minimize-widget'),
          onSelect: minimize
        }]),
    // Drop a phone-only height so the box follows the desktop layout again
    // (see the same item in WidgetBox).
    ...(!isLocked.value && canvas.reflow.value && props.group.mobileFh != null
      ? [{
          label: t('widget.resetMobileHeight'),
          icon: 'i-lucide-rotate-ccw',
          onSelect: () => setMobileHeight(props.dashboardId, props.group.id, null)
        }]
      : []),
    {
      label: maximized.value ? t('widget.restore') : t('widget.maximize'),
      icon: maximized.value ? 'i-lucide-shrink' : 'i-lucide-maximize-2',
      kbds: kbdsFor('toggle-maximize'),
      onSelect: toggleMaximize
    },
    {
      label: fullscreen.value ? t('widget.restore') : t('widget.fullscreen'),
      icon: fullscreen.value ? 'i-lucide-shrink' : 'i-lucide-maximize',
      kbds: kbdsFor('toggle-widget-fullscreen'),
      onSelect: toggleFullscreen
    },
    // Hidden while the dashboard owns the lock — unlock the dashboard first.
    ...(props.locked
      ? []
      : [
          {
            label: props.group.locked ? t('widget.unlockGroup') : t('widget.lockGroup'),
            icon: props.group.locked ? 'i-lucide-lock-open' : 'i-lucide-lock',
            onSelect: () => toggleGroupLock(props.group.id, props.dashboardId)
          }
        ]),
    {
      label: props.group.headerHidden ? t('widget.showHeader') : t('widget.hideHeader'),
      icon: props.group.headerHidden ? 'i-lucide-panel-top' : 'i-lucide-panel-top-dashed',
      onSelect: () => toggleGroupHeader(props.group.id, props.dashboardId)
    },
    {
      label: t('widget.rerenderGroup'),
      icon: 'i-lucide-refresh-cw',
      disabled: allPrompt.value,
      onSelect: rerenderMembers
    },
    // Export: the active tab, or the whole Group/Mosaic composited. Disabled while
    // every member is in prompt mode — there's nothing rendered to capture.
    {
      label: t('widget.downloadImage'),
      icon: 'i-lucide-image-down',
      disabled: allPrompt.value,
      onSelect: downloadImage
    },
    {
      label: t('widget.sendImageToCopilot'),
      icon: COPILOT_ICON,
      disabled: allPrompt.value,
      onSelect: sendImageToCopilot
    }
  ]
  // A locked group is read-only: no prompt editing, layout changes or ungrouping.
  if (isLocked.value) return [main]

  // Layout switch only for a Join (tabs ↔ mosaic); a frozen Group has none.
  if (isJoin.value) {
    main.unshift({
      label: props.group.layout === 'tabs' ? t('widget.mosaicLayout') : t('widget.tabsLayout'),
      icon: props.group.layout === 'tabs' ? 'i-lucide-layout-grid' : 'i-lucide-panels-top-left',
      onSelect: () =>
        setGroupLayout(props.group.id, props.group.layout === 'tabs' ? 'mosaic' : 'tabs', props.dashboardId)
    })
  }
  main.unshift({
    label: allPrompt.value ? t('widget.showWidgets') : t('widget.editWidgets'),
    icon: allPrompt.value ? 'i-lucide-layout-dashboard' : 'i-lucide-message-square',
    onSelect: toggleAllPrompt
  })

  return [
    main,
    [
      {
        label: t('widget.ungroup'),
        icon: 'i-lucide-ungroup',
        onSelect: () => ungroup(props.group.id, props.dashboardId)
      },
      {
        label: t('widget.removeGroup'),
        icon: 'i-lucide-x',
        color: 'error',
        onSelect: closeGroup
      }
    ]
  ]
})

const closingGroup = ref(false)
async function closeGroup() {
  if (closingGroup.value) return
  closingGroup.value = true
  try { await removeGroup(props.group.id, props.dashboardId) }
  finally { closingGroup.value = false }
}

</script>

<template>
  <div
    :data-group-id="group.id"
    :aria-busy="closingGroup || undefined"
    class="group/box absolute"
    :class="[
      interacting ? '' : 'transition-[left,top,width,height,transform] duration-300 ease-in-out',
      isArranging ? 'group-box--arranging' : '',
      closingGroup ? 'pointer-events-none opacity-60' : ''
    ]"
    :style="{
      left: `${box.x}px`,
      top: `${box.y}px`,
      width: `${box.w}px`,
      height: `${box.h}px`,
      // Reflow swap drag: float the box over the stack, following the pointer.
      transform: dragOffset ? `translate(${dragOffset.x}px, ${dragOffset.y}px)` : undefined,
      // In transit the box goes see-through and rides above whatever it crosses
      // (the free canvas lets it travel straight over its neighbours).
      opacity: dragOffset ? 0.85 : dragging ? 0.9 : undefined,
      // Same scale as free widgets (see canvasBoxZIndex). backdrop-filter lives
      // on the inner shell so it cannot promote this stacking context above a
      // raised sibling — that was burying fullscreen widgets under a join.
      zIndex: canvasBoxZIndex({
        dragging: !!(dragOffset || dragging),
        raised,
        active,
        othersRaised
      }),
      isolation: raised ? 'isolate' : undefined
    }"
    @pointerdown="onGroupPointerDown"
    @contextmenu.prevent.stop="onGroupContextMenu"
    @transitionend.self="onSettled"
  >
    <!-- Clipping shell: rounded corners + border + blur. z-index stays on the
         outer wrapper so a sibling overlay can cover this box. -->
    <div
      style="border-radius: var(--ui-radius)"
      class="group-box-shell relative flex h-full w-full flex-col overflow-hidden border bg-elevated/40 shadow-sm backdrop-blur-sm"
      :class="
        swapTarget
          ? 'border-primary ring-2 ring-primary'
          : active
            ? 'border-default shadow-[0_4px_20px_-4px_rgb(0_0_0/0.12),0_2px_8px_-2px_rgb(0_0_0/0.08)]'
            : 'border-default hover:shadow-md'
      "
    >
    <!-- Shared header (drag handle): title / tab strip + fan-out controls. -->
    <DashboardGroupBoxHeader
      :group="group"
      :members="members"
      :active-member-id="activeMember?.id"
      :is-locked="isLocked"
      :maximized="maximized"
      :fullscreen="fullscreen"
      :minimized="isMinimized"
      :is-join="isJoin"
      :all-prompt="allPrompt"
      :all-editor-tab="allEditorTab"
      :dashboard-locked="locked"
      @pointerdown="onHeaderPointerDown"
      @settled="onSettled"
      @rename-group="updateGroup(group.id, { title: $event }, dashboardId)"
      @rename-member="updateWidget(dashboardId, $event.id, { title: $event.title })"
      @set-active-tab="setGroupActiveTab(group.id, $event, dashboardId)"
      @set-layout="setGroupLayout(group.id, $event, dashboardId)"
      @open-editor-tab="openAllEditorTab"
      @show-all-widgets="showAllWidgets"
      @minimize="minimize"
      @toggle-maximize="toggleMaximize"
      @toggle-fullscreen="toggleFullscreen"
      @rerender="rerenderMembers"
      @remove="closeGroup"
      @toggle-lock="toggleGroupLock(group.id, dashboardId)"
    />

    <!-- Body -->
    <div ref="bodyEl" class="relative min-h-0 flex-1">
      <!-- Tabs: only the active member is mounted/visible. -->
      <template v-if="group.layout === 'tabs'">
        <div v-if="activeMember" class="absolute inset-0 flex flex-col">
          <WidgetsView
            :key="activeMember.id"
            :widget="activeMember"
            :is-locked="memberLocked(activeMember)"
            @request-maximize="toggleMaximize"
            @request-fullscreen="toggleFullscreen"
            @request-minimize="minimize"
            @contextmenu="showGroupMenuAt($event)"
          />
        </div>
      </template>

      <!-- Mosaic: every member tiled by its content-relative fractions. -->
      <template v-else>
        <!-- Grouped widgets have NO individual header — just the tiled content,
             separated by the tile border. The single group header names them. -->
        <div
          v-for="m in members"
          :key="m.id"
          class="absolute p-0.5"
          :style="{
            left: `${m.fx * 100}%`,
            top: `${m.fy * 100}%`,
            width: `${m.fw * 100}%`,
            height: `${m.fh * 100}%`
          }"
          @contextmenu.prevent.stop="onGroupContextMenu($event)"
        >
          <div class="group/tile flex h-full w-full flex-col overflow-hidden rounded-lg bg-elevated/60">
            <WidgetsView
              :widget="m"
              :is-locked="memberLocked(m)"
              @request-maximize="toggleMaximize"
              @request-fullscreen="toggleFullscreen"
              @request-minimize="minimize"
              @contextmenu="showGroupMenuAt($event)"
            />
          </div>
        </div>
      </template>
    </div>
    </div>

    <!-- Border resize grips — hidden while reflowing (sizes come from the flex-wrap layout). -->
    <template v-if="!isLocked && !expanded && !canvas.reflow.value">
      <div
        class="absolute inset-x-0 top-0 z-20 flex h-3 -translate-y-1/2 cursor-row-resize touch-none items-center justify-center"
        role="separator"
        aria-orientation="horizontal"
        @pointerdown.stop="start($event, 'resize', 'top')"
      >
        <UIcon
          name="i-lucide-ellipsis"
          class="size-3.5 text-dimmed opacity-0 transition group-hover/box:opacity-100 pointer-coarse:opacity-100 hover:text-muted"
        />
      </div>
      <div
        class="absolute inset-y-0 right-0 z-20 flex w-3 translate-x-1/2 cursor-col-resize touch-none items-center justify-center"
        role="separator"
        aria-orientation="vertical"
        @pointerdown.stop="start($event, 'resize', 'right')"
      >
        <UIcon
          name="i-lucide-ellipsis-vertical"
          class="size-3.5 text-dimmed opacity-0 transition group-hover/box:opacity-100 pointer-coarse:opacity-100 hover:text-muted"
        />
      </div>
      <div
        class="absolute inset-x-0 bottom-0 z-20 flex h-3 translate-y-1/2 cursor-row-resize touch-none items-center justify-center"
        role="separator"
        aria-orientation="horizontal"
        @pointerdown.stop="start($event, 'resize', 'bottom')"
      >
        <UIcon
          name="i-lucide-ellipsis"
          class="size-3.5 text-dimmed opacity-0 transition group-hover/box:opacity-100 pointer-coarse:opacity-100 hover:text-muted"
        />
      </div>
      <div
        class="absolute inset-y-0 left-0 z-20 flex w-3 -translate-x-1/2 cursor-col-resize touch-none items-center justify-center"
        role="separator"
        aria-orientation="vertical"
        @pointerdown.stop="start($event, 'resize', 'left')"
      >
        <UIcon
          name="i-lucide-ellipsis-vertical"
          class="size-3.5 text-dimmed opacity-0 transition group-hover/box:opacity-100 pointer-coarse:opacity-100 hover:text-muted"
        />
      </div>
      <div
        class="absolute left-0 top-0 z-30 h-4 w-4 -translate-x-1/2 -translate-y-1/2 cursor-nwse-resize touch-none"
        @pointerdown.stop="start($event, 'resize', 'top-left')"
      />
      <div
        class="absolute right-0 top-0 z-30 h-4 w-4 -translate-y-1/2 translate-x-1/2 cursor-nesw-resize touch-none"
        @pointerdown.stop="start($event, 'resize', 'top-right')"
      />
      <div
        class="absolute bottom-0 left-0 z-30 h-4 w-4 -translate-x-1/2 translate-y-1/2 cursor-nesw-resize touch-none"
        @pointerdown.stop="start($event, 'resize', 'bottom-left')"
      />
      <div
        class="absolute bottom-0 right-0 z-30 h-4 w-4 translate-x-1/2 translate-y-1/2 cursor-nwse-resize touch-none"
        @pointerdown.stop="start($event, 'resize', 'bottom-right')"
      />
    </template>

    <!-- Reflow (small screens): heights are the flow's one free axis, so only the
         bottom grip remains — always visible (touch has no hover). -->
    <template v-else-if="!isLocked && !expanded">
      <div
        class="absolute inset-x-0 bottom-0 z-20 flex h-4 translate-y-1/2 cursor-row-resize touch-none items-center justify-center"
        role="separator"
        aria-orientation="horizontal"
        @pointerdown.stop="start($event, 'resize', 'bottom')"
      >
        <UIcon name="i-lucide-ellipsis" class="size-3.5 text-dimmed" />
      </div>
    </template>

    <UiContextMenu :open="menuOpen" :x="menuX" :y="menuY" :items="menuItems" @close="closeMenu" />

    <!-- Gesture shield: while dragging/resizing, a full-screen layer above every
         widget iframe keeps pointer events flowing to `window`, so the move never
         stalls when the cursor crosses a sandboxed iframe (smooth, not laggy). -->
    <Teleport to="body">
      <div v-if="interacting" class="fixed inset-0 z-[100]" :style="{ cursor }" />
    </Teleport>
  </div>
</template>

<style scoped>
/* Gliding to a composed slot during an Arrange / Copilot layout pass — the same
   lit edge and springier easing WidgetBox uses, so a screen mixing groups and
   free widgets re-composes as one motion. */
.group-box--arranging {
  transition-duration: 560ms !important;
  transition-timing-function: cubic-bezier(0.22, 1, 0.36, 1) !important;
}
.group-box--arranging > .group-box-shell {
  border-color: color-mix(in oklch, var(--ui-primary) 55%, var(--ui-border));
  box-shadow:
    0 0 0 1px color-mix(in oklch, var(--ui-primary) 30%, transparent),
    0 10px 34px -18px color-mix(in oklch, var(--ui-primary) 70%, transparent);
}

@media (prefers-reduced-motion: reduce) {
  .group-box--arranging {
    transition-duration: 0ms !important;
  }
}
</style>

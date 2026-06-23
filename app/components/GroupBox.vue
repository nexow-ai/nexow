<script setup lang="ts">
import type { ContextMenuItem } from '@nuxt/ui'
import type { Group, Widget } from '~/composables/useDashboards'
import { useDashboards } from '~/composables/useDashboards'
import { useWidgetDrag } from '~/composables/useWidgetDrag'
import { useWidgetView } from '~/composables/useWidgetView'

const props = withDefaults(
  defineProps<{
    group: Group
    // Member widget objects, in memberIds order.
    members: Widget[]
    canvasW: number
    canvasH: number
    // Top-level items (free widgets + other groups) for drag collision.
    siblings?: Widget[]
    active?: boolean
    // Dashboard-wide lock.
    locked?: boolean
    dashboardId: string
  }>(),
  { siblings: () => [], members: () => [] }
)

const emit = defineEmits<{ focus: [] }>()

const {
  updateGroup,
  updateWidget,
  resizeGroup,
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

// Pixel geometry from the group's canvas-relative fractions.
const px = computed(() => ({
  x: props.group.fx * props.canvasW,
  y: props.group.fy * props.canvasH,
  w: props.group.fw * props.canvasW,
  h: props.group.fh * props.canvasH
}))

// Group-level maximize (mirror of WidgetBox): fill the canvas without touching
// stored fractions, so restore is exact.
const maximized = ref(false)
const raised = ref(false)
function toggleMaximize() {
  if (maximized.value) maximized.value = false
  else {
    raised.value = true
    maximized.value = true
  }
}
function onSettled() {
  if (!maximized.value) raised.value = false
}
const box = computed(() =>
  maximized.value ? { x: 0, y: 0, w: props.canvasW, h: props.canvasH } : px.value
)

// Move/resize the whole group (reuses the widget drag engine; the group is just
// another canvas-level rectangle that cascades against free widgets + groups).
const { interacting, start } = useWidgetDrag({
  widgetId: () => props.group.id,
  canvasW: () => props.canvasW,
  canvasH: () => props.canvasH,
  siblings: () => props.siblings,
  blocked: () => isLocked.value || maximized.value,
  px: () => px.value,
  onUpdate: (patch) => updateGroup(props.group.id, patch, props.dashboardId),
  onResize: (size) => resizeGroup(props.dashboardId, props.group.id, size.w, size.h),
  onDragStart: () => beginGesture(),
  onDragEnd: () => endGesture(),
  onResizeStart: () => startResize(props.dashboardId, props.group.id),
  onResizeEnd: () => endResize(),
  onFocus: () => emit('focus')
})

// ---- View-mode fan-out: the group's "edit prompt" flips ALL members at once ----
const view = useWidgetView()
const allPrompt = computed(
  () => props.members.length > 0 && props.members.every((m) => view.get(m.id) === 'prompt')
)
function toggleAllPrompt() {
  const target = allPrompt.value ? 'ui' : 'prompt'
  for (const m of props.members) view.set(m.id, target)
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
function onHeaderContextMenu(e: MouseEvent) {
  emit('focus')
  showMenu(e.clientX, e.clientY)
}

const isJoin = computed(() => props.group.layout === 'tabs' || props.group.layout === 'mosaic')

const menuItems = computed<ContextMenuItem[][]>(() => {
  const main: ContextMenuItem[] = [
    {
      label: allPrompt.value ? 'Show widgets' : 'Edit prompt',
      icon: allPrompt.value ? 'i-lucide-layout-dashboard' : 'i-lucide-wand-sparkles',
      onSelect: toggleAllPrompt
    },
    // Layout switch only for a Join (tabs ↔ mosaic); a frozen Group has none.
    ...(isJoin.value
      ? [
          {
            label: props.group.layout === 'tabs' ? 'Mosaic layout' : 'Tabs layout',
            icon: props.group.layout === 'tabs' ? 'i-lucide-layout-grid' : 'i-lucide-panels-top-left',
            onSelect: () =>
              setGroupLayout(props.group.id, props.group.layout === 'tabs' ? 'mosaic' : 'tabs', props.dashboardId)
          }
        ]
      : []),
    {
      label: maximized.value ? 'Restore' : 'Maximize',
      icon: maximized.value ? 'i-lucide-minimize-2' : 'i-lucide-maximize-2',
      onSelect: toggleMaximize
    },
    {
      label: props.group.locked ? 'Unlock group' : 'Lock group',
      icon: props.group.locked ? 'i-lucide-lock-open' : 'i-lucide-lock',
      onSelect: () => toggleGroupLock(props.group.id, props.dashboardId)
    },
    {
      label: props.group.headerHidden ? 'Show header' : 'Hide header',
      icon: props.group.headerHidden ? 'i-lucide-panel-top' : 'i-lucide-panel-top-dashed',
      onSelect: () => toggleGroupHeader(props.group.id, props.dashboardId)
    }
  ]
  if (isLocked.value) return [main]
  return [
    main,
    [
      {
        label: 'Ungroup',
        icon: 'i-lucide-ungroup',
        onSelect: () => ungroup(props.group.id, props.dashboardId)
      },
      {
        label: 'Remove group',
        icon: 'i-lucide-x',
        color: 'error',
        onSelect: () => removeGroup(props.group.id, props.dashboardId)
      }
    ]
  ]
})

// ---- Per-member context menu (mosaic tiles + runtime right-click) ----
const memberMenu = useScopedOverlayContextMenu(computed(() => `gmember:${props.group.id}`))
const menuMemberId = ref<string | null>(null)
function openMemberMenu(memberId: string, clientX: number, clientY: number) {
  emit('focus')
  menuMemberId.value = memberId
  memberMenu.show(clientX, clientY)
}
const memberMenuItems = computed<ContextMenuItem[][]>(() => {
  const id = menuMemberId.value
  if (!id) return []
  const isPrompt = view.get(id) === 'prompt'
  const main: ContextMenuItem[] = [
    {
      label: isPrompt ? 'Show widget' : 'Edit prompt',
      icon: isPrompt ? 'i-lucide-layout-dashboard' : 'i-lucide-wand-sparkles',
      onSelect: () => view.toggle(id)
    }
  ]
  if (isLocked.value) return [main]
  // No per-member extraction (it left widgets overlapping/blocked) — dissolve the
  // whole group instead; every widget becomes independent again.
  return [
    main,
    [
      {
        label: 'Ungroup',
        icon: 'i-lucide-ungroup',
        onSelect: () => ungroup(props.group.id, props.dashboardId)
      }
    ]
  ]
})
</script>

<template>
  <div
    :data-group-id="group.id"
    class="group/box absolute flex flex-col overflow-hidden rounded-xl border-2 bg-elevated/40 shadow-sm backdrop-blur-sm"
    :class="[
      active ? 'border-primary/60 shadow-lg ring-1 ring-primary/30' : 'border-dashed border-default hover:shadow-md',
      interacting ? 'transition-shadow' : 'transition-[left,top,width,height,box-shadow] duration-300 ease-in-out'
    ]"
    :style="{
      left: `${box.x}px`,
      top: `${box.y}px`,
      width: `${box.w}px`,
      height: `${box.h}px`,
      zIndex: raised ? 40 : active ? 30 : 9
    }"
    @pointerdown="onGroupPointerDown"
    @contextmenu.prevent.stop="onHeaderContextMenu"
  >
    <!-- Shared header (drag handle): title + fan-out controls -->
    <div
      class="flex shrink-0 touch-none items-center justify-between gap-1 overflow-hidden border-b bg-default/60 px-2 transition-all duration-300 ease-in-out"
      :class="[
        group.headerHidden ? 'pointer-events-none h-0 border-transparent opacity-0' : 'h-9 border-default/70 opacity-100',
        isLocked || maximized ? 'cursor-default' : 'cursor-grab active:cursor-grabbing'
      ]"
      @pointerdown="start($event, 'drag')"
      @transitionend.self="onSettled"
    >
      <!-- Tabs Join: the header IS the editable widget tabs (click to switch,
           double-click to rename). Group / mosaic: one named header. -->
      <div v-if="group.layout !== 'tabs'" class="flex min-w-0 items-center gap-1.5">
        <UIcon name="i-lucide-group" class="size-3.5 shrink-0 text-muted" />
        <EditableLabel
          :model-value="group.title"
          :editable="!isLocked"
          @update:model-value="updateGroup(group.id, { title: $event }, dashboardId)"
        />
      </div>
      <div v-else class="flex min-w-0 flex-1 items-center gap-0.5 overflow-x-auto">
        <div
          v-for="m in members"
          :key="m.id"
          class="shrink-0 rounded-md px-2 py-0.5 text-xs font-medium transition-colors"
          :class="m.id === activeMember?.id ? 'bg-primary/15 text-primary' : 'text-muted hover:bg-default/60 hover:text-highlighted'"
          @pointerdown.stop
          @click="setGroupActiveTab(group.id, m.id, dashboardId)"
        >
          <EditableLabel
            :model-value="m.title"
            :editable="!isLocked"
            @update:model-value="updateWidget(dashboardId, m.id, { title: $event })"
          />
        </div>
      </div>

      <div class="flex items-center gap-1 opacity-0 transition-opacity focus-within:opacity-100 group-hover/box:opacity-100">
        <SegmentedControl
          v-if="!isLocked && isJoin"
          :model-value="group.layout"
          :items="[
            { value: 'tabs', icon: 'i-lucide-panels-top-left' },
            { value: 'mosaic', icon: 'i-lucide-layout-grid' }
          ]"
          @update:model-value="(v) => setGroupLayout(group.id, (v as 'tabs' | 'mosaic'), dashboardId)"
          @pointerdown.stop
        />
        <UTooltip v-if="!isLocked" :text="allPrompt ? 'Show widgets' : 'Edit prompt'">
          <UButton
            :icon="allPrompt ? 'i-lucide-layout-dashboard' : 'i-lucide-wand-sparkles'"
            color="neutral"
            variant="ghost"
            size="xs"
            square
            :aria-label="allPrompt ? 'Show all widgets' : 'Edit all prompts'"
            @pointerdown.stop
            @click="toggleAllPrompt"
          />
        </UTooltip>
        <UTooltip :text="maximized ? 'Restore' : 'Maximize'">
          <UButton
            :icon="maximized ? 'i-lucide-minimize-2' : 'i-lucide-maximize-2'"
            color="neutral"
            variant="ghost"
            size="xs"
            square
            :aria-label="maximized ? 'Restore group' : 'Maximize group'"
            @pointerdown.stop
            @click="toggleMaximize"
          />
        </UTooltip>
        <UTooltip v-if="!isLocked || group.locked" :text="group.locked ? 'Unlock group' : 'Remove group'">
          <LockCloseButton
            :locked="!!group.locked"
            :closable="!isLocked"
            close-label="Remove group"
            unlock-label="Unlock group"
            @close="removeGroup(group.id, dashboardId)"
            @unlock="toggleGroupLock(group.id, dashboardId)"
          />
        </UTooltip>
      </div>
    </div>

    <!-- Body -->
    <div class="relative min-h-0 flex-1">
      <!-- Tabs: only the active member is mounted/visible. -->
      <template v-if="group.layout === 'tabs'">
        <div v-if="activeMember" class="absolute inset-0 flex flex-col">
          <WidgetView
            :key="activeMember.id"
            :widget="activeMember"
            :is-locked="memberLocked(activeMember)"
            :siblings="members"
            @request-maximize="toggleMaximize"
            @contextmenu="openMemberMenu(activeMember!.id, $event.x, $event.y)"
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
          class="group/tile absolute flex flex-col overflow-hidden rounded-lg border border-default bg-elevated/60"
          :style="{
            left: `${m.fx * 100}%`,
            top: `${m.fy * 100}%`,
            width: `${m.fw * 100}%`,
            height: `${m.fh * 100}%`
          }"
          @contextmenu.prevent.stop="openMemberMenu(m.id, $event.clientX, $event.clientY)"
        >
          <WidgetView
            :widget="m"
            :is-locked="memberLocked(m)"
            :siblings="members"
            @request-maximize="toggleMaximize"
            @contextmenu="openMemberMenu(m.id, $event.x, $event.y)"
          />
        </div>
      </template>
    </div>

    <!-- Resize handle -->
    <div
      v-if="!isLocked && !maximized"
      class="absolute bottom-0 right-0 h-4 w-4 cursor-se-resize touch-none"
      @pointerdown="start($event, 'resize')"
    >
      <svg class="absolute bottom-0.5 right-0.5 text-muted" width="10" height="10" viewBox="0 0 10 10" fill="none">
        <path d="M9 1 1 9M9 5 5 9" stroke="currentColor" stroke-width="1.2" stroke-linecap="round" />
      </svg>
    </div>

    <WidgetContextMenu :open="menuOpen" :x="menuX" :y="menuY" :items="menuItems" @close="closeMenu" />
    <WidgetContextMenu
      :open="memberMenu.open.value"
      :x="memberMenu.x.value"
      :y="memberMenu.y.value"
      :items="memberMenuItems"
      @close="memberMenu.close"
    />
  </div>
</template>

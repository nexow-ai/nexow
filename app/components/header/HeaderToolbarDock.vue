<script setup lang="ts">
// The draggable dock that carries the fast-action toolbar (HeaderToolbar) around the
// canvas perimeter. It used to hang under the header; now it snaps to whichever ring
// edge is nearest the pointer — top (under the header), bottom (window floor), left
// (rail's right border) or right (panels' left border) — and slides along it.
// Orientation follows the edge. useToolbarPosition owns the geometry + drag math; this
// component is the surface: a fully bordered tray rounded to --ui-radius (the
// Themes → app radius setting), flanked by grab grips, with the right-click
// show/hide + dock menu.
//
// It sits at z-30 — under the panels (z-[70]) and the two chrome bars — so an open panel
// always paints over it, and it's constrained to the panels' left border anyway so the
// two never actually overlap. Fixed positioning uses viewport coords, matching the ring.
import type { ContextMenuItem } from '@nuxt/ui'
import type { ToolbarEdge } from '~/composables/ui-chrome/useToolbarPosition'
import { useFollowPanelSlide } from '~/composables/ui-chrome/useFollowPanelSlide'

const { t } = useI18n({ useScope: 'global' })

const {
  edge,
  orientation,
  style: trayStyle,
  dragging,
  setEdge,
  reportTrayEl,
  onPointerDown,
  onPointerMove,
  onPointerUp
} = useToolbarPosition()

const { trayVisible, isVisible, toggle } = useToolbar()

const vertical = computed(() => orientation.value === 'vertical')

// When hidden, slide off the nearest screen edge.
const hiddenClass = computed(() => ({
  top: '-translate-y-[200%]',
  bottom: 'translate-y-[200%]',
  left: '-translate-x-[200%]',
  right: 'translate-x-[200%]'
}[edge.value]))

// ---- Right-click menu: action show/hide + dock edge ------------------------
// Uses the shared single-overlay menu system so it also closes any other open menu.
const {
  open: menuOpen,
  x: menuX,
  y: menuY,
  show: showMenu,
  close: closeMenu
} = useScopedOverlayContextMenu('toolbar')

const DOCK_EDGES: { edge: ToolbarEdge, labelKey: string, icon: string }[] = [
  { edge: 'top', labelKey: 'dockTop', icon: 'i-lucide-arrow-up-to-line' },
  { edge: 'right', labelKey: 'dockRight', icon: 'i-lucide-arrow-right-to-line' },
  { edge: 'bottom', labelKey: 'dockBottom', icon: 'i-lucide-arrow-down-to-line' },
  { edge: 'left', labelKey: 'dockLeft', icon: 'i-lucide-arrow-left-to-line' }
]

const menuItems = computed<ContextMenuItem[][]>(() => [
  TOOLBAR_ACTIONS.map(a => ({
    label: t(`header.toolbar.${a.labelKey}`),
    icon: a.icon,
    type: 'checkbox' as const,
    checked: isVisible(a.id),
    onSelect: () => toggle(a.id)
  })),
  DOCK_EDGES.map(d => ({
    label: t(`header.toolbar.${d.labelKey}`),
    icon: d.icon,
    type: 'checkbox' as const,
    checked: edge.value === d.edge,
    onSelect: () => setEdge(d.edge)
  }))
])

function onContextMenu(e: MouseEvent) {
  showMenu(e.clientX, e.clientY)
}

const trayEl = ref<HTMLElement | null>(null)
onMounted(() => reportTrayEl(trayEl.value))
// Opening/closing a panel moves the right-edge ring: ride the panel's slide instead
// of gliding there on the main thread after it (see useFollowPanelSlide).
useFollowPanelSlide(trayEl, () => trayVisible.value && !dragging.value)
onBeforeUnmount(() => reportTrayEl(null))
</script>

<template>
  <!-- data-tour: the tip demos point here (app/tips/demos.ts). -->
  <div
    ref="trayEl"
    data-tour="toolbar"
    class="group/toolbar-tray fixed z-30 flex touch-none select-none items-center rounded-[var(--ui-radius)] border border-default bg-default/80 backdrop-blur transition-[left,top,translate,transform,box-shadow] duration-200 ease-out hover:shadow-[0_0_28px_-2px_color-mix(in_oklch,var(--ui-primary)_55%,transparent),0_0_48px_-8px_color-mix(in_oklch,var(--ui-primary)_35%,transparent)]"
    :class="[
      vertical ? 'w-(--nexow-chrome-bar-size) flex-col py-1' : 'h-(--nexow-chrome-bar-size) px-1',
      dragging ? 'cursor-grabbing transition-none' : 'cursor-grab',
      trayVisible ? 'translate-x-0 translate-y-0' : `${hiddenClass} pointer-events-none`
    ]"
    :style="trayStyle"
    @pointerdown="onPointerDown"
    @pointermove="onPointerMove"
    @pointerup="onPointerUp"
    @pointercancel="onPointerUp"
    @contextmenu.capture.prevent.stop="onContextMenu"
  >
    <!-- Grab grip — sits before the toolbar; its bar runs across the drag axis. -->
    <span
      class="group/grip flex shrink-0 items-center justify-center"
      :class="vertical ? 'h-4' : 'w-4'"
    >
      <UIcon
        :name="vertical ? 'i-lucide-grip-horizontal' : 'i-lucide-grip-vertical'"
        class="size-3.5 transition-colors"
        :class="dragging ? 'text-default' : 'text-dimmed group-hover/grip:text-muted'"
      />
    </span>

    <HeaderToolbar :edge="edge" />

    <!-- Trailing grip. -->
    <span
      class="group/grip flex shrink-0 items-center justify-center"
      :class="vertical ? 'h-4' : 'w-4'"
    >
      <UIcon
        :name="vertical ? 'i-lucide-grip-horizontal' : 'i-lucide-grip-vertical'"
        class="size-3.5 transition-colors"
        :class="dragging ? 'text-default' : 'text-dimmed group-hover/grip:text-muted'"
      />
    </span>

    <!-- Toolbar show/hide + dock menu -->
    <UiContextMenu
      :open="menuOpen"
      :x="menuX"
      :y="menuY"
      :items="menuItems"
      @close="closeMenu"
    />
  </div>
</template>

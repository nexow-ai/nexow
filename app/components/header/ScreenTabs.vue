<script setup lang="ts">
import type { ContextMenuItem } from '@nuxt/ui'
import type { Dashboard } from '~/composables/useDashboards'

const {
  dashboards,
  activeId,
  setActive,
  addDashboard,
  removeDashboard,
  renameDashboard,
  moveDashboard,
  toggleLock,
  beginGesture,
  endGesture
} = useDashboards()

const { kbdsFor } = useShortcutConfig()
const { t } = useI18n()

// Drag-to-reorder screen tabs. Reordering happens live as the dragged tab
// enters another, so the row rearranges under the pointer.
const draggingId = ref<string | null>(null)

function onDragStart(id: string, e: DragEvent) {
  draggingId.value = id
  beginGesture()
  if (e.dataTransfer) {
    e.dataTransfer.effectAllowed = 'move'
    e.dataTransfer.setData('text/plain', id)
  }
}

function onDragEnter(id: string) {
  if (draggingId.value && draggingId.value !== id) {
    moveDashboard(draggingId.value, id)
  }
}

function onDragEnd() {
  draggingId.value = null
  endGesture()
}

// Closing a screen is destructive, so confirm first — unless it's already empty,
// in which case there's nothing to lose.
const pendingRemove = ref<Dashboard | null>(null)

function requestRemove(d: Dashboard) {
  if (d.widgets.length) pendingRemove.value = d
  else removeDashboard(d.id)
}

function confirmRemove() {
  if (pendingRemove.value) removeDashboard(pendingRemove.value.id)
}

// Right-click menu for a screen tab.
function tabMenu(d: Dashboard): ContextMenuItem[][] {
  return [
    [
      {
        label: d.locked ? t('screens.unlock') : t('screens.lock'),
        icon: d.locked ? 'i-lucide-lock-open' : 'i-lucide-lock',
        kbds: kbdsFor('toggle-lock'),
        onSelect: () => toggleLock(d.id)
      }
    ]
  ]
}

const {
  openKey: tabOpenKey,
  x: tabMenuX,
  y: tabMenuY,
  show: showTabMenu,
  close: closeTabMenu
} = useOverlayContextMenu()

const openTabId = computed(() => {
  const key = tabOpenKey.value
  return key?.startsWith('tab:') ? key.slice(4) : null
})

const tabMenuOpen = computed(() => openTabId.value !== null)

const tabMenuItems = computed<ContextMenuItem[][]>(() => {
  const id = openTabId.value
  if (!id) return []
  const d = dashboards.value.find((x) => x.id === id)
  return d ? tabMenu(d) : []
})

function onTabContextMenu(e: MouseEvent, d: Dashboard) {
  showTabMenu(`tab:${d.id}`, e.clientX, e.clientY)
}
</script>

<template>
  <nav class="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto">
    <div
      v-for="d in dashboards"
      :key="d.id"
      draggable="true"
      class="group flex shrink-0 items-center gap-0.5 rounded-lg border px-1 pl-2.5 text-sm transition-colors"
      :class="[
        d.id === activeId
          ? 'border-primary/50 bg-primary/10 text-highlighted'
          : 'border-transparent text-muted hover:bg-elevated hover:text-default',
        draggingId === d.id ? 'opacity-50' : '',
        'cursor-grab active:cursor-grabbing'
      ]"
      @contextmenu.prevent.stop="onTabContextMenu($event, d)"
      @dragstart="onDragStart(d.id, $event)"
      @dragenter.prevent="onDragEnter(d.id)"
      @dragover.prevent
      @dragend="onDragEnd"
    >
        <div class="cursor-pointer py-0.5" @click="setActive(d.id)">
          <UiEditableLabel
            :model-value="d.name"
            :editable="!d.locked"
            label-class="text-xs font-medium text-highlighted"
            input-class="w-24 bg-transparent py-1 text-xs outline-none"
            @update:model-value="renameDashboard(d.id, $event)"
          />
        </div>

        <!-- Trailing control: lock (while locked, click to unlock) or close,
             hover-revealed and animated with the icon-pop swap. -->
        <span class="opacity-0 transition-opacity group-hover:opacity-100">
          <UiLockCloseButton
            :locked="d.locked"
            :closable="dashboards.length > 1"
            :close-label="$t('screens.remove', { name: d.name })"
            :unlock-label="$t('screens.unlockNamed', { name: d.name })"
            @unlock="toggleLock(d.id)"
            @close="requestRemove(d)"
          />
        </span>
    </div>

    <UiWidgetContextMenu
      :open="tabMenuOpen"
      :x="tabMenuX"
      :y="tabMenuY"
      :items="tabMenuItems"
      @close="closeTabMenu"
    />

    <UTooltip :text="$t('screens.addScreen')" :kbds="kbdsFor('add-screen')">
      <UButton
        icon="i-lucide-plus"
        color="neutral"
        variant="ghost"
        size="xs"
        square
        class="shrink-0"
        :aria-label="$t('screens.addScreen')"
        @click="addDashboard()"
      />
    </UTooltip>

    <!-- Confirm before closing a screen that still holds widgets. -->
    <UiConfirmModal
      :open="!!pendingRemove"
      :title="$t('screens.closeTitle')"
      :description="pendingRemove
        ? $t('screens.closeDescription', { name: pendingRemove.name, count: pendingRemove.widgets.length })
        : ''"
      :confirm-label="$t('screens.closeConfirm')"
      @update:open="(v) => { if (!v) pendingRemove = null }"
      @confirm="confirmRemove"
    />
  </nav>
</template>

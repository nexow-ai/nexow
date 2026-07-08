<script setup lang="ts">
import type { ContextMenuItem } from '@nuxt/ui'
import type { Dashboard } from '~/composables/widgets/useDashboards'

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

// Responsive overflow: the composable decides which tabs fit; the hidden mirror
// below feeds it each tab's natural width. lock()/unlock() freeze that decision
// while a drag / rename / overflow popover is in flight so tabs don't reshuffle.
const { tabLayout, reportChromeEls, reportTabWidths, lock, unlock } = useHeaderResponsive()

const visibleDashboards = computed(() => {
  const visible = new Set(tabLayout.value.visibleIds)
  const known = new Set([...tabLayout.value.visibleIds, ...tabLayout.value.overflowIds])
  // While the layout is frozen by an interaction lock, a just-added screen can be
  // in neither set — show it in the strip rather than nowhere, until the plan
  // reflows on unlock (which guarantees the active tab visible).
  return dashboards.value.filter(d => visible.has(d.id) || !known.has(d.id))
})
const overflowDashboards = computed(() => {
  const set = new Set(tabLayout.value.overflowIds)
  return dashboards.value.filter(d => set.has(d.id))
})

// Drag-to-reorder screen tabs. Reordering happens live as the dragged tab
// enters another, so the row rearranges under the pointer.
const draggingId = ref<string | null>(null)

function onDragStart(id: string, e: DragEvent) {
  draggingId.value = id
  beginGesture()
  lock()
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
  unlock()
}

// A rename freezes the layout too (fixed-width input, but the swap from label to
// input can still change the row), released on commit/cancel.
function onEditing(editing: boolean) {
  editing ? lock() : unlock()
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
    ],
    [
      {
        label: t('screens.remove', { name: d.name }),
        icon: 'i-lucide-trash-2',
        color: 'error',
        // The last remaining screen can't be removed.
        disabled: dashboards.value.length <= 1,
        onSelect: () => requestRemove(d)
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

// "+N" overflow popover — freezes the layout while open (so widening the window
// can't dissolve the chip under the pointer).
const overflowOpen = ref(false)
watch(overflowOpen, open => (open ? lock() : unlock()))

function activateOverflow(d: Dashboard) {
  setActive(d.id)
  overflowOpen.value = false
}

// --- Width measurement -----------------------------------------------------
// The nav is reported so the composable can measure the surrounding chrome; the
// hidden mirror renders every tab at its natural width so overflowed tabs (absent
// from the live row) still have a known width.
const navEl = ref<HTMLElement | null>(null)
const mirrorEl = ref<HTMLElement | null>(null)

function measureTabs() {
  const el = mirrorEl.value
  if (!el) return
  const map = new Map<string, number>()
  for (const child of Array.from(el.children) as HTMLElement[]) {
    const id = child.dataset.id
    if (id) map.set(id, Math.ceil(child.getBoundingClientRect().width))
  }
  reportTabWidths(map)
}

onMounted(() => {
  reportChromeEls({ tabsNav: navEl.value })
  measureTabs()
  if (import.meta.client && 'fonts' in document) {
    document.fonts.ready.then(measureTabs).catch(() => {})
  }
})

// Re-measure when a screen is added/removed or renamed (deep watch catches names).
watch(dashboards, () => nextTick(measureTabs), { deep: true })

onBeforeUnmount(() => { if (overflowOpen.value) unlock() })
</script>

<template>
  <nav ref="navEl" class="relative flex min-w-0 flex-1 items-center gap-1 overflow-hidden transition-[opacity] duration-200 ease-out">
    <div
      v-for="d in visibleDashboards"
      :key="d.id"
      draggable="true"
      class="flex h-7 min-w-0 shrink items-center rounded-lg border px-2.5 text-sm transition-[opacity,transform,width] duration-200 ease-out"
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
      <div class="min-w-0 cursor-pointer" @click="setActive(d.id)">
        <UiEditableLabel
          :model-value="d.name"
          :editable="!d.locked"
          label-class="block truncate text-xs font-medium text-highlighted"
          input-class="w-24 bg-transparent text-xs outline-none"
          @update:model-value="renameDashboard(d.id, $event)"
          @update:editing="onEditing"
        />
      </div>
    </div>

    <!-- "+N" overflow: the screens with no room, behind a popover. -->
    <UPopover
      v-if="tabLayout.showOverflow"
      v-model:open="overflowOpen"
      :content="{ side: 'bottom', align: 'start' }"
    >
      <UButton
        :label="`+${overflowDashboards.length}`"
        color="neutral"
        variant="ghost"
        size="xs"
        class="shrink-0"
        :class="overflowOpen ? 'bg-elevated' : ''"
        :aria-label="t('screens.moreScreens', { count: overflowDashboards.length })"
        :title="t('screens.moreScreens', { count: overflowDashboards.length })"
      />

      <template #content>
        <div class="flex max-h-80 w-52 flex-col overflow-y-auto p-1">
          <button
            v-for="d in overflowDashboards"
            :key="d.id"
            type="button"
            class="flex items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm transition-colors"
            :class="d.id === activeId ? 'bg-elevated text-highlighted' : 'text-default hover:bg-elevated'"
            @click="activateOverflow(d)"
            @contextmenu.prevent.stop="onTabContextMenu($event, d)"
          >
            <UIcon v-if="d.locked" name="i-lucide-lock" class="size-3.5 shrink-0 text-muted" />
            <span class="flex-1 truncate">{{ d.name }}</span>
          </button>
        </div>
      </template>
    </UPopover>

    <UiContextMenu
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

    <!-- Hidden mirror: every tab at natural width, measured to feed the fit. -->
    <div
      ref="mirrorEl"
      aria-hidden="true"
      class="pointer-events-none invisible absolute left-0 top-0 flex items-center gap-1 whitespace-nowrap"
    >
      <div
        v-for="d in dashboards"
        :key="d.id"
        :data-id="d.id"
        class="flex shrink-0 items-center rounded-lg border px-2.5 text-sm"
      >
        <div class="py-0.5">
          <span class="text-xs font-medium">{{ d.name }}</span>
        </div>
      </div>
    </div>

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

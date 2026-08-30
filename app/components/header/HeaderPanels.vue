<script setup lang="ts">
// The header's sidebar panel toggles (Widgets / Bots / Agents / Copilot / …),
// moved out of HeaderBar. At the second collapse stage (sidebarCollapsed)
// the visible buttons merge into a single trigger + popover; the trigger is an
// animated hamburger that morphs to an X while the popover is open. Each button
// can be hidden/shown from the strip's right-click menu (all shown by default)
// and dragged left/right into any order the user likes.
// Selecting a panel from the popover toggles it and closes the popover (a panel
// toggle resizes the app column, header included, unless overlay mode floats the
// panels over the canvas instead).
import type { ContextMenuItem } from '@nuxt/ui'
import { AGENTS_ICON } from '~/composables/ui-chrome/useAgentsPanel'
import { COMMUNITY_ICON } from '~/composables/ui-chrome/useCommunity'
import { COPILOT_ICON } from '~/composables/ui-chrome/useCopilotPanel'

const { connectionsOpen } = useConnectionsPanel()
const { libraryOpen } = useWidgetLibrary()
// Pulses the Library toggle when a widget's thumbnail lands in it (ghost fly / a
// re-generated preview while the panel is closed).
const { landing: libraryLanding } = useWidgetFly()
const { botsOpen } = useBotsPanel()
const { themesOpen } = useThemesPanel()
const { agentsOpen } = useAgentsPanel()
const { copilotOpen } = useCopilotPanel()
const { accountOpen } = useAccount()
const auth = useAuth()
const accounts = useAccounts()
const { communityOpen } = useCommunity()
const { marketplaceOpen } = useMarketplacePanel()
const { settingsOpen } = useSettings()
const { kbdsFor } = useShortcutConfig()
const { t } = useI18n({ useScope: 'global' })

const { isVisible, toggle, orderedPanels, visiblePanels, customOrder, movePanel, resetOrder } = usePanels()
const { behaviorItems } = usePanelBehaviorMenuItems()
const { sidebarCollapsed, reportChromeEls, lock, unlock } = useHeaderResponsive()
const showPanelLabels = usePersistedBooleanState('nexow-panel-button-labels', false)

interface PanelDesc {
  id: string
  icon: string
  label: string
  kbds: string[]
  isOpen: () => boolean
  toggle: () => void
}

function panelButton(id: string): PanelDesc | null {
  switch (id) {
    case 'connectors':
      return {
        id,
        icon: 'i-lucide-plug',
        label: t('header.connectors'),
        kbds: kbdsFor('toggle-connectors'),
        isOpen: () => connectionsOpen.value,
        toggle: () => { connectionsOpen.value = !connectionsOpen.value }
      }
    case 'library':
      return {
        id,
        icon: 'i-lucide-box',
        label: t('header.library'),
        kbds: kbdsFor('toggle-library'),
        isOpen: () => libraryOpen.value,
        toggle: () => { libraryOpen.value = !libraryOpen.value }
      }
    case 'bots':
      return {
        id,
        icon: 'i-lucide-bot',
        label: t('header.bots'),
        kbds: kbdsFor('toggle-bots'),
        isOpen: () => botsOpen.value,
        toggle: () => { botsOpen.value = !botsOpen.value }
      }
    case 'themes':
      return {
        id,
        icon: 'i-lucide-swatch-book',
        label: t('header.themes'),
        kbds: kbdsFor('toggle-themes'),
        isOpen: () => themesOpen.value,
        toggle: () => { themesOpen.value = !themesOpen.value }
      }
    case 'agents':
      return {
        id,
        icon: AGENTS_ICON,
        label: t('header.agents'),
        kbds: kbdsFor('toggle-agents'),
        isOpen: () => agentsOpen.value,
        toggle: () => { agentsOpen.value = !agentsOpen.value }
      }
    case 'copilot':
      return {
        id,
        icon: COPILOT_ICON,
        label: t('header.copilot'),
        kbds: kbdsFor('toggle-copilot'),
        isOpen: () => copilotOpen.value,
        toggle: () => { copilotOpen.value = !copilotOpen.value }
      }
    case 'account':
      return {
        id,
        icon: 'i-lucide-circle-user',
        label: t('header.account'),
        kbds: kbdsFor('toggle-account'),
        isOpen: () => accountOpen.value,
        toggle: () => { accountOpen.value = !accountOpen.value }
      }
    case 'community':
      return {
        id,
        icon: COMMUNITY_ICON,
        label: t('header.community'),
        kbds: kbdsFor('toggle-community'),
        isOpen: () => communityOpen.value,
        toggle: () => { communityOpen.value = !communityOpen.value }
      }
    case 'marketplace':
      return {
        id,
        icon: 'i-lucide-store',
        label: t('header.marketplace'),
        kbds: kbdsFor('toggle-marketplace'),
        isOpen: () => marketplaceOpen.value,
        toggle: () => { marketplaceOpen.value = !marketplaceOpen.value }
      }
    case 'settings':
      return {
        id,
        icon: 'i-lucide-settings',
        label: t('header.settings'),
        kbds: kbdsFor('toggle-settings'),
        isOpen: () => settingsOpen.value,
        toggle: () => { settingsOpen.value = !settingsOpen.value }
      }
  }
  return null
}

const panels = computed(() =>
  visiblePanels.value
    .map(a => panelButton(a.id))
    .filter((p): p is PanelDesc => p !== null)
)

type StripItem =
  | { kind: 'panel', panel: PanelDesc }
  | { kind: 'divider', key: string }

/** Strip indices that open a new group — a divider is drawn before each. `!==`,
 *  not `>`: a dragged strip can put a later group before an earlier one, and the
 *  divider still belongs wherever the group changes. */
function groupBreaks(list: PanelDesc[]): number[] {
  const breaks: number[] = []
  let prevGroup = -1
  list.forEach((p, i) => {
    const group = panelGroupIndex(p.id)
    if (prevGroup >= 0 && group !== prevGroup) breaks.push(i)
    prevGroup = group
  })
  return breaks
}

// Frozen for the length of a drag (see below): a button crossing a group line
// adds or drops a divider, and the strip — right-aligned in the header — would
// jump sideways out from under the pointer mid-gesture. Held still, the dividers
// read as fixed lanes the buttons flow past, and settle on the drop.
const dragBreaks = ref<number[] | null>(null)

/** Inline strip: panel toggles interleaved with group dividers. */
const stripItems = computed(() => {
  const breaks = new Set(dragBreaks.value ?? groupBreaks(panels.value))
  const items: StripItem[] = []
  panels.value.forEach((panel, i) => {
    if (breaks.has(i)) items.push({ kind: 'divider', key: `div-${i}` })
    items.push({ kind: 'panel', panel })
  })
  return items
})

// Every panel toggle, including hidden ones — used by the empty-state popover.
const allPanels = computed(() =>
  orderedPanels.value
    .map(a => panelButton(a.id))
    .filter((p): p is PanelDesc => p !== null)
)

const panelsEmpty = computed(() => panels.value.length === 0)

const anyOpen = computed(() => panels.value.some(p => p.isOpen()))

// Merge into a single popover only when collapsed AND ≥2 buttons (a 1-item popover
// would save no width). 0/1 buttons keep their inline look.
const merged = computed(() => sidebarCollapsed.value && panels.value.length >= 2)

// Right-click menu: a checkbox per button that hides or shows it.
const {
  open: panelsMenuOpen,
  x: panelsMenuX,
  y: panelsMenuY,
  show: showPanelsMenu,
  close: closePanelsMenu
} = useScopedOverlayContextMenu('header-panels')

const panelsMenuItems = computed<ContextMenuItem[][]>(() => [
  [
    {
      label: t('header.panelButtons.showLabels'),
      icon: 'i-lucide-text',
      type: 'checkbox' as const,
      checked: showPanelLabels.value,
      onSelect: () => { showPanelLabels.value = !showPanelLabels.value }
    },
    // Only worth offering once a drag has moved something.
    ...(customOrder.value
      ? [{
          label: t('header.panelButtons.resetOrder'),
          icon: 'i-lucide-rotate-ccw',
          onSelect: () => resetOrder()
        }]
      : [])
  ],
  orderedPanels.value.map(a => ({
    label: t(`header.${a.labelKey}`),
    icon: a.icon,
    type: 'checkbox' as const,
    checked: isVisible(a.id),
    onSelect: () => toggle(a.id)
  })),
  behaviorItems.value
])

function onPanelsContextMenu(e: MouseEvent) {
  showPanelsMenu(e.clientX, e.clientY)
}

// Popover open state drives the interaction lock so a resize can't un-merge the
// anchor while its popover is open.
const popoverOpen = ref(false)
const accountSwitchOpen = ref(false)
watch(popoverOpen, (open) => { open ? lock() : unlock() })
watch(accountSwitchOpen, (open) => { open ? lock() : unlock() })

function selectPanel(p: PanelDesc) {
  p.toggle()
  popoverOpen.value = false
}

// Report the group root so the composable can measure its natural (expanded) width
// for the staged collapse decision.
const rootEl = ref<HTMLElement | null>(null)
onMounted(() => reportChromeEls({ sidebar: rootEl.value }))

// ---- Drag-to-reorder ------------------------------------------------------
// Pointer events rather than HTML5 drag-and-drop: every toggle is a <button>,
// and Firefox refuses to start a native drag from inside a form control. The
// strip reorders live as the pointer crosses a neighbour's midpoint, so the
// buttons rearrange under the pointer the way the screen tabs do.
const DRAG_THRESHOLD = 4
const draggingId = ref<string | null>(null)
// True for the one click a drop fires, so a reorder never also toggles a panel.
let dragMoved = false
let pressId: string | null = null
let pressPointerId = -1
let pressX = 0
let pressY = 0

function onPanelPointerDown(e: PointerEvent, id: string) {
  if (e.button !== 0) return
  pressId = id
  pressPointerId = e.pointerId
  pressX = e.clientX
  pressY = e.clientY
  dragMoved = false
  window.addEventListener('pointermove', onPanelPointerMove)
  window.addEventListener('pointerup', endPanelDrag)
  window.addEventListener('pointercancel', endPanelDrag)
}

/** The toggle under `x` with its box. Re-queried every move: a live reorder
 *  moves the buttons, so cached rects would be a frame stale. */
function toggleAt(x: number): { id: string, rect: DOMRect } | null {
  const root = rootEl.value
  if (!root) return null
  for (const el of root.querySelectorAll<HTMLElement>('[data-panel-toggle]')) {
    const id = el.dataset.panelToggle
    if (!id) continue
    const rect = el.getBoundingClientRect()
    if (x >= rect.left && x <= rect.right) return { id, rect }
  }
  return null
}

function onPanelPointerMove(e: PointerEvent) {
  if (!pressId || e.pointerId !== pressPointerId) return

  if (!draggingId.value) {
    if (Math.abs(e.clientX - pressX) < DRAG_THRESHOLD && Math.abs(e.clientY - pressY) < DRAG_THRESHOLD) return
    draggingId.value = pressId
    dragMoved = true
    dragBreaks.value = groupBreaks(panels.value)
    // A hover popover opening under the pointer would swallow the rest of the drag.
    accountSwitchOpen.value = false
    // Hold the collapse stage: a re-measure mid-drag could merge the strip away.
    lock()
  }

  const over = toggleAt(e.clientX)
  if (!over || over.id === draggingId.value) return

  const ids = panels.value.map(p => p.id)
  const from = ids.indexOf(draggingId.value)
  const to = ids.indexOf(over.id)
  if (from < 0 || to < 0) return

  // Past the neighbour's midpoint only, or the two swap back and forth while the
  // pointer sits still between them.
  const mid = over.rect.left + over.rect.width / 2
  if (to > from ? e.clientX > mid : e.clientX < mid) movePanel(draggingId.value, over.id)
}

function endPanelDrag() {
  window.removeEventListener('pointermove', onPanelPointerMove)
  window.removeEventListener('pointerup', endPanelDrag)
  window.removeEventListener('pointercancel', endPanelDrag)
  pressId = null
  pressPointerId = -1
  dragBreaks.value = null
  if (draggingId.value) {
    draggingId.value = null
    unlock()
  }
}

/** Opening a panel is the click's job — except for the click that ends a drag,
 *  which is the drop. */
function onPanelClick(p: PanelDesc) {
  if (dragMoved) {
    dragMoved = false
    return
  }
  p.toggle()
}

onBeforeUnmount(() => {
  endPanelDrag()
  if (popoverOpen.value) unlock()
  if (accountSwitchOpen.value) unlock()
})
</script>

<template>
  <!-- `items-center` keeps panel toggles vertically centred in the header, like the toolbar. -->
  <div
    ref="rootEl"
    class="flex h-full shrink-0 items-center self-stretch transition-[width,opacity,padding] duration-200 ease-out"
    :class="[panelsEmpty ? '' : 'px-1.5', draggingId ? 'panels-dragging select-none' : '']"
    @contextmenu.capture.prevent.stop="onPanelsContextMenu"
  >
    <!-- Merged: one trigger (hamburger ↔ X with the popover) + panel list. -->
    <UPopover v-if="merged" v-model:open="popoverOpen" :content="{ side: 'bottom', align: 'end' }">
      <div
        class="chrome-tab-panel"
        data-panel-toggle="panels"
        :class="[anyOpen ? 'chrome-tab-panel--active' : '', libraryLanding ? 'panel-toggle-pulse' : '']"
      >
        <UButton
          color="neutral"
          variant="ghost"
          size="xs"
          square
          :aria-label="$t('header.panels')"
          :aria-expanded="popoverOpen"
          :class="popoverOpen && !anyOpen ? 'bg-elevated' : ''"
        >
          <svg
            class="panels-menu-icon size-4"
            :class="{ 'is-open': popoverOpen }"
            viewBox="0 0 16 16"
            aria-hidden="true"
          >
            <rect class="panels-menu-icon__line panels-menu-icon__top" x="2.5" y="3.5" width="11" height="1.5" rx="0.75" />
            <rect class="panels-menu-icon__line panels-menu-icon__mid" x="2.5" y="7.25" width="11" height="1.5" rx="0.75" />
            <rect class="panels-menu-icon__line panels-menu-icon__bot" x="2.5" y="11" width="11" height="1.5" rx="0.75" />
          </svg>
        </UButton>
      </div>

      <template #content>
        <div class="flex w-52 flex-col p-1">
          <button
            v-for="p in panels"
            :key="p.id"
            type="button"
            class="flex items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm transition-colors"
            :class="p.isOpen()
              ? 'border border-primary/50 bg-elevated text-highlighted'
              : 'border border-transparent text-default hover:bg-elevated'"
            @click="selectPanel(p)"
          >
            <UIcon :name="p.icon" class="size-4 shrink-0" />
            <span class="flex-1 truncate">{{ p.label }}</span>
            <span v-if="p.kbds.length" class="flex shrink-0 items-center gap-0.5">
              <UKbd v-for="(key, ki) in p.kbds" :key="ki" :value="key" size="sm" />
            </span>
          </button>
        </div>
      </template>
    </UPopover>

    <!-- Inline: the visible panel toggles, grouped by vertical dividers. -->
    <template v-else-if="panels.length">
      <template v-for="item in stripItems" :key="item.kind === 'panel' ? item.panel.id : item.key">
        <div
          v-if="item.kind === 'divider'"
          class="mx-1 h-6 w-px shrink-0 bg-border"
          aria-hidden="true"
        />

        <template v-else>
          <UPopover
            v-if="item.panel.id === 'account' && auth.isAuthenticated.value && accounts.hasOtherAccounts.value"
            v-model:open="accountSwitchOpen"
            mode="hover"
            enable-touch
            :open-delay="200"
            :close-delay="200"
            :content="{ side: 'bottom', align: 'end' }"
          >
            <div
              class="chrome-tab-panel"
              :data-panel-toggle="item.panel.id"
              :class="[
                item.panel.isOpen() ? 'chrome-tab-panel--active' : '',
                showPanelLabels ? 'chrome-tab-panel--labeled' : '',
                draggingId === item.panel.id ? 'chrome-tab-panel--dragging' : ''
              ]"
              @pointerdown="onPanelPointerDown($event, item.panel.id)"
            >
              <button
                v-if="showPanelLabels"
                type="button"
                class="panel-labeled-button"
                :aria-label="item.panel.label"
                :class="accountSwitchOpen && !item.panel.isOpen() ? 'bg-elevated' : ''"
                @click="onPanelClick(item.panel)"
              >
                <UIcon :name="item.panel.icon" class="size-3 shrink-0" />
                <span class="panel-button-label">{{ item.panel.label }}</span>
              </button>
              <UButton
                v-else
                :icon="item.panel.icon"
                color="neutral"
                variant="ghost"
                size="xs"
                square
                :aria-label="item.panel.label"
                :class="accountSwitchOpen && !item.panel.isOpen() ? 'bg-elevated' : ''"
                @click="onPanelClick(item.panel)"
              />
            </div>
            <template #content>
              <div class="w-56 p-2">
                <AccountSwitcher />
              </div>
            </template>
          </UPopover>

          <!-- Tooltips stay shut mid-drag: the pointer sweeps every neighbour. -->
          <UTooltip v-else :text="item.panel.label" :kbds="item.panel.kbds" :disabled="draggingId !== null">
            <div
              class="chrome-tab-panel"
              :data-panel-toggle="item.panel.id"
              :class="[
                item.panel.isOpen() ? 'chrome-tab-panel--active' : '',
                item.panel.id === 'library' && libraryLanding ? 'panel-toggle-pulse' : '',
                showPanelLabels ? 'chrome-tab-panel--labeled' : '',
                draggingId === item.panel.id ? 'chrome-tab-panel--dragging' : ''
              ]"
              @pointerdown="onPanelPointerDown($event, item.panel.id)"
            >
              <UButton
                v-if="!showPanelLabels"
                :icon="item.panel.icon"
                color="neutral"
                variant="ghost"
                size="xs"
                square
                :aria-label="item.panel.label"
                @click="onPanelClick(item.panel)"
              />
              <button
                v-else
                type="button"
                class="panel-labeled-button"
                :aria-label="item.panel.label"
                @click="onPanelClick(item.panel)"
              >
                <UIcon :name="item.panel.icon" class="size-3 shrink-0" />
                <span class="panel-button-label">{{ item.panel.label }}</span>
              </button>
            </div>
          </UTooltip>
        </template>
      </template>
    </template>

    <!-- Every button hidden: popover lists all panels (click), right-click toggles
         visibility via the root handler above. -->
    <UPopover v-else v-model:open="popoverOpen" :content="{ side: 'bottom', align: 'end' }">
      <UButton
        icon="i-lucide-panel-right"
        color="neutral"
        variant="ghost"
        size="xs"
        square
        class="opacity-40"
        :aria-label="$t('header.panelButtons.empty')"
        :class="popoverOpen ? 'bg-elevated ring-1 ring-inset ring-primary/50' : ''"
      />

      <template #content>
        <div class="flex w-52 flex-col p-1">
          <button
            v-for="p in allPanels"
            :key="p.id"
            type="button"
            class="flex items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm transition-colors"
            :class="p.isOpen()
              ? 'border border-primary/50 bg-elevated text-highlighted'
              : 'border border-transparent text-default hover:bg-elevated'"
            @click="selectPanel(p)"
          >
            <UIcon :name="p.icon" class="size-4 shrink-0" />
            <span class="flex-1 truncate">{{ p.label }}</span>
            <span v-if="p.kbds.length" class="flex shrink-0 items-center gap-0.5">
              <UKbd v-for="(key, ki) in p.kbds" :key="ki" :value="key" size="sm" />
            </span>
          </button>
        </div>
      </template>
    </UPopover>

    <!-- Panel button show/hide menu -->
    <UiContextMenu
      :open="panelsMenuOpen"
      :x="panelsMenuX"
      :y="panelsMenuY"
      :items="panelsMenuItems"
      @close="closePanelsMenu"
    />
  </div>
</template>

<style scoped>
/* Merged-trigger hamburger → X. Lines share one transform-origin so the X
   lands on the icon centre; mid fades while top/bot rotate into place. */
.panels-menu-icon__line {
  fill: currentColor;
  transition:
    transform 220ms cubic-bezier(0.22, 1, 0.36, 1),
    opacity 160ms ease;
  transform-box: fill-box;
  transform-origin: center;
}

.panels-menu-icon.is-open .panels-menu-icon__top {
  transform: translateY(3.75px) rotate(45deg);
}

.panels-menu-icon.is-open .panels-menu-icon__mid {
  opacity: 0;
  transform: scaleX(0);
}

.panels-menu-icon.is-open .panels-menu-icon__bot {
  transform: translateY(-3.75px) rotate(-45deg);
}

/* Pulse the Library toggle when a widget's thumbnail lands in it (ghost fly or a
   re-generated preview while the panel is closed), so the update is noticeable.
   The radius comes from the tab it pulses on, so the halo follows its shape. */
.panel-toggle-pulse {
  animation: panel-toggle-pulse 1.3s ease-out 2;
}

.chrome-tab-panel--active :deep(button) {
  color: var(--ui-primary);
}

/* The button being dragged ghosts in place while its neighbours slide past it. */
.chrome-tab-panel--dragging {
  opacity: 0.45;
}

/* Grabbing hand over the whole strip for the length of the drag — the inner
   ghost buttons carry their own cursor, so they need overriding too. */
.panels-dragging,
.panels-dragging :deep(button) {
  cursor: grabbing;
}

.chrome-tab-panel--labeled {
  align-self: stretch;
  align-items: stretch;
  padding-inline: 1px;
}

.panel-labeled-button {
  display: flex;
  min-width: 2.65rem;
  max-width: 3.75rem;
  height: 100%;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 1px;
  border-radius: var(--nexow-chrome-radius) var(--nexow-chrome-radius) 0 0;
  padding: 2px 4px 1px;
  color: var(--ui-text-muted);
  line-height: 1;
  outline: none;
  transition: color 120ms ease, background-color 120ms ease;
}

.panel-labeled-button:hover,
.panel-labeled-button:focus-visible {
  color: var(--ui-text-highlighted);
}

.panel-button-label {
  max-width: 100%;
  overflow: hidden;
  font-size: 8px;
  font-weight: 500;
  line-height: 1;
  text-align: center;
  text-overflow: ellipsis;
  white-space: nowrap;
}

@keyframes panel-toggle-pulse {
  0% {
    box-shadow: 0 0 0 0 color-mix(in oklch, var(--ui-primary) 60%, transparent);
  }
  70% {
    box-shadow: 0 0 0 6px color-mix(in oklch, var(--ui-primary) 0%, transparent);
  }
  100% {
    box-shadow: 0 0 0 0 color-mix(in oklch, var(--ui-primary) 0%, transparent);
  }
}

@media (prefers-reduced-motion: reduce) {
  .panel-toggle-pulse {
    animation: none;
  }

  .panels-menu-icon__line {
    transition: none;
  }
}
</style>

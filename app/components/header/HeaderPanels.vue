<script setup lang="ts">
// The header's sidebar panel toggles (Widgets / Copilot / …),
// moved out of HeaderBar. At the LAST collapse stage (sidebarCollapsed) the visible
// buttons merge into a single trigger + popover; the trigger is an animated
// hamburger that morphs to an X while the popover is open. That stage is deliberately
// the final one useHeaderResponsive reaches — the screen tabs drop their titles and
// overflow, and the wordmark shrinks to the mark, before a single one-tap toggle is
// hidden behind a click. Each button can be hidden/shown from the strip's right-click
// menu (all shown by default) and dragged left/right into any order the user likes.
// Selecting a panel from the popover toggles it and closes the popover (a panel
// toggle resizes the app column, header included, unless overlay mode floats the
// panels over the canvas instead).
import type { ContextMenuItem } from '@nuxt/ui'
import { COMMUNITY_ICON } from '~/composables/ui-chrome/useCommunity'
import { COPILOT_ICON } from '~/composables/ui-chrome/useCopilotPanel'
import { preloadPanelChunk } from '~/composables/ui-chrome/panelChunks'

// `vertical` = the column at the bottom of the workspace sidebar (see
// usePanelButtonsPlacement) instead of the strip at the header's right end. Same buttons,
// same visibility/order prefs and menu; it never merges into a popover, never prints
// labels (the rail is one icon wide), and reorders along Y.
const props = defineProps<{ vertical?: boolean }>()

const { connectionsOpen } = useConnectionsPanel()
const { libraryOpen } = useWidgetLibrary()
// Pulses the Library toggle when a widget's thumbnail lands in it (ghost fly / a
// re-generated preview while the panel is closed).
const { landing: libraryLanding } = useWidgetFly()
const { copilotOpen } = useCopilotPanel()
const { accountOpen } = useAccount()
const { communityOpen } = useCommunity()
const { marketplaceOpen } = useMarketplacePanel()
const { settingsOpen } = useSettings()
const { kbdsFor } = useShortcutConfig()
const { t } = useI18n({ useScope: 'global' })

const { isVisible, toggle, orderedPanels, visiblePanels, customOrder, movePanel, isPinned, resetOrder } = usePanels()
// The Account toggle wears the signed-in account's picture instead of its icon —
// the avatar IS the "which account am I" readout, so it belongs on the button
// that opens that account. Signed out, the generic icon stays.
const auth = useAuth()
const accountAvatar = computed(() => (auth.isAuthenticated.value ? (auth.profile.value?.avatar_url ?? '') : null))
const accountAvatarAlt = computed(() =>
  auth.profile.value?.display_name
  || auth.profile.value?.username
  || t('header.account')
)
const { defFor: customPanelDef, openRefFor: customPanelOpenRef } = useCustomPanels()
const { behaviorItems } = usePanelBehaviorMenuItems()
const { sidebarCollapsed, reportChromeEls, lock, unlock } = useHeaderResponsive()
const labelsPref = usePersistedBooleanState('nexow-panel-button-labels', false)
const showPanelLabels = computed({
  get: () => !props.vertical && labelsPref.value,
  set: (v: boolean) => { labelsPref.value = v }
})
const { inSidebar, canUseSidebar, moveToSidebar, moveToHeader } = usePanelButtonsPlacement()

interface PanelDesc {
  id: string
  icon: string
  label: string
  kbds: string[]
  isOpen: () => boolean
  toggle: () => void
  /** Drawn in place of `icon` when set: the signed-in account's picture ('' = no
   *  picture yet → initials from `avatarAlt`). null/undefined = use the icon. */
  avatar?: string | null
  avatarAlt?: string
  /** Custom (widget) panels only: take the panel off the strip. Absent on the
   *  built-in panels, which can be hidden but never removed. */
  remove?: () => void
  removeLabel?: string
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
        toggle: () => { accountOpen.value = !accountOpen.value },
        avatar: accountAvatar.value,
        avatarAlt: accountAvatarAlt.value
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
  // User-created custom panels: the label is the user's own title (no i18n key
  // can know it) and there is no shortcut — combos are a finite resource.
  const custom = customPanelDef(id)
  if (custom) {
    const openRef = customPanelOpenRef(custom.id)
    return {
      id,
      icon: custom.icon,
      label: custom.title,
      kbds: [],
      isOpen: () => openRef.value,
      toggle: () => { openRef.value = !openRef.value },
      remove: () => removeCustomPanel(custom.id),
      removeLabel: t('widget.toPanel.removePanel', { title: custom.title })
    }
  }
  return null
}

/** Take a custom panel off the strip and out of these lists. `removePanel` closes
 *  it first and only flags the record: the forked widget, its history and the
 *  canvas original are untouched, and the right-click menu offers it back
 *  ("Restore panel: …"). Reversible, hence no confirmation. */
function removeCustomPanel(id: string) {
  void customPanelCatalog.removePanel(id)
}

const panels = computed(() =>
  visiblePanels.value
    .map(a => panelButton(a.id))
    .filter((p): p is PanelDesc => p !== null)
)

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
const merged = computed(() => !props.vertical && sidebarCollapsed.value && panels.value.length >= 2)

// Right-click menu: a checkbox per button that hides or shows it.
const {
  open: panelsMenuOpen,
  x: panelsMenuX,
  y: panelsMenuY,
  show: showPanelsMenu,
  close: closePanelsMenu
} = useScopedOverlayContextMenu('header-panels')

const customPanelCatalog = useCustomPanels()
const panelWorkspaces = useDashboards().workspaces
function hiddenPanelTitle(id: string) {
  return customPanelCatalog.removedPanels.value.find(p => p.sourceWidgetId === id)?.title
    ?? panelWorkspaces.value.flatMap(ws => ws.dashboards).flatMap(d => d.widgets).find(w => w.id === id)?.title
    ?? 'Widget'
}
const panelsMenuItems = computed<ContextMenuItem[][]>(() => [
  [
    // Offered only when the move would show: with the rail closed or auto-hiding the
    // buttons stay in the header whatever the pref says.
    ...(props.vertical
      ? [{
          label: t('header.panelButtons.moveToHeader'),
          icon: 'i-lucide-panel-top',
          onSelect: () => moveToHeader()
        }]
      : canUseSidebar.value
        ? [{
            label: t('header.panelButtons.moveToSidebar'),
            icon: 'i-lucide-panel-left',
            onSelect: () => moveToSidebar()
          }]
        : []),
    ...(props.vertical
      ? []
      : [{
          label: t('header.panelButtons.showLabels'),
          icon: 'i-lucide-text',
          type: 'checkbox' as const,
          checked: showPanelLabels.value,
          onSelect: () => { showPanelLabels.value = !showPanelLabels.value }
        }]),
    // Only worth offering once a drag has moved something.
    ...(customOrder.value
      ? [{
          label: t('header.panelButtons.resetOrder'),
          icon: 'i-lucide-rotate-ccw',
          onSelect: () => resetOrder()
        }]
      : [])
  ],
  ...((customPanelCatalog.removedPanels?.value ?? []).length ? [[...customPanelCatalog.removedPanels.value.filter(p => !customPanelCatalog.suggestionHidden(p.sourceWidgetId ?? p.widgetId)).map(p => ({ label: t('widget.toPanel.restorePanel', { title: p.title }), icon: p.icon, onSelect: () => customPanelCatalog.restorePanel(p.id) }))]] : []),
  ...((customPanelCatalog.hiddenSources?.value ?? []).length ? [[...customPanelCatalog.hiddenSources.value.map(id => ({ label: t('widget.toPanel.showSuggestion') + ' · ' + hiddenPanelTitle(id), icon: 'i-lucide-eye', onSelect: () => customPanelCatalog.showSuggestion(id) }))]] : []),
  orderedPanels.value.map(a => ({
    label: a.label ?? t(`header.${a.labelKey}`),
    icon: a.icon,
    type: 'checkbox' as const,
    checked: isVisible(a.id),
    onSelect: () => toggle(a.id),
    // Widget panels only: a cross at the row's right end (see UiContextMenu's rowAction).
    ...(customPanelCatalog.isCustomPanelId(a.id)
      ? {
          rowAction: {
            icon: 'i-lucide-x',
            label: t('widget.toPanel.removePanel', { title: a.label ?? '' }),
            onSelect: () => removeCustomPanel(a.id)
          }
        }
      : {})
  })),
  behaviorItems.value
])

function onPanelsContextMenu(e: MouseEvent) {
  showPanelsMenu(e.clientX, e.clientY)
}

// Popover open state drives the interaction lock so a resize can't un-merge the
// anchor while its popover is open.
const popoverOpen = ref(false)
watch(popoverOpen, (open) => {
  if (open) {
    lock()
    // The list is one tap from opening any of them: fetch their code now (code only —
    // nothing mounts and no data loads until a panel is actually opened).
    for (const p of allPanels.value) preloadPanelChunk(p.id)
  }
  else unlock()
})

// Removing a panel from inside the popover can leave nothing to merge (one button
// left) — the popover then unmounts while still flagged open, and the lock above
// would never be released.
watch(() => merged.value || panelsEmpty.value, (hasPopover) => {
  if (!hasPopover) popoverOpen.value = false
})

function selectPanel(p: PanelDesc) {
  p.toggle()
  popoverOpen.value = false
}

// Report the group root so the composable can measure its natural (expanded) width
// for the staged collapse decision.
const rootEl = ref<HTMLElement | null>(null)
onMounted(() => { if (!props.vertical) reportChromeEls({ sidebar: rootEl.value }) })
// The header strip leaving (its buttons moved to the sidebar) must not leave a detached
// element behind for the collapse math to measure.
onBeforeUnmount(() => { if (!props.vertical) reportChromeEls({ sidebar: null }) })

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
  // The pinned corner button holds its place: no drag, plain click only.
  if (isPinned(id)) return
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
function toggleAt(pos: number): { id: string, rect: DOMRect } | null {
  const root = rootEl.value
  if (!root) return null
  for (const el of root.querySelectorAll<HTMLElement>('[data-panel-toggle]')) {
    const id = el.dataset.panelToggle
    if (!id) continue
    const rect = el.getBoundingClientRect()
    const [lo, hi] = props.vertical ? [rect.top, rect.bottom] : [rect.left, rect.right]
    if (pos >= lo && pos <= hi) return { id, rect }
  }
  return null
}

function onPanelPointerMove(e: PointerEvent) {
  if (!pressId || e.pointerId !== pressPointerId) return

  if (!draggingId.value) {
    if (Math.abs(e.clientX - pressX) < DRAG_THRESHOLD && Math.abs(e.clientY - pressY) < DRAG_THRESHOLD) return
    draggingId.value = pressId
    dragMoved = true
    // Hold the collapse stage: a re-measure mid-drag could merge the strip away.
    lock()
  }

  // The strip runs along X, the sidebar column along Y.
  const pos = props.vertical ? e.clientY : e.clientX
  const over = toggleAt(pos)
  if (!over || over.id === draggingId.value) return

  const ids = panels.value.map(p => p.id)
  const from = ids.indexOf(draggingId.value)
  const to = ids.indexOf(over.id)
  if (from < 0 || to < 0) return

  // Past the neighbour's midpoint only, or the two swap back and forth while the
  // pointer sits still between them.
  const mid = props.vertical ? over.rect.top + over.rect.height / 2 : over.rect.left + over.rect.width / 2
  if (to > from ? pos > mid : pos < mid) movePanel(draggingId.value, over.id)
}

function endPanelDrag() {
  window.removeEventListener('pointermove', onPanelPointerMove)
  window.removeEventListener('pointerup', endPanelDrag)
  window.removeEventListener('pointercancel', endPanelDrag)
  pressId = null
  pressPointerId = -1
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
})
</script>

<template>
  <!-- `items-center` keeps panel toggles vertically centred in the header, like the toolbar. -->
  <div
    ref="rootEl"
    :class="[
      // `w-0 min-w-full` in the sidebar: the column must take the rail's width, never set
      // it (the rail shrink-wraps its squares, and a 24px button would widen it).
      vertical
        ? 'flex w-0 min-w-full shrink-0 flex-col items-stretch gap-1 pb-1.5 pl-[var(--nexow-chrome-inset)]'
        : ['flex h-full shrink-0 items-center self-stretch transition-[width,opacity,padding] duration-200 ease-out', panelsEmpty ? '' : 'px-1.5'],
      draggingId ? 'panels-dragging select-none' : ''
    ]"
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
          <UiHamburgerIcon :open="popoverOpen" />
        </UButton>
      </div>

      <template #content>
        <div class="flex w-52 flex-col p-1">
          <!-- A row is its toggle plus, on a widget panel only, a cross that removes
               the panel. Two sibling buttons (a button cannot nest one), so the cross
               never runs the row's click and Tab reaches it right after its row. -->
          <div
            v-for="p in panels"
            :key="p.id"
            class="group/row relative"
            :data-panel-row="p.id"
          >
            <button
              type="button"
              class="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm transition-colors"
              :class="[
                p.isOpen()
                  ? 'border border-primary/50 bg-elevated text-highlighted'
                  : 'border border-transparent text-default hover:bg-elevated',
                p.remove ? 'pr-8' : ''
              ]"
              @click="selectPanel(p)"
            >
              <UAvatar v-if="p.avatar != null" :src="p.avatar || undefined" :alt="p.avatarAlt" size="3xs" class="shrink-0" />
              <UIcon v-else :name="p.icon" class="size-4 shrink-0" />
              <span class="flex-1 truncate">{{ p.label }}</span>
              <span v-if="p.kbds.length" class="flex shrink-0 items-center gap-0.5">
                <UKbd v-for="(key, ki) in p.kbds" :key="ki" :value="key" size="sm" />
              </span>
            </button>
            <button
              v-if="p.remove"
              type="button"
              class="panel-row-remove"
              :aria-label="p.removeLabel"
              :title="p.removeLabel"
              @click.stop="p.remove()"
            >
              <UIcon name="i-lucide-x" class="size-3.5 shrink-0" />
            </button>
          </div>
        </div>
      </template>
    </UPopover>

    <!-- Inline: the visible panel toggles. -->
    <template v-else-if="panels.length">
      <template v-for="p in panels" :key="p.id">
        <!-- Tooltips stay shut mid-drag: the pointer sweeps every neighbour. -->
        <UTooltip :text="p.label" :kbds="p.kbds" :disabled="draggingId !== null" :content="vertical ? { side: 'right' } : undefined">
          <div
            class="chrome-tab-panel"
            :data-panel-toggle="p.id"
            :class="[
              p.isOpen() ? 'chrome-tab-panel--active' : '',
              p.id === 'library' && libraryLanding ? 'panel-toggle-pulse' : '',
              showPanelLabels ? 'chrome-tab-panel--labeled' : '',
              draggingId === p.id ? 'chrome-tab-panel--dragging' : ''
            ]"
            @pointerenter="preloadPanelChunk(p.id)"
            @focusin="preloadPanelChunk(p.id)"
            @pointerdown="onPanelPointerDown($event, p.id)"
          >
            <UButton
              v-if="!showPanelLabels"
              :icon="p.avatar != null ? undefined : p.icon"
              color="neutral"
              variant="ghost"
              size="xs"
              square
              :class="vertical ? 'w-full !px-0' : ''"
              :aria-label="p.label"
              @click="onPanelClick(p)"
            >
              <template v-if="p.avatar != null" #leading>
                <UAvatar :src="p.avatar || undefined" :alt="p.avatarAlt" size="3xs" class="panel-avatar" />
              </template>
            </UButton>
            <button
              v-else
              type="button"
              class="panel-labeled-button"
              :aria-label="p.label"
              @click="onPanelClick(p)"
            >
              <UAvatar v-if="p.avatar != null" :src="p.avatar || undefined" :alt="p.avatarAlt" size="3xs" class="panel-avatar shrink-0" />
              <UIcon v-else :name="p.icon" class="size-3 shrink-0" />
              <span class="panel-button-label">{{ p.label }}</span>
            </button>
          </div>
        </UTooltip>
      </template>
    </template>

    <!-- Every button hidden: popover lists all panels (click), right-click toggles
         visibility via the root handler above. -->
    <UPopover v-else v-model:open="popoverOpen" :content="{ side: vertical ? 'right' : 'bottom', align: vertical ? 'end' : 'end' }">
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
          <!-- A row is its toggle plus, on a widget panel only, a cross that removes
               the panel. Two sibling buttons (a button cannot nest one), so the cross
               never runs the row's click and Tab reaches it right after its row. -->
          <div
            v-for="p in allPanels"
            :key="p.id"
            class="group/row relative"
            :data-panel-row="p.id"
          >
            <button
              type="button"
              class="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm transition-colors"
              :class="[
                p.isOpen()
                  ? 'border border-primary/50 bg-elevated text-highlighted'
                  : 'border border-transparent text-default hover:bg-elevated',
                p.remove ? 'pr-8' : ''
              ]"
              @click="selectPanel(p)"
            >
              <UAvatar v-if="p.avatar != null" :src="p.avatar || undefined" :alt="p.avatarAlt" size="3xs" class="shrink-0" />
              <UIcon v-else :name="p.icon" class="size-4 shrink-0" />
              <span class="flex-1 truncate">{{ p.label }}</span>
              <span v-if="p.kbds.length" class="flex shrink-0 items-center gap-0.5">
                <UKbd v-for="(key, ki) in p.kbds" :key="ki" :value="key" size="sm" />
              </span>
            </button>
            <button
              v-if="p.remove"
              type="button"
              class="panel-row-remove"
              :aria-label="p.removeLabel"
              :title="p.removeLabel"
              @click.stop="p.remove()"
            >
              <UIcon name="i-lucide-x" class="size-3.5 shrink-0" />
            </button>
          </div>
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
  min-width: 3.4rem;
  max-width: 7rem;
  height: 100%;
  flex-direction: row;
  align-items: center;
  justify-content: center;
  gap: 4px;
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

/* The cross on a widget panel's row in the panels popover: out of sight until the
   row is hovered or holds keyboard focus (its own included); always there on touch. */
.panel-row-remove {
  position: absolute;
  top: 50%;
  right: 0.25rem;
  display: flex;
  width: 1.5rem;
  height: 1.5rem;
  transform: translateY(-50%);
  align-items: center;
  justify-content: center;
  border-radius: 0.25rem;
  color: var(--ui-text-dimmed);
  opacity: 0;
  outline: none;
  transition: opacity 120ms ease, color 120ms ease, background-color 120ms ease;
}

[data-panel-row]:hover .panel-row-remove,
[data-panel-row]:focus-within .panel-row-remove,
.panel-row-remove:focus-visible {
  opacity: 1;
}

.panel-row-remove:hover,
.panel-row-remove:focus-visible {
  background-color: var(--ui-bg-accented);
  color: var(--ui-text-highlighted);
}

.panel-row-remove:focus-visible {
  box-shadow: inset 0 0 0 1px color-mix(in oklch, var(--ui-primary) 60%, transparent);
}

@media (pointer: coarse) {
  .panel-row-remove {
    opacity: 1;
  }
}

.panel-button-label {
  min-width: 0;
  max-width: 100%;
  overflow: hidden;
  text-overflow: ellipsis;
  font-size: 11px;
  font-weight: 500;
  line-height: 1.2;
  text-align: center;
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
}
</style>

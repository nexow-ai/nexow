<script setup lang="ts">
import { bootSplashUp, whenBootWidgetsSettled } from '~/widgets/bootGate'
import type { ContextMenuItem } from '@nuxt/ui'
import { COLLAB_WORKSPACE_ID, type Workspace } from '~/composables/widgets/useDashboards'
import { CLOSE_MOTION_MS } from '~/composables/widgets/useScreenClose'
import {
  trimTabName,
  useTabLabelsMenuItem,
  useWorkspaceTabLabels
} from '~/composables/ui-chrome/useTabLabels'
import { tabIconImage } from '~/utils/ui/tabIconImage'
import { selectRenameField } from '~/composables/ui-chrome/useInlineRename'

// Compact icon rail under the header. Each workspace is a square showing its letter
// (full name on hover); the active one is highlighted. The + sits right after the
// last workspace. Adding or renaming opens a small popover next to the square to set
// the name + letter.
//
// Width is load-bearing twice over. The squares are `w-full`, so it sets their width
// — and they have to run flush to the rail's trailing edge, or the accent rule can't
// break around the active one and boxes it instead (see UiChromeAccent). HeaderBar's
// brand column follows this width so the screen tabs start exactly on that edge.
//
// It is no longer a constant, though: the same "Tab labels" flyout the screen tabs
// carry also rides this menu, and asking for a NAME on the squares makes the rail
// shrink-wrap the widest of them instead of holding the 24px of chrome. So the rail
// sizes itself from its content and reports what it became (reportRailWidth) for the
// spacer, the brand column and the panel-layout math to follow.
const {
  workspaces,
  activeWorkspaceId,
  setActiveWorkspace,
  addWorkspace,
  removeWorkspace,
  updateWorkspace,
  moveWorkspace,
  beginGesture,
  endGesture
} = useDashboards()

const { railOpen, railAutoHide, toggleAutoHide, railWidth, reportRailWidth, reportShown } = useWorkspaceRail()
// Theme layout: the rail may dock to the right edge, opening its squares (and
// their popovers) leftward into the canvas.
const { railRight, railMenuSide } = useChromeLayout()
const { inRail: panelButtonsInRail } = usePanelButtonsPlacement()

// Letter + name / name alone / letter alone / whichever fits — set from a square's
// own right-click menu, the same flyout the screen tabs carry, over the rail's own
// pref. 'auto' is the rail as it has always been: letters only. Nothing here is
// measured for it, deliberately — the rail has no crowded strip to fit, and every
// pixel it takes to print a name is a pixel off the canvas, so it only widens when
// a name is asked for by name.
const workspaceTabLabels = useWorkspaceTabLabels()
const { mode: tabLabelMode, trim: trimTabNames } = workspaceTabLabels
const hideTitle = computed(() => tabLabelMode.value === 'auto' || tabLabelMode.value === 'icons')
// 'titles' is the only shape without the letter — a square with neither letter
// nor name would be an empty box.
const hideIcon = computed(() => tabLabelMode.value === 'titles')

// Drop targets for the canvas "drag a widget onto another workspace" gesture: the
// widget lands on whichever screen of that workspace this window last had open.
// The rail only registers itself + paints the highlight; the box's drag engine
// owns the hit-testing and the move (see useWidgetTeleport).
const teleport = useWidgetTeleport()
const teleportArmed = computed(() => !!teleport.dragging.value)
const { active: fullscreen, toggle: toggleFullscreen } = useFullscreen()
const { kbdsFor } = useShortcutConfig()
const { t } = useI18n({ useScope: 'global' })

function initial(name: string): string {
  return name.trim().charAt(0).toUpperCase() || '?'
}

function letter(ws: Workspace): string {
  return ws.icon || initial(ws.name)
}

/** Rail letter / tooltip while editing reflect the in-progress draft. */
function displayLetter(ws: Workspace): string {
  if (editingId.value !== ws.id) return letter(ws)
  return editIcon.value || initial(editName.value)
}

function displayName(ws: Workspace): string {
  if (editingId.value !== ws.id) return ws.name
  const draft = editName.value.trim()
  return draft || ws.name
}

/** What a square prints when it prints a name at all: the draft while editing,
 *  the saved name otherwise, cut to the chosen length. */
function tabLabel(ws: Workspace): string {
  return trimTabName(displayName(ws), trimTabNames.value)
}

/** A cut name is only half the title, so it needs the tooltip the full one doesn't. */
function isTrimmed(ws: Workspace): boolean {
  return tabLabel(ws) !== displayName(ws)
}

// ---- Inline naming popover (shared by add + rename) ------------------------
const editingId = ref<string | null>(null)
const editName = ref('')
const editIcon = ref('')
// Tracks whether the user has overridden the letter; until then it auto-follows
// the name's first letter.
const iconTouched = ref(false)
// The letter box hosts the same catalogue as the DM composer. Keep the rename
// popover open while that nested picker is up — its panel portals to <body>,
// which would otherwise read as an outside click and discard the draft.
const emojiPickerOpen = ref(false)

/** HTML maxlength is UTF-16 code units; one catalogue emoji (ZWJ / flags) can
 *  need more than the two units a typed "TR" icon uses. */
const ICON_MAX_LENGTH = 16

function onPickIcon(value: string) {
  editIcon.value = value
  iconTouched.value = true
  emojiPickerOpen.value = false
}

/** A picture — a picked connection logo or an uploaded image — takes the letter box
 *  over: the icon is a `logo:` token or a data URL, and the typed field would happily
 *  let you edit it into nonsense. */
const editLogo = computed(() => tabIconImage(editIcon.value))

/** Hands the box back to the letter, and to following the name again. */
function clearLogo() {
  editIcon.value = initial(editName.value)
  iconTouched.value = false
}

function onEditorOpenChange(open: boolean) {
  if (!open && !emojiPickerOpen.value) cancelEdit()
}

watch(editName, (n) => {
  if (!iconTouched.value) editIcon.value = initial(n)
})

function openEditor(ws: Workspace) {
  editingId.value = ws.id
  iconTouched.value = !!ws.icon
  editName.value = ws.name
  editIcon.value = ws.icon || initial(ws.name)
}

function onAdd() {
  const ws = addWorkspace()
  // Fresh workspace: empty name so typing auto-fills the letter; a blank save
  // keeps the default "Workspace N".
  editingId.value = ws.id
  iconTouched.value = false
  editName.value = ''
  editIcon.value = ''
}

// ---- Drag-to-reorder (mirrors the screen tabs) ----------------------------
// Reordering happens live as the dragged square enters another, so the rail
// rearranges under the pointer. The layout freezes for the duration (via
// layoutLocked) so squares can't reshuffle between the list and the "+N"
// overflow mid-drag.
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
    moveWorkspace(draggingId.value, id)
  }
}

function onDragEnd() {
  draggingId.value = null
  endGesture()
}

function commitEdit() {
  const id = editingId.value
  if (!id) return
  const name = editName.value.trim()
  updateWorkspace(id, {
    name: name || undefined,
    icon: iconTouched.value ? editIcon.value : undefined
  })
  cancelEdit()
}

function cancelEdit() {
  editingId.value = null
  editName.value = ''
  editIcon.value = ''
  iconTouched.value = false
  emojiPickerOpen.value = false
}

// ---- Vertical overflow (mirrors the screen-tab overflow) -------------------
// When there are too many workspaces or the screen is short, fit as many squares
// as the rail's list area allows and push the rest into a "+N" popover, keeping the
// active workspace visible. Entering overflow adds the "+N" chip to the shrink-0
// footer, which shrinks the flex-1 list area we measure — a feedback path, but a
// convergent one: fitCount is monotonic in the list height and overflow only ever
// shrinks it, so the fixed points are self-consistent (no oscillation; a ~one-item
// hysteresis band at the boundary). The squares are uniform h-8, so no per-item
// mirror is needed; one measured item height + gap drives the fit.
const listEl = ref<HTMLElement | null>(null)
const addBtnEl = ref<HTMLElement | null>(null)
const asideEl = ref<HTMLElement | null>(null)
const railMetrics = reactive({ availableH: 0, itemH: 32, gapH: 6 })

let ro: ResizeObserver | null = null
let rafId: number | null = null

// Not under the boot splash: the rail's reads (clientHeight, offsetWidth) force a
// layout of the half-built document on every resize notification the boot causes, for
// a list nobody can see yet. One measure follows the gate (bounded).
let bootDone = !import.meta.client || !bootSplashUp()
if (!bootDone) void whenBootWidgetsSettled().then(() => { bootDone = true; scheduleMeasure() })
function scheduleMeasure() {
  if (!bootDone) return
  if (typeof requestAnimationFrame === 'undefined') { measureRail(); return }
  if (rafId != null) return
  rafId = requestAnimationFrame(() => { rafId = null; measureRail() })
}

function measureRail() {
  // The rail's own width first: it shrink-wraps the squares, so whatever the
  // labels made it is only knowable from the box itself. offsetWidth, not the
  // bounding rect — the rail is translated off-screen in auto-hide mode, and the
  // spacer wants its laid-out width either way.
  if (asideEl.value) reportRailWidth(asideEl.value.offsetWidth)

  const el = listEl.value
  if (!el) return
  const cs = getComputedStyle(el)
  const padY = (parseFloat(cs.paddingTop) || 0) + (parseFloat(cs.paddingBottom) || 0)
  railMetrics.availableH = Math.max(0, Math.round(el.clientHeight - padY))
  const gap = parseFloat(cs.rowGap)
  if (!Number.isNaN(gap)) railMetrics.gapH = gap
  if (addBtnEl.value) railMetrics.itemH = Math.round(addBtnEl.value.offsetHeight)
}

// How many squares fit in the list area. The add button now sits in the list
// right after the workspaces, so it claims one slot — reserved here so the
// fitted squares + the add button never overflow. (The "+N" chip stays in the
// always-visible footer.)
const fitCount = computed(() => {
  const n = workspaces.value.length
  if (railMetrics.availableH <= 0) return n // unmeasured / SSR → show all
  const step = railMetrics.itemH + railMetrics.gapH
  if (step <= 0) return n
  const slots = Math.floor((railMetrics.availableH + railMetrics.gapH) / step)
  return Math.max(0, Math.min(n, slots - 1))
})

const rawLayout = computed(() => {
  const all = workspaces.value
  const k = fitCount.value
  if (k >= all.length) return { visible: all, overflow: [] as Workspace[] }
  if (k <= 0) return { visible: [] as Workspace[], overflow: all }
  const activeIdx = Math.max(0, all.findIndex(w => w.id === activeWorkspaceId.value))
  const idxs = new Set<number>()
  for (let i = 0; i < k; i++) idxs.add(i)
  // Guarantee the active workspace is visible: evict the last kept for it.
  if (!idxs.has(activeIdx)) { idxs.delete(Math.max(...idxs)); idxs.add(activeIdx) }
  return {
    visible: all.filter((_, i) => idxs.has(i)),
    overflow: all.filter((_, i) => !idxs.has(i))
  }
})

// Freeze the layout while the "+N" popover or an inline editor is open, so a resize
// can't reshuffle squares under the pointer; flush the pending plan on close.
const overflowOpen = ref(false)
const appliedLayout = ref<{ visible: Workspace[]; overflow: Workspace[] }>({
  visible: workspaces.value,
  overflow: []
})
const layoutLocked = computed(
  () => overflowOpen.value || editingId.value !== null || draggingId.value !== null
)
watch([rawLayout, layoutLocked], () => {
  if (layoutLocked.value) return
  appliedLayout.value = rawLayout.value
}, { immediate: true })

const visibleWorkspaces = computed(() => {
  const vis = new Set(appliedLayout.value.visible.map(w => w.id))
  const known = new Set(
    [...appliedLayout.value.visible, ...appliedLayout.value.overflow].map(w => w.id)
  )
  // Show: the fitted squares, plus a just-added workspace not yet in either set,
  // plus the workspace being renamed — its inline editor is only anchored in this
  // list, so it must stay visible even if a reflow (e.g. a resize while the
  // right-click menu was open) pushed it into overflow.
  return workspaces.value.filter(
    w => vis.has(w.id) || !known.has(w.id) || w.id === editingId.value
  )
})
const overflowWorkspaces = computed(() => {
  const set = new Set(appliedLayout.value.overflow.map(w => w.id))
  // Never overflow the workspace being renamed (it's pinned visible above), so it
  // can't render in both lists.
  return workspaces.value.filter(w => set.has(w.id) && w.id !== editingId.value)
})

function activateOverflow(ws: Workspace) {
  setActiveWorkspace(ws.id)
  overflowOpen.value = false
}

onMounted(() => {
  // Observer-first: a ResizeObserver delivers its first notification right after the
  // next layout, where the reads below are free. Measuring here instead forced a style
  // and layout pass over the half-built document (a boot trace charged 60ms to it).
  if (typeof ResizeObserver === 'undefined') measureRail()
  else {
    ro = new ResizeObserver(() => { if (bootDone) measureRail() })
    if (listEl.value) ro.observe(listEl.value)
    if (addBtnEl.value) ro.observe(addBtnEl.value)
    if (asideEl.value) ro.observe(asideEl.value)
  }
})

// ---- Close (always confirm; save to the workspace library first) -----------
// Closing a workspace is easy to trigger by accident, and unlike a screen it
// can hold several of them. Confirm every time, and snapshot anything runnable
// into the workspace library so the user can open it again from the panel.
const pendingRemove = ref<Workspace | null>(null)
const closingWorkspaceId = ref<string | null>(null)
const { saveWorkspace } = useWorkspaceLibrary()

function requestRemove(ws: Workspace) {
  pendingRemove.value = ws
}

async function confirmRemove() {
  const ws = pendingRemove.value
  if (!ws) return
  pendingRemove.value = null
  closingWorkspaceId.value = ws.id
  // Empty workspaces return null and leave no Library entry. Saving and the
  // short exit motion run together, so closing stays fast.
  try {
    await Promise.all([
      saveWorkspace(ws),
      import.meta.client
        && !(typeof window.matchMedia === 'function'
          && window.matchMedia('(prefers-reduced-motion: reduce)').matches)
        ? new Promise(resolve => window.setTimeout(resolve, CLOSE_MOTION_MS))
        : Promise.resolve()
    ])
  } catch (err) {
    console.warn('[nexow] could not save workspace before close', err)
    closingWorkspaceId.value = null
    return
  }
  removeWorkspace(ws.id)
  closingWorkspaceId.value = null
}

// ---- Right-click context menu (shared single-overlay system, like the tabs) ----
const { openKey, x, y, show, close } = useOverlayContextMenu()
const shareHost = useShareHost()
const { copyCanvasLink } = useCanvasLink()

const openWsId = computed(() => {
  const key = openKey.value
  return key?.startsWith('ws:') ? key.slice(3) : null
})
const menuOpen = computed(() => openWsId.value !== null)

const menuItems = computed<ContextMenuItem[][]>(() => {
  const id = openWsId.value
  if (!id) return []
  const ws = workspaces.value.find((w) => w.id === id)
  if (!ws) return []
  // "Shared" is not ours: it holds screens other people invited us to. Renaming,
  // publishing or removing it are all meaningless, and removing it would strand
  // live sessions with nowhere to render. Leaving is per-SCREEN, from the tab.
  if (ws.id === COLLAB_WORKSPACE_ID) {
    return [
      [{
        label: t('collab.guest.workspaceTitle'),
        icon: 'i-lucide-users',
        disabled: true,
        onSelect: () => {}
      }],
      [tabLabelsItem.value]
    ]
  }
  return [
    [
      { label: t('workspaces.rename'), icon: 'i-lucide-pencil', onSelect: () => { close(); openEditor(ws) } },
      {
        // `/?y=<this square>` — a link straight to this workspace, from any
        // device. No `?x=`: it opens on whichever screen you last had here.
        label: t('common.copyLink'),
        icon: 'i-lucide-link-2',
        onSelect: () => {
          close()
          void copyCanvasLink(workspaces.value.findIndex((w) => w.id === ws.id) + 1)
        }
      },
      {
        // Publish every screen in this workspace, from the square it lives on.
        label: t('common.publish'),
        icon: 'i-lucide-share-2',
        disabled: !ws.dashboards.some((d) => d.widgets.length),
        onSelect: () => { close(); void shareHost.shareLiveWorkspace(ws) }
      },
      {
        label: t('workspaces.close'),
        icon: 'i-lucide-x',
        color: 'error',
        disabled: workspaces.value.length <= 1,
        onSelect: () => { close(); requestRemove(ws) }
      }
    ],
    [tabLabelsItem.value]
  ]
})

// How every square in the rail renders itself — a rail-wide choice, not a
// per-workspace setting, so it sits in its own group below the actions that DO
// belong to the workspace you right-clicked. Same flyout the screen tabs open,
// pointed at the rail's own pref (see useTabLabels). 'auto' counts as titleless
// here: it is the narrow rail, so a trim would have nothing to cut.
const tabLabelsItem = useTabLabelsMenuItem(
  workspaceTabLabels,
  m => m === 'auto' || m === 'icons'
)

function onContextMenu(e: MouseEvent, ws: Workspace) {
  show(`ws:${ws.id}`, e.clientX, e.clientY)
}

// ---- Auto-hide (mirrors the header) ----------------------------------------
// Right-clicking the rail background (workspace squares own their own menu) opens
// a menu to toggle auto-hide. The rail is an absolute glass overlay: in auto-hide
// mode it slides off the left edge and peeks back over the canvas (no reflow) when
// the cursor reaches the left edge. An in-flow spacer reserves its width, so
// toggling the mode grows/shrinks the dashboard smoothly.
const {
  open: railMenuOpen,
  x: railMenuX,
  y: railMenuY,
  show: showRailMenu,
  close: closeRailMenu
} = useScopedOverlayContextMenu('workspace-rail')

const railMenuItems = computed<ContextMenuItem[][]>(() => [
  [
    {
      label: t('header.autohideWorkspace'),
      icon: 'i-lucide-panel-left-dashed',
      type: 'checkbox' as const,
      checked: railAutoHide.value,
      kbds: kbdsFor('toggle-workspace-autohide'),
      onSelect: () => toggleAutoHide()
    },
    {
      label: t('header.fullscreen'),
      icon: 'i-lucide-maximize',
      type: 'checkbox' as const,
      checked: fullscreen.value,
      kbds: [...FULLSCREEN_KBDS],
      onSelect: () => { void toggleFullscreen() }
    }
  ]
])

function onRailContextMenu(e: MouseEvent) {
  showRailMenu(e.clientX, e.clientY)
}

// Reveal-on-hover: a hidden rail is off-screen, so a left-edge trigger strip (a
// real element above the canvas iframes) catches the cursor and slides the rail
// in; leaving the rail slides it back. A short close delay avoids flicker when the
// pointer crosses between the strip and the rail.
const revealed = ref(false)
let hideTimer: ReturnType<typeof setTimeout> | null = null

function revealRail() {
  if (hideTimer) { clearTimeout(hideTimer); hideTimer = null }
  revealed.value = true
}
function scheduleHideRail() {
  if (hideTimer) clearTimeout(hideTimer)
  hideTimer = setTimeout(() => { revealed.value = false; hideTimer = null }, 150)
}

onBeforeUnmount(() => {
  if (hideTimer) clearTimeout(hideTimer)
  ro?.disconnect()
  ro = null
  if (rafId != null) { cancelAnimationFrame(rafId); rafId = null }
  // Phone layouts drop the rail: hand the chrome width back so the header's
  // brand column doesn't keep holding a wide column with no rail under it.
  reportRailWidth(null)
})

// Docked = takes up layout width (a normal, always-visible rail). In auto-hide
// mode it's an overlay instead, so the spacer collapses and the canvas reclaims
// the width.
const docked = computed(() => railOpen.value && !railAutoHide.value)

// The overlay is on-screen when the rail is enabled and either docked, revealed by
// hover, or kept open by its own menu. A widget drag also slides it in: the squares
// are its drop targets, and a captured pointer never fires the hover that would
// reveal them.
const railVisible = computed(
  () => railOpen.value
    && (!railAutoHide.value || revealed.value || railMenuOpen.value || teleportArmed.value)
)
// The accent rule is an overlay, not a border of this aside. It needs the live
// visibility or the stroke stays on the edge after the rail slides away.
watch(railVisible, (v) => reportShown(v), { immediate: true })
</script>

<template>
  <!-- In-flow spacer reserving the rail's width. Collapsing it on the auto-hide
       toggle is what grows/shrinks the dashboard smoothly; the rail itself is an
       absolute overlay, so revealing it on hover never reflows the canvas. -->
  <div
    class="h-full shrink-0 transition-[width] duration-200 ease-out"
    :style="{ width: docked ? `${railWidth}px` : '0px' }"
  />

  <!-- data-tour: the onboarding spotlight anchors here (app/onboarding/script.ts). -->
  <!-- `w-fit`: the squares size the rail, not the other way round — letters alone
       leave it at the chrome width (their column is exactly that wide), and a name
       stretches it to the widest one drawn. min-w keeps the chrome square in the
       name-only mode, where no letter column holds the floor. -->
  <aside
    ref="asideEl"
    data-tour="rail"
    class="chrome-rail absolute inset-y-0 z-40 w-fit min-w-(--nexow-chrome-bar-size) overflow-x-clip overflow-y-visible bg-default/80 backdrop-blur transition-transform duration-200 ease-out"
    :class="[railRight ? 'right-0' : 'left-0', railVisible ? 'translate-x-0' : railRight ? 'translate-x-full' : '-translate-x-full']"
    @contextmenu.prevent.stop="onRailContextMenu"
    @mouseenter="revealRail"
    @mouseleave="scheduleHideRail"
  >
    <div class="flex h-full w-full flex-col">
      <!-- Fitting workspaces (the flex-1 area we measure for the vertical fit).
           Left inset matches the header tab row's top gap (`--nexow-chrome-inset`);
           no right or top padding: the squares run flush to the rail's trailing edge
           so the accent rule can break around the active one instead of boxing it,
           and the first square meets the header, so the rule flows straight out of
           its top edge with no stub of line to wiggle around (see UiChromeAccent). -->
      <div
        ref="listEl"
        class="flex min-h-0 flex-1 flex-col items-stretch gap-1.5 overflow-hidden pb-1.5"
        :class="railRight ? 'pr-[var(--nexow-chrome-inset)]' : 'pl-[var(--nexow-chrome-inset)]'"
      >
      <UPopover
        v-for="ws in visibleWorkspaces"
        :key="ws.id"
        :open="editingId === ws.id"
        :content="{ side: railMenuSide, align: 'center', onOpenAutoFocus: selectRenameField }"
        @update:open="onEditorOpenChange"
      >
        <template #anchor>
          <!-- The tooltip is the only place a hidden or cut name is readable, so it
               stands down when the square already prints the whole thing. -->
          <UTooltip
            :text="displayName(ws)"
            :content="{ side: railMenuSide }"
            :disabled="editingId === ws.id || !(hideTitle || isTrimmed(ws))"
          >
            <button
              :ref="teleport.zoneRef('workspace', ws.id)"
              type="button"
              draggable="true"
              class="chrome-tab-rail shrink-0 cursor-grab text-xs font-semibold uppercase transition-colors active:cursor-grabbing"
              :class="[
                hideTitle ? '' : 'chrome-tab-rail--labeled',
                hideTitle || !hideIcon ? '' : 'pl-1.5',
                ws.id === activeWorkspaceId ? 'chrome-tab-rail--active' : 'text-muted hover:text-default',
                draggingId === ws.id ? 'opacity-50' : '',
                closingWorkspaceId === ws.id ? 'rail-square--closing' : '',
                teleport.isOver('workspace', ws.id)
                  ? 'rail-square--drop-active'
                  : teleportArmed && ws.id !== activeWorkspaceId
                    ? 'rail-square--drop-armed'
                    : ''
              ]"
              :aria-label="displayName(ws)"
              @click="setActiveWorkspace(ws.id)"
              @dblclick.stop="openEditor(ws)"
              @contextmenu.prevent.stop="onContextMenu($event, ws)"
              @dragstart="onDragStart(ws.id, $event)"
              @dragenter.prevent="onDragEnter(ws.id)"
              @dragover.prevent
              @dragend="onDragEnd"
            >
              <span v-if="!hideIcon" class="chrome-tab-rail__letter">
                <UiTabIcon :value="displayLetter(ws)" />
              </span>
              <span v-if="!hideTitle" class="chrome-tab-rail__name">{{ tabLabel(ws) }}</span>
            </button>
          </UTooltip>
        </template>

        <template #content>
          <div class="flex items-center gap-1.5 p-1.5">
            <!-- Letter box: typed 1–2 char icon, plus the chat emoji catalogue. -->
            <div
              class="flex h-8 w-14 shrink-0 items-stretch overflow-hidden rounded-md border border-default bg-default focus-within:border-primary"
            >
              <button
                v-if="editLogo"
                type="button"
                class="flex min-w-0 flex-1 items-center justify-center p-1"
                :aria-label="$t('workspaces.clearLogo')"
                @click="clearLogo"
              >
                <img :src="editLogo" alt="" class="size-full rounded-full object-cover">
              </button>
              <input
                v-else
                v-model="editIcon"
                :maxlength="ICON_MAX_LENGTH"
                :aria-label="$t('workspaces.iconLabel')"
                class="min-w-0 flex-1 bg-transparent text-center text-sm font-semibold uppercase outline-none"
                @input="iconTouched = true"
              >
              <AccountMessagesEmojiPicker
                v-model:open="emojiPickerOpen"
                :stickers="false"
                logos="icon"
                side="bottom"
                align="start"
                @select="onPickIcon"
              >
                <button
                  type="button"
                  class="flex w-4 shrink-0 items-center justify-center self-stretch text-muted transition-colors hover:bg-elevated hover:text-primary"
                  :aria-label="$t('workspaces.pickEmoji')"
                >
                  <UIcon name="i-lucide-smile-plus" class="size-3" />
                </button>
              </AccountMessagesEmojiPicker>
              <UiTabIconUpload
                :label="t('workspaces.uploadImage')"
                :failed-label="t('workspaces.uploadImageFailed')"
                @pick="onPickIcon"
              />
            </div>
            <UInput
              v-model="editName"
              data-rename-field
              size="sm"
              :placeholder="$t('workspaces.namePlaceholder')"
              @keydown.enter="commitEdit"
              @keydown.escape="cancelEdit"
            />
            <UButton
              icon="i-lucide-check"
              color="primary"
              size="sm"
              square
              :aria-label="$t('workspaces.renameConfirm')"
              @click="commitEdit"
            />
          </div>
        </template>
      </UPopover>

      <!-- Add: sits right after the last workspace. Its ref doubles as the
           item-height probe for the vertical fit. -->
      <UTooltip :text="$t('workspaces.add')" :content="{ side: railMenuSide }">
        <button
          ref="addBtnEl"
          type="button"
          class="flex h-8 w-full shrink-0 items-center justify-center border border-dashed border-default text-muted transition-colors hover:bg-elevated hover:text-default"
          :class="railRight ? 'rounded-r-[var(--nexow-chrome-radius)]' : 'rounded-l-[var(--nexow-chrome-radius)]'"
          :aria-label="$t('workspaces.add')"
          @click="onAdd"
        >
          <UIcon name="i-lucide-plus" class="size-4" />
        </button>
      </UTooltip>
      </div>

      <!-- The panel buttons, when the user moved them here from the header's right end. -->
      <HeaderPanels v-if="panelButtonsInRail" vertical data-tour="panel-strip" />

      <!-- Footer: the "+N" overflow popover for the workspaces with no room. -->
      <div
        v-if="overflowWorkspaces.length"
        class="flex shrink-0 flex-col items-stretch gap-1.5 pb-1.5"
        :class="railRight ? 'pr-[var(--nexow-chrome-inset)]' : 'pl-[var(--nexow-chrome-inset)]'"
      >
        <!-- "+N" overflow: the workspaces with no room, behind a popover. -->
        <UPopover
          v-model:open="overflowOpen"
          :content="{ side: railMenuSide, align: 'start' }"
        >
          <UTooltip
            :text="$t('workspaces.moreWorkspaces', { count: overflowWorkspaces.length })"
            :content="{ side: railMenuSide }"
          >
            <button
              type="button"
              class="flex h-8 w-full shrink-0 items-center justify-center border border-transparent text-[11px] font-semibold text-muted transition-colors hover:bg-elevated/60 hover:text-default"
              :class="[railRight ? 'rounded-r-[var(--nexow-chrome-radius)]' : 'rounded-l-[var(--nexow-chrome-radius)]', overflowOpen ? 'bg-elevated text-highlighted' : '']"
              :aria-label="$t('workspaces.moreWorkspaces', { count: overflowWorkspaces.length })"
            >
              +{{ overflowWorkspaces.length }}
            </button>
          </UTooltip>

          <template #content>
            <div class="flex max-h-80 w-56 flex-col overflow-y-auto p-1">
              <button
                v-for="ws in overflowWorkspaces"
                :key="ws.id"
                type="button"
                class="flex items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm transition-colors"
                :class="[
                  ws.id === activeWorkspaceId ? 'bg-elevated text-highlighted' : 'text-default hover:bg-elevated',
                  closingWorkspaceId === ws.id ? 'rail-square--closing' : ''
                ]"
                @click="activateOverflow(ws)"
              >
                <span class="flex size-6 shrink-0 items-center justify-center rounded border border-default text-[11px] font-semibold uppercase">
                  <UiTabIcon :value="letter(ws)" />
                </span>
                <span class="flex-1 truncate">{{ ws.name }}</span>
              </button>
            </div>
          </template>
        </UPopover>
      </div>
    </div>

    <UiContextMenu :open="menuOpen" :x="x" :y="y" :items="menuItems" @close="close" />

    <!-- Rail right-click menu (auto-hide toggle) -->
    <UiContextMenu
      :open="railMenuOpen"
      :x="railMenuX"
      :y="railMenuY"
      :items="railMenuItems"
      @close="closeRailMenu"
    />

    <!-- Confirm before closing a workspace. -->
    <UiConfirmModal
      :open="!!pendingRemove"
      :title="$t('workspaces.closeTitle')"
      :description="pendingRemove
        ? $t('workspaces.closeDescription', { name: pendingRemove.name })
        : ''"
      :confirm-label="$t('workspaces.closeConfirm')"
      @update:open="(v) => { if (!v) pendingRemove = null }"
      @confirm="confirmRemove"
    />
  </aside>

  <!-- Left-edge trigger: in auto-hide mode, reveals the rail when the cursor
       reaches the very left of the under-header row. Sits above the canvas iframes
       (which would otherwise swallow pointer moves) but below the rail. -->
  <div
    v-if="railOpen && railAutoHide"
    class="absolute inset-y-0 z-30 w-1.5"
    :class="railRight ? 'right-0' : 'left-0'"
    @mouseenter="revealRail"
    @mouseleave="scheduleHideRail"
  />
</template>

<style scoped>
/* A widget is in flight: every other workspace offers itself as a landing pad.
   Inset ring, not a border — see the same note in ScreenTabs. */
.rail-square--drop-armed {
  background: color-mix(in oklch, var(--ui-primary) 10%, transparent);
  box-shadow: inset 0 0 0 1px color-mix(in oklch, var(--ui-primary) 45%, transparent);
}

/* …and the one under the pointer commits to it. */
.rail-square--drop-active {
  background: color-mix(in oklch, var(--ui-primary) 26%, transparent);
  color: var(--ui-text-highlighted);
  animation: rail-square-drop-pulse 1.1s ease-in-out infinite;
}

.rail-square--closing {
  pointer-events: none;
  animation: rail-square-close 0.18s cubic-bezier(0.4, 0, 1, 1) both;
}

@keyframes rail-square-close {
  to {
    opacity: 0;
    transform: translateX(-8px) scale(0.82) rotate(-4deg);
    filter: blur(2px);
  }
}

@keyframes rail-square-drop-pulse {
  0%,
  100% {
    box-shadow: inset 0 0 0 2px color-mix(in oklch, var(--ui-primary) 80%, transparent);
  }
  50% {
    box-shadow: inset 0 0 0 2px color-mix(in oklch, var(--ui-primary) 35%, transparent);
  }
}

@media (prefers-reduced-motion: reduce) {
  .rail-square--closing {
    animation: none;
  }

  .rail-square--drop-active {
    animation: none;
  }
}
</style>

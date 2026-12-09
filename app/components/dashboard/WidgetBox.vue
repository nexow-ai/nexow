<script setup lang="ts">
import type { Widget } from '~/composables/widgets/useDashboards'
import { isSelectToggleClick } from '~/widgets/dashboards/canvas/selectClick'
import { useDashboards } from '~/composables/widgets/useDashboards'
import type { OffScreenLinkEntry } from '~/composables/links/useLinkableWidgets'
import { useCanvasBox } from '~/composables/widgets/useCanvasBox'
import { useBodyFreeze, useFirstPlacement } from '~/composables/widgets/useBoxGlide'
import { canvasBoxZIndex } from '~/utils/dashboard/boxLayer'
import { useBoxSwap } from '~/composables/widgets/useBoxSwap'
import { useWidgetView } from '~/composables/widgets/useWidgetView'
import { useWidgetEditorTab } from '~/composables/widgets/useWidgetEditorTab'
import { useWidgetHeaderItems } from '~/composables/widgets/useWidgetHeaderItems'
import { useWidgetContentKinds } from '~/composables/widgets/useWidgetContentKinds'
import { useLinkPick } from '~/composables/links/useLinkPick'
import { useWireActivity } from '~/composables/links/useWidgetBus'
import { useWidgetSelection } from '~/composables/widgets/useWidgetSelection'
import { handleWidgetShortcutKey } from '~/composables/shortcuts/useAppShortcuts'
import type { ForwardedShortcutKey } from '~/composables/shortcuts/useAppShortcuts'
import { useWidgetTeleport, type TeleportTarget } from '~/composables/widgets/useWidgetTeleport'
import { usePhoneWidgetBox } from '~/composables/phones/usePhoneWidgetBox'
import { notify } from '~/utils/notify'
import { boxKeyAction, gripKeyAction, type WidgetKeyAction } from '~/utils/dashboard/widgetKeyboard'
import type { WidgetResizeEdge } from '~/composables/widgets/useWidgetDrag'
import { announce } from '~/utils/ui/announce'

const { t } = useI18n({ useScope: 'global' })

const props = defineProps<{
  widget: Widget
  active?: boolean
  closing?: boolean
  locked?: boolean
  /** Enabled Links whose other endpoint isn't on this screen (see DashboardCanvas's
   *  offScreenLinksByWidget) — header pill + jump menu, since there's nowhere
   *  on this canvas to draw a line to. */
  offScreenLinks?: OffScreenLinkEntry[]
  /** At least one live Wire touches this widget: the link port stays visible and pings
   *  when a wire delivers into it. */
  wired?: boolean
}>()

// Canvas size + sibling set come from the canvas context (provided by
// DashboardCanvas) instead of prop-drilling (SCALABILITY_BACKLOG #21).
const canvas = useCanvasContext()

const emit = defineEmits<{
  update: [patch: Partial<Widget>]
  resize: [size: { w: number; h: number; fromLeft?: boolean; fromTop?: boolean }]
  resizeStart: []
  resizeEnd: []
  dragStart: []
  dragEnd: []
  swap: [targetId: string]
  /** Free-canvas drop that wasn't a swap: shove aside whatever it landed on, in
   *  the direction the drop was travelling. */
  arrange: [prefer: 'x' | 'y' | null]
  /** Drop this box's phone-only height so it follows the desktop layout again. */
  resetMobileHeight: []
  remove: []
  focus: []
  toggleLock: []
  toggleHeader: []
  toggleHidden: []
  toggleFloating: []
}>()

// Read-only when either the dashboard or this individual widget is locked.
const isLocked = computed(() => props.locked || !!props.widget.locked)

// Collapsed to an app-icon square. The body is not rendered at all in this
// state — unmounting the iframe is the point, so a screenful of tiles costs
// nothing to keep around.
const isTiled = computed(() => !!props.widget.tiled)
const parentVisible = useWidgetVisible()
provideWidgetVisible(computed(() => parentVisible.value && (!props.widget.collapsed || fullscreen.value || maximized.value)))

// Highlight this widget while its row is hovered in the library panel.
const {
  highlightWidgetId,
  moveWidgetToScreen,
  moveWidgetToWorkspace,
  activeWorkspaceId,
  setActiveWorkspace,
  focusWidget
} = useDashboards()
const highlighting = computed(() => highlightWidgetId.value === props.widget.id)

// Phone widgets: their own menu section and close dialog (see usePhoneWidgetBox).
const { phoneId, phoneCloseOpen, phoneSection, onPhoneDeleted } = usePhoneWidgetBox(() => props.widget.id, () => isLocked.value)

// Jump to an off-screen link's other endpoint: switch workspace first if it's in a
// different one, then focusWidget does the screen switch + highlight-ring + timer.
function jumpToLink(entry: OffScreenLinkEntry) {
  if (!entry.otherDashboardId) return
  if (entry.otherWorkspaceId && entry.otherWorkspaceId !== activeWorkspaceId.value) {
    setActiveWorkspace(entry.otherWorkspaceId)
  }
  focusWidget(entry.otherDashboardId, entry.otherId)
}

// ---- Teleport: drag the box onto a screen tab / workspace square to move it ----
// The gesture is the ordinary header drag; useWidgetTeleport resolves what is under
// the pointer (see its header for why it hit-tests rather than using hover events).
const teleport = useWidgetTeleport()

function commitTeleport(target: TeleportTarget): boolean {
  const landed = target.kind === 'screen'
    ? moveWidgetToScreen(props.widget.id, target.targetId)
    : moveWidgetToWorkspace(props.widget.id, target.targetId)
  if (!landed) {
    // The only way to reach a refusal from the UI is a locked destination (a
    // workspace whose open screen is locked — locked screens aren't offered as
    // drop targets at all). Say so, or the drop looks like it silently failed.
    notify({ level: 'warn', title: t('widget.moveBlocked'), force: true })
    return false
  }
  // The widget is now on a screen the user isn't looking at, so say where it went —
  // otherwise the box simply vanishes from under the cursor.
  notify({
    level: 'success',
    title: t('widget.movedToScreen', {
      name: props.widget.title,
      screen: landed.screenName,
      workspace: landed.workspaceName
    }),
    force: true
  })
  return true
}

// This box is the one being dragged AND parked on a drop zone: it shrinks back
// and glows, so the canvas shows the widget is about to leave.
const teleporting = computed(
  () => teleport.dragging.value === props.widget.id && !!teleport.hovered.value
)

const teleportHooks = {
  begin: () => teleport.begin(props.widget.id),
  move: (x: number, y: number) => teleport.move(x, y),
  hovering: () => teleport.hovering(),
  drop: () => {
    const target = teleport.drop()
    return target ? commitTeleport(target) : false
  },
  cancel: () => teleport.cancel()
}

// Shared view mode (body shows the running widget vs the prompt/code editor). The
// body (WidgetView) renders from it; here we only read it for the header button /
// menu label and open specific editor tabs on click.
const view = useWidgetView()
const editorTabs = useWidgetEditorTab()
const isPrompt = computed(() => view.get(props.widget.id) === 'prompt')
// The phone itself on screen (not its settings, not a tile): the box steps aside so
// the handset is the whole widget, header floating over it on hover.
const phoneOnly = computed(() => !!phoneId.value && !isTiled.value && !props.widget.collapsed && !isPrompt.value)

function toggleEdit() {
  if (isPrompt.value) {
    view.set(props.widget.id, 'ui')
    return
  }
  editorTabs.open(props.widget.id, 'prompt')
}

// Builder footer (the APP badge + editor tabs): slid up over the running widget on
// hover, pinned under the builder while it is open. Unlocked widgets only, and only
// while the header chrome menu's `editorTabs` piece is on — that one app-wide switch
// still governs the tabs.
// CODE widgets only: a website, photo, uploaded file (video, audio, PDF, Word, Excel),
// camera, phone or desktop is a viewer of one thing, edited in its own way or not at all,
// and has no program for those tabs to be about (see widgetContentKind).
const { isVisible: headerShows } = useWidgetHeaderItems()
const contentKinds = useWidgetContentKinds()
const showFooter = computed(() =>
  !isTiled.value && !isLocked.value && headerShows('editorTabs') && contentKinds.isCode(props.widget.id)
)
// The running version's logged errors (from the body), marked on the footer's Terminal.
const logErrors = ref(0)
// Its buttons mount on the box's first pointer/focus contact — nothing to see before.
const footerArmed = ref(false)
function armFooter() {
  if (!footerArmed.value) footerArmed.value = true
}

// Shortcut hints for menu items / tooltips, read reactively so they reflect
// any custom rebinding done in the settings panel.

// User pref: resizing a widget pushes adjacent widgets (default on).
const { resizeNeighbors } = useWidgetBehavior()

// Shared canvas-box scaffolding: pixel geometry, maximize override, and the pointer
// drag/resize engine (see useCanvasBox). This box emits its geometry changes up to
// the canvas, which drives the store.
const { box, maximized, fullscreen, expanded, raised, othersRaised, toggleMaximize, toggleFullscreen, minimize, isMinimized, toggleTile, toggleCollapse, onSettled, interacting, dragging, cursor, dragOffset, start, cancelGesture, nudge } = useCanvasBox({
  id: () => props.widget.id,
  item: () => props.widget,
  canvasW: () => canvas.size.value.w,
  canvasH: () => canvas.size.value.h,
  siblings: () => canvas.topLevelItems.value,
  locked: () => isLocked.value,
  pushNeighbors: () => resizeNeighbors.value,
  allowXScroll: () => canvas.allowXScroll.value,
  allowYScroll: () => canvas.allowYScroll.value,
  reflow: () => canvas.reflow.value,
  reflowRect: () => canvas.reflowRects.value.get(props.widget.id) ?? null,
  reflowRects: () => canvas.reflowRects.value,
  toContentPoint: canvas.toContentPoint,
  edgeAutoScroll: canvas.edgeAutoScroll,
  zoom: () => canvas.zoom.value,
  // Optional-chained: a box mounted standalone (tests) may get a context without it.
  view: () => canvas.view?.value,
  onSwap: (targetId) => emit('swap', targetId),
  onArrange: (prefer) => emit('arrange', prefer),
  floating: () => !!props.widget.floating,
  teleport: teleportHooks,
  onUpdate: (patch) => emit('update', patch),
  onResize: (size) => emit('resize', size),
  onDragStart: () => emit('dragStart'),
  onDragEnd: () => emit('dragEnd'),
  onResizeStart: () => emit('resizeStart'),
  onResizeEnd: () => emit('resizeEnd'),
  onFocus: () => emit('focus')
})

const boxEl = ref<HTMLElement | null>(null)
useAppFullscreenSurface(boxEl, fullscreen, () => { fullscreen.value = false })
// Full screen fills the app, but the user can shrink it by its edges into a centred
// window (UiSheetResizeGrips; the size is remembered for the session — useSheetSize).
// Like full screen itself this is geometry only: the box stays where it is in the DOM.
const sheetSizes = useSheetSize()
const sheetKey = computed(() => `widget:${props.widget.id}`)
const sheetSize = computed(() => (fullscreen.value ? sheetSizes.sizeFor(sheetKey.value) : null))
/** A grip is being dragged: the box follows the pointer, so no geometry glide. */
const sheetResizing = ref(false)
watch(fullscreen, (on) => { if (!on) sheetResizing.value = false })
watch(parentVisible, visible => { if (!visible) fullscreen.value = false })
function revealInViewport() { if (highlighting.value) void nextTick(() => boxEl.value?.scrollIntoView?.({ block: 'nearest', inline: 'nearest', behavior: 'smooth' })) }
watch(highlighting, revealInViewport)
onMounted(revealInViewport)
// An example added by "Add screens" keeps a skeleton at its slot until its box is really
// here (DashboardSeedSkeletons). A no-op for every other widget.
const { markMounted: markSeedMounted } = useExampleSeedProgress()
onMounted(() => markSeedMounted(props.widget.id))
// The body holds still while the box glides (see useBodyFreeze).
const { frozenBodyStyle, unfreezeBody } = useBodyFreeze({
  boxEl,
  tiled: isTiled,
  size: () => [box.value.w, box.value.h],
  interacting
})
function onBoxSettled() {
  onSettled()
  unfreezeBody()
}

// The first rect is a placement, not a glide (see useFirstPlacement).
const placed = useFirstPlacement(() => [box.value.w, box.value.h])

// ---- a free-canvas drag travels on the compositor ----------------------------
//
// The drag engine writes the box's fractions every frame, and the box used to follow
// through `left`/`top`: a layout, a paint of the box and its iframe, and a re-layerize
// of the canvas on every frame of every drag. Now, for the length of the gesture, the
// box keeps the layout position it had when the drag began and moves by a transform
// (promoted to its own layer by `will-change`), which the compositor applies without
// the main thread. The fractions are still written as before — wires, the swap target
// and collaborators read them — only the painting changed.
//
// On release the box returns to `left`/`top` at the final rect, with the transform
// going back to none in the same render. If a make-room arrange moved it, the glide
// to the arranged spot is the sum of the two transitions (left/top: origin → final,
// transform: travelled → none), which share a timing function and so cancel to a
// straight run from where it was dropped to where it belongs.
const dragOrigin = ref<{ x: number; y: number } | null>(null)
const selectionDragging = computed(() => canvas.groupDragIds?.value.includes(props.widget.id) ?? false)
const trackingPointer = computed(() => dragging.value || selectionDragging.value)
const liveInteracting = computed(() => interacting.value || selectionDragging.value)
watch(trackingPointer, (on) => {
  // `dragging` turns on at the first move, before that move's frame has been applied,
  // so the box is still at its starting rect here.
  dragOrigin.value = on && !dragOffset.value ? { x: box.value.x, y: box.value.y } : null
})

// Layout choreography: a box the Copilot just built MATERIALIZES onto the canvas,
// and a box the composer is re-tiling GLIDES with a lit edge, so an AI-composed
// dashboard is something you watch being arranged rather than a screen that
// silently re-shuffles. Both marks expire on their own; a live drag/resize wins
// over either (the gesture must never fight an animation).
const { arriving, arranging, landing, settling } = useLayoutChoreography()
const isArriving = computed(() => !liveInteracting.value && arriving.value.includes(props.widget.id))
const isArranging = computed(() => !liveInteracting.value && arranging.value.includes(props.widget.id))
// Landing/settling belong to the link-opens-a-website flight (useSiteLaunch): the
// box is real and already loading its page, but stays unpainted until the card
// travelling toward it lands. Not gated on `interacting` — a landing box cannot be
// under the pointer, and losing the mark mid-flight would flash the widget.
const isLanding = computed(() => landing.value.includes(props.widget.id))
const isSettling = computed(() => settling.value.includes(props.widget.id))

// Arrange drag: the box under the pointer shows the "drop here" ring, and
// releasing there substitutes the two widgets (rects on the free canvas, stack
// slots while reflowing).
const boxSwap = useBoxSwap()
const swapTarget = computed(() => boxSwap.targetId.value === props.widget.id)

// ---- Linking + grouping gestures (the box owns the visual ring + the starts) ----
const linkPick = useLinkPick()
const selection = useWidgetSelection()

const isPickSource = computed(() => linkPick.sourceId.value === props.widget.id)
const pickTargetable = computed(
  () => !!linkPick.sourceId.value && !isPickSource.value && !isLocked.value
)
// Highlight the rhombus port while this widget is the one being dragged from.
const linkDragging = computed(() => linkPick.dragging.value && isPickSource.value)
// Whether to offer the drag-to-link port at all (standalone, unlocked, with peers).
const canLink = computed(() => !isLocked.value && !expanded.value && canvas.topLevelItems.value.length > 1)

// A wire at work, made visible: the port of a wired widget stays faintly shown, and
// pings each time a wire delivers into it — so picking a symbol in one widget visibly
// lands in the other even when that widget doesn't change (it already had the value, or
// it ignores the topic, which is then a thing you can see rather than guess). Only
// deliveries after this box mounted count: a remount isn't news.
const { widgetActivity } = useWireActivity()
const boxMountedAt = Date.now()
const wireInAt = computed(() => {
  const at = widgetActivity.value.get(props.widget.id) ?? 0
  return at > boxMountedAt ? at : 0
})

// Drag from the bottom rhombus port: start the link drag. The canvas takes over
// (pointer-capturing overlay + geometry hit-test) to resolve the drop target.
function onLinkPortDown(e: PointerEvent) {
  if (isLocked.value) return
  e.preventDefault()
  e.stopPropagation()
  linkPick.startDrag(props.widget.id, e.clientX, e.clientY)
}
// Depend on selectedIds directly so every box re-renders when the multi-select
// set changes (has() alone is easy to accidentally call outside a computed).
const selected = computed(() => selection.selectedIds.value.includes(props.widget.id))

// The gestures are mutually exclusive — starting one clears the others.
function startLinking() {
  selection.clear()
  linkPick.start(props.widget.id)
}
// "Group with…" → multi-select mode that builds a frozen-layout Group (pick
// several, confirm via the canvas toast).
function startGroupSelect() {
  linkPick.reset()
  selection.start(props.widget.id, 'group')
}
// "Join with…" → the same multi-select gesture, but it builds a tabs Join.
function startJoining() {
  linkPick.reset()
  selection.start(props.widget.id, 'join')
}

// ⌘-click (Ctrl-click off the Mac) or Shift-click toggles this widget's membership in
// the multi-select — selecting several, or taking one back out (see selectClick.ts);
// a plain pointerdown focuses/drags as usual. On touch the same press
// also arms the long-press menu — the finger's right-click (see useLongPress) —
// which stands down the moment the press turns into a drag.
function onHeaderPointerDown(e: PointerEvent) {
  if (isSelectToggleClick(e)) {
    selection.toggle(props.widget.id)
    e.preventDefault()
    e.stopPropagation()
    return
  }
  if (canvas.startGroupDrag?.(e, props.widget.id)) return
  longPress.start(e)
  start(e, 'drag')
}

// Right-click context menu — one overlay open at a time (see useOverlayContextMenu).
const { open: menuOpen, x: menuX, y: menuY, show: showMenu, close: closeMenu } = useWidgetContextMenu(props.widget.id)
const { close: closeAnyOverlayMenu } = useOverlayContextMenu()

// The header press is also the drag start, so taking it over has to stand that
// gesture down — otherwise the box stays "interacting" and its pointer shield
// sits on top of the menu it just opened.
const longPress = useLongPress((x, y) => openMenu(x, y), { onTakeOver: cancelGesture })

function onWidgetPointerDown(e: PointerEvent) {
  closeAnyOverlayMenu()
  if (isSelectToggleClick(e)) {
    selection.toggle(props.widget.id)
    e.preventDefault()
    return
  }
  emit('focus')
}

// A tile has no header, so it is its own drag handle — press starts the drag,
// exactly like the header bar does.
//
// Press-and-move must not also count as "open", so the click compares against
// where the press landed rather than reading `dragging` (which is already reset
// by the time click fires).
let tilePressAt: { x: number; y: number } | null = null

function onTilePointerDown(e: PointerEvent) {
  closeAnyOverlayMenu()
  if (isSelectToggleClick(e)) {
    selection.toggle(props.widget.id)
    e.preventDefault()
    // The tile sits INSIDE the box, whose own pointerdown (onWidgetPointerDown)
    // toggles too: left to bubble, the press selected the tile and deselected it
    // again in the same event, so a ⌘- or Shift-click on a tile did nothing.
    e.stopPropagation()
    return
  }
  tilePressAt = { x: e.clientX, y: e.clientY }
  emit('focus')
  if (canvas.startGroupDrag?.(e, props.widget.id)) return
  longPress.start(e)
  start(e, 'drag')
}

function onTileClick(e: MouseEvent) {
  const from = tilePressAt
  tilePressAt = null
  // A selecting press is not an "open": the click that ends it must not unfold the tile.
  if (isSelectToggleClick(e)) return
  if (from && Math.hypot(e.clientX - from.x, e.clientY - from.y) > 4) return
  toggleTile()
}

function openMenu(clientX: number, clientY: number) {
  emit('focus')
  showMenu(clientX, clientY)
}

function onContextMenu(e: MouseEvent) {
  openMenu(e.clientX, e.clientY)
}

function onWidgetFocus() {
  emit('focus')
}

function onWidgetShortcutKey(e: ForwardedShortcutKey) {
  emit('focus')
  handleWidgetShortcutKey(e, props.widget.id)
}

// ---- Keyboard: the box is a focusable group (keys: utils/dashboard/widgetKeyboard) --
// The resize grips join the tab order only while focus is inside this box, so a
// screen of widgets isn't eight extra tab stops each.
const focusWithin = ref(false)
const keysHintId = computed(() => `widget-keys-${props.widget.id}`)

function onBoxFocusIn(e: FocusEvent) {
  armFooter()
  focusWithin.value = true
  // The box itself took focus (Tab, the skip link): it becomes THE focused widget,
  // so the k / s / f / Backspace shortcuts and bring-to-front act on it.
  if (e.target === e.currentTarget) emit('focus')
}

function onBoxFocusOut(e: FocusEvent) {
  const root = e.currentTarget as HTMLElement
  if (!root.contains(e.relatedTarget as Node | null)) focusWithin.value = false
}

function announceGeometry(kind: 'moved' | 'resized') {
  // Read the rect after the store write has re-rendered the box.
  void nextTick(() => {
    const r = box.value
    const title = props.widget.title || t('widget.openTile')
    announce(kind === 'moved'
      ? t('widget.a11y.moved', { title, x: Math.round(r.x), y: Math.round(r.y) })
      : t('widget.a11y.resized', { title, w: Math.round(r.w), h: Math.round(r.h) }))
  })
}

function runKeyAction(e: KeyboardEvent, action: WidgetKeyAction | null) {
  if (!action) return
  if (action.kind === 'menu') {
    const r = (e.currentTarget as HTMLElement).getBoundingClientRect()
    openMenu(r.left + 16, r.top + 16)
  } else if (action.kind === 'pick') {
    linkPick.choose(props.widget.id)
  } else if (action.kind === 'move') {
    if (!nudge('drag', action.dx, action.dy)) return
    announceGeometry('moved')
  } else {
    if (!nudge('resize', action.dx, action.dy, action.edge)) return
    announceGeometry('resized')
  }
  e.preventDefault()
  e.stopPropagation()
}

function onBoxKey(e: KeyboardEvent) {
  // Only keys pressed on the box itself: typing in its chat or pressing a header
  // button bubbles here too, and those keys belong to that control.
  if (e.target !== e.currentTarget) return
  runKeyAction(e, boxKeyAction(e, pickTargetable.value))
}

function onGripKey(e: KeyboardEvent, edge: WidgetResizeEdge) {
  runKeyAction(e, gripKeyAction(e, edge))
}

// Closing useful work is non-destructive: generated code becomes a normal Library
// entry, and a mid-conversation widget becomes a resumable draft. A truly empty
// placeholder simply closes. Every close route lands in DashboardCanvas so it can
// coordinate confirmation, animation and the archive.
// The right-click menu and the actions it shares with the header (useWidgetBoxMenu).
const headerRef = ref<{ startRename: () => void } | null>(null)
const {
  requestRemove, rerenderWidget, updateThumbnail, copyImage, downloadImage, installAsApp, postToCommunity, sellOnMarketplace, sendImageToPost, sendWidgetPrivately, menuItems
} = useWidgetBoxMenu({
  props, emit, isLocked, isTiled, isPrompt, expanded, fullscreen, maximized, isMinimized, minimize, toggleMaximize, toggleFullscreen, toggleCollapse, toggleTile, toggleEdit, commitTeleport, startLinking, startGroupSelect, startJoining, phoneId, phoneCloseOpen, phoneSection, headerRef
})
</script>

<template>
  <div
    ref="boxEl"
    :data-widget-id="widget.id"
    tabindex="0"
    role="group"
    :aria-label="t('widget.a11y.box', { title: widget.title || t('widget.openTile') })"
    :aria-describedby="keysHintId"
    class="group absolute outline-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
    :class="[
      liveInteracting || sheetResizing || !placed ? '' : 'transition-[left,top,width,height,transform] duration-300 ease-in-out',
      isArranging ? 'widget-box--arranging' : '',
      isArriving ? 'widget-box--arriving' : '',
      isLanding ? 'widget-box--landing' : '',
      isSettling ? 'widget-box--settling' : '',
      closing ? 'widget-box--closing' : '',
      widget.floating ? 'widget-box--window' : ''
    ]"
    :style="{
      // While the box is being dragged on the free canvas it keeps the layout position
      // it started from and travels on a transform instead — see `dragOrigin`.
      position: fullscreen ? 'fixed' : undefined,
      left: fullscreen ? '0' : `${dragOrigin ? dragOrigin.x : box.x}px`,
      top: fullscreen ? '0' : `${dragOrigin ? dragOrigin.y : box.y}px`,
      right: fullscreen ? '0' : undefined,
      bottom: fullscreen ? '0' : undefined,
      // Full screen shrunk by its grips: that size, capped at the viewport, centred
      // by `margin: auto` between the four zero insets above.
      width: fullscreen ? (sheetSize?.w != null ? `${sheetSize.w}px` : 'auto') : `${box.w}px`,
      height: fullscreen ? (sheetSize?.h != null ? `${sheetSize.h}px` : 'auto') : `${box.h}px`,
      maxWidth: sheetSize ? '100%' : undefined,
      maxHeight: sheetSize ? '100%' : undefined,
      margin: sheetSize ? 'auto' : undefined,
      // Reflow swap drag: float the box over the stack, following the pointer.
      transform: fullscreen ? 'none' : dragOffset
        ? `translate(${dragOffset.x}px, ${dragOffset.y}px)`
        : dragOrigin
          ? `translate(${box.x - dragOrigin.x}px, ${box.y - dragOrigin.y}px)`
          : undefined,
      willChange: dragOrigin ? 'transform' : undefined,
      // A box in transit is slightly see-through — on the free canvas it travels
      // straight over its neighbours, and you have to be able to see what is
      // underneath to aim a swap.
      opacity: dragOffset ? 0.85 : trackingPointer ? 0.9 : undefined,
      // Same scale as groups/joins (see canvasBoxZIndex): a raised overlay
      // covers every other canvas box, including a join rendered later in the DOM.
      zIndex: fullscreen ? 86 : canvasBoxZIndex({
        dragging: !!(dragOffset || trackingPointer),
        raised,
        active,
        othersRaised,
        floating: !!widget.floating,
        floatZ: widget.floatZ
      }),
      isolation: raised || widget.floating ? 'isolate' : undefined
    }"
    @pointerdown="onWidgetPointerDown"
    @pointerenter="armFooter"
    @focusin="onBoxFocusIn"
    @focusout="onBoxFocusOut"
    @keydown="onBoxKey"
    @contextmenu.prevent.stop="onContextMenu"
    @transitionend.self="onBoxSettled"
  >
    <!-- Full screen shrunk into a window: dim the app behind it, the way a maximized
         panel does. Inside the box (its own stacking context), under the shell — a
         click on it leaves full screen, like the panel sheet's backdrop. -->
    <div
      v-if="fullscreen && sheetSize"
      class="widget-sheet-backdrop fixed inset-0 -z-10 bg-black/50 backdrop-blur-sm"
      aria-hidden="true"
      @pointerdown.stop
      @contextmenu.prevent.stop
      @click.stop="toggleFullscreen"
    />
    <!-- Clipping shell: rounded corners + border clip the header/body. The link
         port (below) lives OUTSIDE this so it can straddle the bottom edge. -->
    <div
      style="border-radius: var(--nexow-widget-radius, 0.75rem)"
      class="widget-shell relative flex h-full w-full flex-col overflow-hidden border bg-elevated/70 shadow-sm backdrop-blur-sm transition-shadow"
      :class="
        phoneOnly
          ? 'widget-shell--phone'
          : teleporting
          ? 'widget-box--leaving border-primary ring-2 ring-primary'
          : swapTarget
          ? 'border-primary ring-2 ring-primary'
          : pickTargetable
          ? 'cursor-copy border-primary/60 ring-2 ring-primary/60'
          : isPickSource
            ? 'border-primary ring-2 ring-primary'
            : selected
              ? 'border-primary ring-2 ring-primary/70 bg-primary/5'
              : highlighting
                ? 'border-primary ring-2 ring-primary shadow-lg'
                : active
                  ? 'border-default shadow-[0_4px_20px_-4px_rgb(0_0_0/0.12),0_2px_8px_-2px_rgb(0_0_0/0.08)]'
                  : 'border-default hover:shadow-md'
      "
    >
    <!-- Collapsed tile: an app icon, not a small widget. Like a home-screen icon
         it can be dragged around and its name edited in place; a plain click
         opens it back to the size it had (never maximized or fullscreen —
         those stay header actions). The runtime is unmounted, so a parked widget
         costs nothing.

         A div rather than a button: the title turns into an <input> when
         renamed, and an input inside a button is invalid. Keyboard access is
         restored with role/tabindex/Enter. -->
    <div
      v-if="isTiled"
      class="widget-tile group/tile flex select-none h-full w-full cursor-pointer flex-col items-center justify-center gap-1 p-1.5 text-center"
      role="button"
      tabindex="0"
      :aria-label="$t('widget.openTile')"
      @pointerdown="onTilePointerDown"
      @click="onTileClick"
      @keydown.enter.prevent="toggleTile"
      @keydown.space.prevent="toggleTile"
    >
      <!-- Tile mark, in priority order: the widget's own icon → site favicon
           (embed) → connection logos → the widgets-panel cube (same glyph as the
           library rail). -->
      <span class="shrink-0 transition-transform duration-200 group-hover/tile:scale-110">
        <WidgetsWidgetIcon :widget-id="widget.id" size="lg">
          <WidgetsEmbedSiteIcon :widget-id="widget.id" size="lg">
            <WidgetsConnectionsIcons :widgets="[{ id: widget.id, title: widget.title }]" size="lg">
              <UIcon name="i-lucide-box" class="size-6 text-primary" />
            </WidgetsConnectionsIcons>
          </WidgetsEmbedSiteIcon>
        </WidgetsWidgetIcon>
      </span>
      <!-- Click is swallowed here so renaming the tile doesn't also open it;
           double-click starts the edit, exactly like the header title. -->
      <UiEditableLabel
        :model-value="widget.title"
        :editable="!isLocked"
        label-class="line-clamp-2 text-[10px] font-medium leading-tight text-highlighted"
        input-class="w-full bg-transparent text-center text-[10px] font-medium text-highlighted outline-none"
        @click.stop
        @pointerdown.stop
        @update:model-value="emit('update', { title: $event })"
      />
    </div>

    <!-- Drag handle / header bar (title + hover controls). -->
    <DashboardWidgetBoxHeader
      v-else
      ref="headerRef"
      :class="phoneOnly ? 'absolute inset-x-0 top-0 z-10 rounded-t-xl bg-default/85! backdrop-blur opacity-0! group-hover:opacity-100! focus-within:opacity-100! pointer-coarse:opacity-100!' : ''"
      :widget-id="widget.id"
      :title="widget.title"
      :header-hidden="widget.collapsed ? false : widget.headerHidden"
      :is-locked="isLocked"
      :collapsed="!!widget.collapsed"
      :maximized="maximized"
      :fullscreen="fullscreen"
      :minimized="isMinimized"
      :is-prompt="isPrompt"
      :widget-locked="widget.locked"
      :dashboard-locked="locked"
      :off-screen-links="offScreenLinks"
      @pointerdown="onHeaderPointerDown"
      @rename="emit('update', { title: $event })"
      @minimize="minimize"
      @collapse-to-tile="toggleTile"
      @expand-title="toggleCollapse"
      @toggle-maximize="toggleMaximize"
      @toggle-fullscreen="toggleFullscreen"
      @rerender="rerenderWidget"
      @post-community="postToCommunity"
      @sell="sellOnMarketplace"
      @send-privately="sendWidgetPrivately"
      @install-app="installAsApp"
      @screenshot="downloadImage"
      @copy-image="copyImage"
      @share-image="sendImageToPost"
      @update-thumbnail="updateThumbnail"
      @remove="requestRemove"
      @toggle-lock="emit('toggleLock')"
      @jump-off-screen="jumpToLink"
    />

    <!-- Body: the agentic runtime or the prompt / codegen / logs editor. -->
    <div v-if="!isTiled" v-show="!widget.collapsed || expanded" :inert="widget.collapsed && !expanded" :aria-hidden="widget.collapsed && !expanded ? 'true' : undefined" class="flex min-h-0 flex-1 flex-col">
    <WidgetsView
      :widget="widget"
      :body-style="frozenBodyStyle"
      :is-locked="isLocked"
      :dashboard-locked="!!locked"
      :maximized="expanded"
      :footer-tabs="showFooter"
      @update="emit('update', $event)"
      @log-errors="logErrors = $event"
      @toggle-header="emit('toggleHeader')"
      @toggle-lock="emit('toggleLock')"
      @remove="requestRemove"
      @request-maximize="toggleMaximize"
      @request-fullscreen="toggleFullscreen"
      @request-minimize="minimize"
      @request-toggle-tile="toggleTile"
      @request-toggle-collapse="toggleCollapse"
      @focus="onWidgetFocus"
      @shortcut-key="onWidgetShortcutKey"
      @contextmenu="openMenu($event.x, $event.y)"
    />
    </div>

    <!-- Builder footer: a toolbar-style pill of editor tabs that slides along the
         bottom edge (dragged to `footerPos`, kept on the widget). Over the running
         widget it rises OVER the body while the box is hovered (focused, on touch);
         under the builder it sits in a strip of its own. Inside the clipping shell so
         the hidden pill tucks under the bottom edge. -->
    <DashboardWidgetBoxFooter
      v-if="showFooter && (!widget.collapsed || expanded)"
      :widget-id="widget.id"
      :is-prompt="isPrompt"
      :armed="footerArmed"
      :active="active"
      :pos="widget.footerPos"
      :log-errors="logErrors"
      @update:pos="emit('update', { footerPos: $event })"
    />

    </div>

    <!-- Screen-reader hint for the focused box (aria-describedby on the root). -->
    <span :id="keysHintId" class="sr-only">{{ pickTargetable ? t('widget.a11y.pickHint', { title: widget.title }) : t('widget.a11y.keys') }}</span>

    <!-- Full screen: the grips that shrink it into a centred window (and grow it back).
         View-only geometry, so a locked widget has them too. -->
    <UiSheetResizeGrips
      v-if="fullscreen && !isTiled"
      :size-key="sheetKey"
      @resizing="sheetResizing = $event"
    />

    <!-- Border resize grips — hidden while reflowing (sizes come from the
         flex-wrap layout, not a manual resize).

         The hit strips are deliberately wider than they look: 16px straddling
         each border (24px at the corners), so grabbing an edge doesn't demand
         pixel-hunting. What's DRAWN is a slim pill that fades in with the box
         and lights up under the pointer, so the box still reads as clean at rest
         while every edge advertises that it can be dragged. -->
    <!-- No grips on a tile: it's a fixed-size icon, and dragging an edge would
         leave it "tiled" at an arbitrary rect. It can still be moved. -->
    <!-- A maximized box keeps them too: taking one docks it at its maximized rect
         and resizes from there (useCanvasBox.releaseMaximize). Full screen has its
         own centred-sheet grips instead (UiSheetResizeGrips). -->
    <template v-if="!isLocked && !widget.collapsed && !fullscreen && !isTiled && !canvas.reflow.value">
      <div
        class="grip grip-h absolute inset-x-0 top-0 z-20 flex h-4 -translate-y-1/2 cursor-row-resize touch-none items-center justify-center"
        role="separator"
        aria-orientation="horizontal"
        :aria-label="$t('widget.resizeTop')"
        @pointerdown.stop="start($event, 'resize', 'top')"
        :tabindex="focusWithin ? 0 : -1"
        @keydown="onGripKey($event, 'top')"
      >
        <span class="grip-pill grip-pill-h" />
      </div>
      <div
        class="grip grip-v absolute inset-y-0 right-0 z-20 flex w-4 translate-x-1/2 cursor-col-resize touch-none items-center justify-center"
        role="separator"
        aria-orientation="vertical"
        :aria-label="$t('widget.resizeRight')"
        @pointerdown.stop="start($event, 'resize', 'right')"
        :tabindex="focusWithin ? 0 : -1"
        @keydown="onGripKey($event, 'right')"
      >
        <span class="grip-pill grip-pill-v" />
      </div>
      <div
        class="grip grip-h absolute inset-x-0 bottom-0 z-20 flex h-4 translate-y-1/2 cursor-row-resize touch-none items-center justify-center"
        role="separator"
        aria-orientation="horizontal"
        :aria-label="$t('widget.resizeBottom')"
        @pointerdown.stop="start($event, 'resize', 'bottom')"
        :tabindex="focusWithin ? 0 : -1"
        @keydown="onGripKey($event, 'bottom')"
      >
        <span class="grip-pill grip-pill-h" />
      </div>
      <div
        class="grip grip-v absolute inset-y-0 left-0 z-20 flex w-4 -translate-x-1/2 cursor-col-resize touch-none items-center justify-center"
        role="separator"
        aria-orientation="vertical"
        :aria-label="$t('widget.resizeLeft')"
        @pointerdown.stop="start($event, 'resize', 'left')"
        :tabindex="focusWithin ? 0 : -1"
        @keydown="onGripKey($event, 'left')"
      >
        <span class="grip-pill grip-pill-v" />
      </div>
      <div
        class="grip grip-corner absolute left-0 top-0 z-30 size-6 -translate-x-1/2 -translate-y-1/2 cursor-nwse-resize touch-none"
        role="separator"
        :aria-label="$t('widget.resizeTopLeft')"
        :tabindex="focusWithin ? 0 : -1"
        @keydown="onGripKey($event, 'top-left')"
        @pointerdown.stop="start($event, 'resize', 'top-left')"
      >
        <span class="grip-dot" />
      </div>
      <div
        class="grip grip-corner absolute right-0 top-0 z-30 size-6 -translate-y-1/2 translate-x-1/2 cursor-nesw-resize touch-none"
        role="separator"
        :aria-label="$t('widget.resizeTopRight')"
        :tabindex="focusWithin ? 0 : -1"
        @keydown="onGripKey($event, 'top-right')"
        @pointerdown.stop="start($event, 'resize', 'top-right')"
      >
        <span class="grip-dot" />
      </div>
      <div
        class="grip grip-corner absolute bottom-0 left-0 z-30 size-6 -translate-x-1/2 translate-y-1/2 cursor-nesw-resize touch-none"
        role="separator"
        :aria-label="$t('widget.resizeBottomLeft')"
        :tabindex="focusWithin ? 0 : -1"
        @keydown="onGripKey($event, 'bottom-left')"
        @pointerdown.stop="start($event, 'resize', 'bottom-left')"
      >
        <span class="grip-dot" />
      </div>
      <div
        class="grip grip-corner absolute bottom-0 right-0 z-30 size-6 translate-x-1/2 translate-y-1/2 cursor-nwse-resize touch-none"
        role="separator"
        :aria-label="$t('widget.resizeBottomRight')"
        :tabindex="focusWithin ? 0 : -1"
        @keydown="onGripKey($event, 'bottom-right')"
        @pointerdown.stop="start($event, 'resize', 'bottom-right')"
      >
        <span class="grip-dot" />
      </div>
    </template>

    <!-- Reflow (small screens): heights are the flow's one free axis, so only the
         bottom grip remains — always visible (touch has no hover).
         `isTiled` has to be repeated here: this is the `v-else` of the block
         above, so excluding tiles there would otherwise fall straight through
         to this grip. -->
    <template v-else-if="!isLocked && !expanded && !isTiled">
      <div
        class="grip grip-h grip-always absolute inset-x-0 bottom-0 z-20 flex h-5 translate-y-1/2 cursor-row-resize touch-none items-center justify-center"
        role="separator"
        aria-orientation="horizontal"
        :aria-label="$t('widget.resizeBottom')"
        @pointerdown.stop="start($event, 'resize', 'bottom')"
      >
        <span class="grip-pill grip-pill-h" />
      </div>
    </template>

    <!-- Link port: a small rhombus straddling the bottom-centre edge (half inside,
         half outside the widget). Drag it onto another widget to connect them.
         Rendered OUTSIDE the clipping shell so its lower half isn't cut off. -->
    <UTooltip v-if="canLink" :text="$t('widget.dragToLink')">
      <div
        class="absolute bottom-0 left-1/2 z-30 size-2 -translate-x-1/2 translate-y-1/2 rotate-45 cursor-crosshair touch-none rounded-[2px] border border-primary bg-elevated shadow-sm transition-opacity"
        :class="linkDragging
          ? 'bg-primary opacity-100'
          : wired
            ? 'opacity-60 group-hover:opacity-100'
            : 'opacity-0 group-hover:opacity-100 pointer-coarse:opacity-100'"
        :aria-label="$t('widget.dragToLink')"
        @pointerdown="onLinkPortDown"
        @click.stop
      >
        <!-- Keyed on the delivery time, so each one re-creates the element and the
             one-shot animation plays again; nothing animates while wires are quiet. -->
        <span v-if="wired && wireInAt" :key="wireInAt" class="wire-ping" aria-hidden="true" />
      </div>
    </UTooltip>

    <UiContextMenu :open="menuOpen" :x="menuX" :y="menuY" :items="menuItems" :show-report-bug="false" @close="closeMenu" />

    <LazyPhonesPhoneCloseDialog
      v-if="phoneId"
      :open="phoneCloseOpen"
      :phone-id="phoneId"
      @update:open="phoneCloseOpen = $event"
      @keep="emit('remove')"
      @deleted="onPhoneDeleted"
    />

    <!-- Gesture shield: while dragging/resizing, a full-screen layer above every
         widget iframe keeps pointer events flowing to `window`, so the move never
         stalls when the cursor crosses a sandboxed iframe (smooth, not laggy). -->
    <Teleport to="body">
      <div v-if="interacting" class="fixed inset-0 z-[100]" :style="{ cursor }" />
    </Teleport>
  </div>
</template>

<style scoped>
/* ---- Wire ping --------------------------------------------------------------
   One-shot: a wire delivered into this widget. Inherits the port's rotation, so it
   reads as the diamond itself flashing outward. */
.wire-ping {
  position: absolute;
  inset: -1px;
  border-radius: 2px;
  background: var(--ui-primary);
  pointer-events: none;
  animation: wire-ping 0.7s ease-out forwards;
}

@keyframes wire-ping {
  0% { transform: scale(1); opacity: 0.9; }
  100% { transform: scale(3.2); opacity: 0; }
}

@keyframes wire-ping-fade {
  0% { opacity: 0.9; }
  100% { opacity: 0; }
}

@media (prefers-reduced-motion: reduce) {
  .wire-ping { animation-name: wire-ping-fade; }
}

/* ---- Resize grips ---------------------------------------------------------
   The strip is the (generous) hit area; the pill/dot inside is what's drawn.
   Both fade in with the box's hover and saturate under the pointer. */
.grip-pill,
.grip-dot {
  display: block;
  border-radius: 9999px;
  background: color-mix(in oklch, var(--ui-text-dimmed) 55%, transparent);
  opacity: 0;
  transition: opacity 0.15s ease, background-color 0.15s ease, transform 0.15s ease;
}

.grip-pill-h {
  height: 3px;
  width: 2rem;
}

.grip-pill-v {
  width: 3px;
  height: 2rem;
}

.grip-dot {
  position: absolute;
  inset: 0;
  margin: auto;
  height: 7px;
  width: 7px;
}

/* Hovering anywhere on the widget surfaces every grip faintly… */
.group:hover .grip-pill,
.group:hover .grip-dot,
.grip-always .grip-pill {
  opacity: 0.55;
}

/* …and the one under the pointer becomes the accent, slightly enlarged. */
.grip:hover .grip-pill,
.grip:hover .grip-dot {
  opacity: 1;
  background: var(--ui-primary);
  transform: scale(1.15);
}

/* A phone widget IS the handset: no box behind it, the header only on hover. */
.widget-shell--phone {
  background: transparent;
  border-width: 0;
  box-shadow: none;
  backdrop-filter: none;
}

/* A keyboard-focused grip reads like a hovered one (grips are invisible at rest). */
.grip:focus-visible {
  outline: none;
}
.grip:focus-visible .grip-pill,
.grip:focus-visible .grip-dot {
  opacity: 1;
  background: var(--ui-primary);
  transform: scale(1.15);
}

/* Touch has no hover: keep the grips permanently visible there. */
@media (pointer: coarse) {
  .grip-pill,
  .grip-dot {
    opacity: 0.55;
  }
}

/* ---- Layout choreography ---------------------------------------------------
   Two marks the store sets while something (the Copilot, the Arrange tool) is
   composing the screen. They are pure paint: the geometry itself still moves on
   the box's own left/top/width/height transition, so a drag can interrupt at any
   frame. Both auto-expire — see useLayoutChoreography. */

/* Gliding to a composed slot: a soft accent edge travels with the box, so the
   eye can follow which cards the arrangement is moving. The longer, springier
   easing here overrides the default glide for exactly this moment. */
.widget-box--arranging {
  transition-duration: 560ms !important;
  transition-timing-function: cubic-bezier(0.22, 1, 0.36, 1) !important;
}

/* A window sits on the dashboard rather than in the seam. The z-index does
   the stacking; the shadow is what makes the lift readable. */
.widget-box--window > :first-child {
  box-shadow:
    0 18px 44px -16px rgb(0 0 0 / 0.45),
    0 6px 16px -8px rgb(0 0 0 / 0.28);
}

.widget-box--arranging > :first-child {
  border-color: color-mix(in oklch, var(--ui-primary) 55%, var(--ui-border));
  box-shadow: 0 0 0 1px color-mix(in oklch, var(--ui-primary) 30%, transparent),
    0 10px 34px -18px color-mix(in oklch, var(--ui-primary) 70%, transparent);
}

/* Just built: the box condenses into place — the canvas-scale mirror of the
   composer's vanish-on-send and of the code window's line materialize. */
.widget-box--arriving > :first-child {
  animation: widget-box-arrive 0.72s cubic-bezier(0.22, 1, 0.36, 1) both;
}

@keyframes widget-box-arrive {
  0% {
    opacity: 0;
    transform: scale(0.94);
    filter: blur(6px);
  }
  55% {
    opacity: 1;
    transform: scale(1.005);
    filter: blur(0);
  }
  100% {
    opacity: 1;
    transform: none;
    filter: blur(0);
  }
}

/* Waiting for its flyer (useSiteLaunch): the box exists and its runtime is already
   loading the page, but it is not painted until the card travelling toward it
   lands — that is what stops the same site being visible twice mid-flight.
   Opacity, NOT display/visibility: the box must keep participating in layout so
   the flyer can measure the true destination rect and so neighbours re-tile while
   it flies. Self-expires via LAND_MS if the flight never finishes. */
.widget-box--landing > :first-child {
  opacity: 0;
  pointer-events: none;
}

/* The handoff. Opacity only — see markSettling for why this is not the arrive
   animation. */
.widget-box--settling > :first-child {
  animation: widget-box-settle 0.16s cubic-bezier(0.22, 1, 0.36, 1) both;
}

@keyframes widget-box-settle {
  from {
    opacity: 0;
  }
  to {
    opacity: 1;
  }
}

/* Parked over a screen tab / workspace square: the box pulls back and dims, so
   the destination's highlight is what the eye follows. */
.widget-box--leaving {
  transform: scale(0.965);
  opacity: 0.72;
  transition: transform 0.16s ease-out, opacity 0.16s ease-out;
}

.widget-box--closing {
  pointer-events: none;
}

.widget-box--closing > :first-child {
  animation: widget-box-close 0.18s cubic-bezier(0.4, 0, 1, 1) both;
}

@keyframes widget-box-close {
  to {
    opacity: 0;
    transform: scale(0.88) translateY(8px);
    filter: blur(3px);
  }
}

@media (prefers-reduced-motion: reduce) {
  .widget-box--closing > :first-child {
    animation: none;
  }

  .widget-box--leaving {
    transform: none;
    transition: none;
  }

  .widget-box--arriving > :first-child {
    animation: none;
  }

  /* No flyer runs under reduced motion (useSiteLaunch bails before animating), so
     the box must never be left hidden waiting for one. */
  .widget-box--landing > :first-child {
    opacity: 1;
  }

  .widget-box--settling > :first-child {
    animation: none;
  }

  .widget-box--arranging {
    transition-duration: 0ms !important;
  }

  .grip-pill,
  .grip-dot {
    transition: none;
  }

  .grip:hover .grip-pill,
  .grip:hover .grip-dot {
    transform: none;
  }
}
</style>

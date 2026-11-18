<script setup lang="ts">
// One whiteboard board element on the canvas: freeform annotation (text, sticky
// note, shape, line/arrow) rendered NATIVELY — no widget record, no sandbox
// iframe. It overlaps widgets and siblings freely (no drag collision) and
// paints under or above the widget boxes via `element.above`. Geometry is
// fraction-based like widgets; all mutations go through useDashboards so they
// persist / sync / undo with the rest of the layout.
import type { BoardElement } from '~/utils/dashboard/boardElement'
import {
  BOARD_ELEMENT_DIRS,
  BOARD_FONT_SIZES,
  BOARD_NOTE_COLORS,
  BOARD_PALETTE,
  BOARD_THICKNESS,
  isBoardMediaKind
} from '~/utils/dashboard/boardElement'
import {
  DASHBOARD_IMAGE_ACCEPT,
  DASHBOARD_VIDEO_ACCEPT,
  isDashboardImageFile,
  isDashboardVideoFile
} from '~/utils/dashboard/mediaInput'
import { notify } from '~/utils/notify'

const props = defineProps<{
  element: BoardElement
  dashboardId: string
  /** Dashboard-wide lock (screen is read-only). */
  locked?: boolean
  selected: boolean
  /** Enter text-edit mode as soon as the box mounts (a freshly inserted element). */
  autoEdit?: boolean
}>()

const emit = defineEmits<{ select: [] }>()

const { t } = useI18n({ useScope: 'global' })
const canvas = useCanvasContext()
const { updateBoardElement, removeBoardElement, beginGesture, endGesture } = useDashboards()
const auth = useAuth()
const { openAuth } = useAuthModal()
const { uploadDashboardImage } = useDashboardImageUpload()
const { arranging } = useLayoutChoreography()

const isText = computed(() => props.element.kind === 'text' || props.element.kind === 'note')
const isMedia = computed(() => isBoardMediaKind(props.element.kind))
const isShape = computed(() => props.element.kind === 'rect' || props.element.kind === 'ellipse')
const isLinear = computed(() => props.element.kind === 'line' || props.element.kind === 'arrow')
const hasSrc = computed(() => !!(props.element.src ?? '').trim())
/** Nothing on this element may move/resize/edit (screen or element lock). */
const frozen = computed(() => !!props.locked || !!props.element.locked)
/** Live drag/resize — kills the glide transition so the pointer stays glued. */
const interacting = ref(false)
const isArranging = computed(() => !interacting.value && arranging.value.includes(props.element.id))
const mediaUploading = ref(false)
// Native <video controls> steal pointer events and block canvas drag. Default:
// video is pointer-inert; a small bottom button reveals controls, which auto-
// collapse after a short idle so the frame stays movable again.
const videoEl = ref<HTMLVideoElement | null>(null)
const videoPlaying = ref(false)
const videoControlsOpen = ref(false)
const videoLoop = ref(false)
const videoMuted = ref(false)
const VIDEO_CONTROLS_IDLE_MS = 2500
let videoControlsIdleTimer: ReturnType<typeof setTimeout> | null = null

function clearVideoControlsIdle() {
  if (videoControlsIdleTimer != null) {
    clearTimeout(videoControlsIdleTimer)
    videoControlsIdleTimer = null
  }
}

function closeVideoControls() {
  clearVideoControlsIdle()
  videoControlsOpen.value = false
}

function bumpVideoControlsActivity() {
  if (!videoControlsOpen.value) return
  clearVideoControlsIdle()
  videoControlsIdleTimer = setTimeout(closeVideoControls, VIDEO_CONTROLS_IDLE_MS)
}

function openVideoControls() {
  videoControlsOpen.value = true
  bumpVideoControlsActivity()
}

function onVideoPointerDown(e: PointerEvent) {
  if (!videoControlsOpen.value) return
  // Keep the drag gesture off the root while scrubbing / using native controls.
  e.stopPropagation()
  bumpVideoControlsActivity()
}

function onVideoPlay() {
  videoPlaying.value = true
  bumpVideoControlsActivity()
}
function onVideoPause() {
  videoPlaying.value = false
  bumpVideoControlsActivity()
}
function onVideoVolumeChange() {
  const el = videoEl.value
  if (el) videoMuted.value = el.muted || el.volume === 0
  bumpVideoControlsActivity()
}
function toggleVideoLoop() {
  videoLoop.value = !videoLoop.value
  if (videoEl.value) videoEl.value.loop = videoLoop.value
}
function toggleVideoMute() {
  const el = videoEl.value
  videoMuted.value = !videoMuted.value
  if (el) el.muted = videoMuted.value
}
async function toggleVideoPlayback() {
  const el = videoEl.value
  if (!el) return
  if (!el.paused) {
    el.pause()
    return
  }
  try {
    await el.play()
  } catch {
    // Some browsers reject unmuted play outside a clean user-activation chain;
    // retry muted (then restore) before surfacing failure.
    const wasMuted = el.muted
    try {
      el.muted = true
      await el.play()
      el.muted = wasMuted
    } catch {
      el.muted = wasMuted
      notify({ level: 'error', title: t('widget.board.playVideoError'), force: true })
    }
  }
}
watch(() => props.selected, (selected) => {
  if (!selected) {
    videoEl.value?.pause()
    closeVideoControls()
  }
})
onBeforeUnmount(closeVideoControls)

const videoChromeVisible = computed(() =>
  videoPlaying.value ? 'opacity-0 group-hover/board:opacity-100' : ''
)

// Reflowing (a phone, or a canvas too narrow for the free layout), the stack
// engine owns this element's geometry exactly as it owns a widget box's: it gets
// a row of the flow, and its canvas fractions — which describe a desktop layout
// nobody is looking at — say nothing here.
const flowRect = computed(() => (canvas.reflow.value ? canvas.reflowRects.value.get(props.element.id) ?? null : null))
/** Laid out by the stack, so this element's own move/resize gestures are off:
 *  they write canvas fractions, which would move it on a DESKTOP while it sat
 *  still here. Rearranging on a phone goes through the stack (mobileOrder). */
const stacked = computed(() => !!flowRect.value)

const box = computed(() => {
  const r = flowRect.value
  if (r) return { x: r.x, y: r.y, w: r.w, h: r.h }
  const s = canvas.size.value
  return {
    x: props.element.fx * s.w,
    y: props.element.fy * s.h,
    w: props.element.fw * s.w,
    h: props.element.fh * s.h
  }
})

// Canvas boxes (widgets, groups, joins) paint at z 10 (resting) … 48 (raised);
// the annotation layer slots under them at 5 or over resting boxes at 45
// (still below a raised overlay and the z-50 shields). A selected element
// surfaces above resting widgets so its outline and toolbar stay visible.
const zIndex = computed(() => (props.selected ? 46 : props.element.above ? 45 : 5))

const ink = computed(() =>
  props.element.kind === 'note' ? '#1f2937' : props.element.color || 'var(--ui-text, #334155)'
)
const fontSize = computed(() => props.element.fontSize ?? 16)
const thickness = computed(() => props.element.thickness ?? 2)
const hasContent = computed(() => !!(props.element.content ?? '').trim())

function patch(p: Partial<Omit<BoardElement, 'id' | 'kind'>>, withSnapshot = true) {
  updateBoardElement(props.dashboardId, props.element.id, p, { withSnapshot })
}

// ---- Move / resize gesture --------------------------------------------------
// Plain pointer-capture drag: no collision, no swap — annotations overlap by
// design. beginGesture() on first real movement makes the whole drag one undo
// step; per-frame writes skip the snapshot. Media uses the same 8-edge resize
// model as widgets (generous hit strips on every side/corner).
const MIN_W_PX = 36
const MIN_H_PX = 24
const MIN_MEDIA_W_PX = 80
const MIN_MEDIA_H_PX = 60
const DRAG_THRESHOLD_PX = 3

type BoardResizeEdge =
  | 'top' | 'right' | 'bottom' | 'left'
  | 'top-left' | 'top-right' | 'bottom-left' | 'bottom-right'

interface Gesture {
  mode: 'move' | 'resize'
  edge: BoardResizeEdge
  startX: number
  startY: number
  fx: number
  fy: number
  fw: number
  fh: number
  moved: boolean
}
let gesture: Gesture | null = null

// rAF-coalesced like useWidgetDrag.ts: a raw pointermove can fire several times
// per frame, and each one was writing straight into the persisted dashboard tree.
let moveRaf: number | null = null
let pendingPatch: Partial<Omit<BoardElement, 'id' | 'kind'>> | null = null

function flushMove() {
  moveRaf = null
  if (!pendingPatch) return
  const next = pendingPatch
  pendingPatch = null
  patch(next, false)
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.min(Math.max(v, lo), hi)
}
// On a scroll-enabled axis the element may live past the viewport, up to the
// current content extent; otherwise the canvas edge is the wall.
function maxFx(): number {
  const s = canvas.size.value
  return canvas.allowXScroll.value && s.w ? Math.max(1, canvas.contentSize.value.w / s.w) : 1
}
function maxFy(): number {
  const s = canvas.size.value
  return canvas.allowYScroll.value && s.h ? Math.max(1, canvas.contentSize.value.h / s.h) : 1
}

function startGesture(e: PointerEvent, mode: Gesture['mode'], edge: BoardResizeEdge = 'bottom-right') {
  if (frozen.value || stacked.value || editing.value || e.button !== 0) return
  interacting.value = true
  gesture = {
    mode,
    edge,
    startX: e.clientX,
    startY: e.clientY,
    fx: props.element.fx,
    fy: props.element.fy,
    fw: props.element.fw,
    fh: props.element.fh,
    moved: false
  }
  ;(e.currentTarget as HTMLElement).setPointerCapture(e.pointerId)
}

// Click-to-edit bookkeeping: a plain click on an ALREADY selected element opens
// text editing (select first, then click again to type — the whiteboard idiom).
// The pointerdown records whether the element was selected before this press,
// and any real drag movement cancels the pending edit.
let downWasSelected = false
let dragMoved = false

function onRootPointerDown(e: PointerEvent) {
  downWasSelected = props.selected
  dragMoved = false
  emit('select')
  const target = e.target as HTMLElement | null
  if (target?.closest('[data-board-tool]') || target?.closest('[data-board-grip]')) return
  // Media otherwise paints the browser's blue text/image selection while dragging.
  // Never while stacked: there is no drag to protect there, and swallowing the
  // pointerdown default would stop a finger from scrolling the phone stack.
  if (isMedia.value && !stacked.value) {
    e.preventDefault()
    window.getSelection()?.removeAllRanges()
  }
  startGesture(e, 'move')
}

function onRootClick() {
  if (frozen.value || editing.value || dragMoved || !downWasSelected || isMedia.value) return
  startEdit()
}

function onResizePointerDown(e: PointerEvent, edge: BoardResizeEdge = 'bottom-right') {
  downWasSelected = false
  dragMoved = false
  emit('select')
  startGesture(e, 'resize', edge)
}

function onPointerMove(e: PointerEvent) {
  if (!gesture) return
  const s = canvas.size.value
  if (!s.w || !s.h) return
  const dxPx = e.clientX - gesture.startX
  const dyPx = e.clientY - gesture.startY
  if (!gesture.moved) {
    if (Math.abs(dxPx) + Math.abs(dyPx) < DRAG_THRESHOLD_PX) return
    gesture.moved = true
    dragMoved = true
    beginGesture()
  }
  const dx = dxPx / s.w
  const dy = dyPx / s.h
  if (gesture.mode === 'move') {
    pendingPatch = {
      fx: clamp(gesture.fx + dx, 0, Math.max(0, maxFx() - props.element.fw)),
      fy: clamp(gesture.fy + dy, 0, Math.max(0, maxFy() - props.element.fh))
    }
  } else {
    const minFw = (isMedia.value ? MIN_MEDIA_W_PX : MIN_W_PX) / s.w
    const minFh = (isMedia.value ? MIN_MEDIA_H_PX : MIN_H_PX) / s.h
    const edge = gesture.edge
    const movesLeft = edge === 'left' || edge === 'top-left' || edge === 'bottom-left'
    const movesRight = edge === 'right' || edge === 'top-right' || edge === 'bottom-right'
    const movesTop = edge === 'top' || edge === 'top-left' || edge === 'top-right'
    const movesBottom = edge === 'bottom' || edge === 'bottom-left' || edge === 'bottom-right'

    let left = gesture.fx
    let top = gesture.fy
    let right = gesture.fx + gesture.fw
    let bottom = gesture.fy + gesture.fh

    if (movesLeft) left = clamp(gesture.fx + dx, 0, right - minFw)
    if (movesRight) right = clamp(gesture.fx + gesture.fw + dx, left + minFw, maxFx())
    if (movesTop) top = clamp(gesture.fy + dy, 0, bottom - minFh)
    if (movesBottom) bottom = clamp(gesture.fy + gesture.fh + dy, top + minFh, maxFy())

    pendingPatch = {
      fx: left,
      fy: top,
      fw: Math.max(minFw, right - left),
      fh: Math.max(minFh, bottom - top)
    }
  }
  if (moveRaf == null) moveRaf = requestAnimationFrame(flushMove)
}

function onPointerUp() {
  // Apply the final geometry synchronously so the gesture ends on the exact
  // release position, not the last frame's coalesced value.
  if (moveRaf != null) {
    cancelAnimationFrame(moveRaf)
    flushMove()
  }
  if (gesture?.moved) endGesture()
  gesture = null
  interacting.value = false
}

// ---- Text editing -----------------------------------------------------------
// Double-click enters edit mode (drag is suspended); blur leaves it. The
// contenteditable node is written manually — never rebound while editing — so
// the caret survives the per-keystroke store writes.
const editing = ref(false)
const textEl = ref<HTMLElement | null>(null)

function startEdit() {
  if (frozen.value || editing.value || isMedia.value) return
  // One undo point before the typing burst (content writes skip snapshots).
  patch({}, true)
  editing.value = true
  nextTick(() => {
    const n = textEl.value
    if (!n) return
    n.focus()
    const sel = window.getSelection()
    if (sel) {
      sel.selectAllChildren(n)
      sel.collapseToEnd()
    }
  })
}

async function replaceMedia() {
  if (frozen.value || !isMedia.value || mediaUploading.value) return
  const userId = auth.userId.value
  if (!userId) {
    if (!auth.isAuthenticated.value) {
      openAuth('email')
      notify({ level: 'info', title: t('widget.imageDropSignIn'), force: true })
    }
    return
  }
  const kind = props.element.kind as 'image' | 'video'
  const file = await new Promise<File | null>((resolve) => {
    const input = document.createElement('input')
    input.type = 'file'
    input.accept = kind === 'image' ? DASHBOARD_IMAGE_ACCEPT : DASHBOARD_VIDEO_ACCEPT
    input.onchange = () => resolve(input.files?.[0] ?? null)
    input.addEventListener('cancel', () => resolve(null), { once: true })
    input.click()
  })
  if (!file) return
  const ok = kind === 'image' ? isDashboardImageFile(file) : isDashboardVideoFile(file)
  if (!ok) {
    notify({ level: 'warn', title: t('widget.board.mediaUnsupported'), force: true })
    return
  }
  mediaUploading.value = true
  try {
    const src = await uploadDashboardImage(file, userId)
    patch({ src })
  } catch {
    notify({ level: 'error', title: t('widget.imageDropUploadError'), force: true })
  } finally {
    mediaUploading.value = false
  }
}

function onTextInput() {
  if (textEl.value) patch({ content: textEl.value.innerText }, false)
}

function stopEdit() {
  editing.value = false
}

function onTextKeydown(e: KeyboardEvent) {
  if (e.key === 'Escape') {
    e.stopPropagation()
    textEl.value?.blur()
  }
}

// Reflect external content changes (undo, another device) into the DOM — but
// never while this user is typing in it.
function syncTextNode() {
  const n = textEl.value
  const content = props.element.content ?? ''
  if (n && !editing.value && n.innerText !== content) n.innerText = content
}
watch(() => props.element.content, syncTextNode)
watch(textEl, syncTextNode)

// A freshly inserted text/shape element goes straight into typing — no
// double-click hunt. Media skips this (nothing to type).
onMounted(() => {
  if (props.autoEdit && !frozen.value && !isMedia.value) startEdit()
})

// ---- Style controls ---------------------------------------------------------
function stepFontSize(delta: number) {
  patch({ fontSize: clamp(fontSize.value + delta * BOARD_FONT_SIZES.step, BOARD_FONT_SIZES.min, BOARD_FONT_SIZES.max) })
}
function stepThickness(delta: number) {
  patch({ thickness: clamp(thickness.value + delta * BOARD_THICKNESS.step, BOARD_THICKNESS.min, BOARD_THICKNESS.max) })
}
function rotateDir() {
  const dir = props.element.dir ?? 'h'
  patch({ dir: BOARD_ELEMENT_DIRS[(BOARD_ELEMENT_DIRS.indexOf(dir) + 1) % BOARD_ELEMENT_DIRS.length] })
}
const swatches = computed(() => (props.element.kind === 'note' ? BOARD_NOTE_COLORS : BOARD_PALETTE))

// ---- SVG geometry -----------------------------------------------------------
const shapePad = computed(() => Math.max(8, thickness.value))
const linePts = computed(() => {
  const { w, h } = box.value
  const pad = Math.max(10, thickness.value * 3)
  let p: { x1: number, y1: number, x2: number, y2: number }
  switch (props.element.dir ?? 'h') {
    case 'v': p = { x1: w / 2, y1: pad, x2: w / 2, y2: h - pad }; break
    case 'dd': p = { x1: pad, y1: pad, x2: w - pad, y2: h - pad }; break
    case 'du': p = { x1: pad, y1: h - pad, x2: w - pad, y2: pad }; break
    default: p = { x1: pad, y1: h / 2, x2: w - pad, y2: h / 2 }
  }
  // `reverse` puts the arrowhead on the other end.
  return props.element.reverse ? { x1: p.x2, y1: p.y2, x2: p.x1, y2: p.y1 } : p
})
// A note's picture/clip sits on the paper above the text.
const noteMedia = computed(() => (props.element.kind === 'note' ? props.element.media : undefined))
const markerId = computed(() => `bd-ah-${props.element.id}`)
</script>

<template>
  <div
    class="group/board absolute"
    :class="[
      frozen || stacked || editing ? '' : 'cursor-move',
      // Keep media drags clean — no native blue text/image selection flash.
      isMedia || !editing ? 'select-none' : '',
      interacting ? '' : 'transition-[left,top,width,height] duration-300 ease-in-out',
      isArranging ? 'board-element--arranging' : ''
    ]"
    :style="{
      left: `${box.x}px`,
      top: `${box.y}px`,
      width: `${box.w}px`,
      height: `${box.h}px`,
      zIndex
    }"
    @pointerdown="onRootPointerDown"
    @pointermove="onPointerMove"
    @pointerup="onPointerUp"
    @pointercancel="onPointerUp"
    @click="onRootClick"
    @dblclick.stop="element.kind === 'video' ? toggleVideoPlayback() : startEdit()"
    @contextmenu.stop.prevent="emit('select')"
    @dragstart.prevent
  >
    <!-- Selection / hover outline -->
    <div
      class="pointer-events-none absolute inset-0 rounded-lg transition"
      :class="selected ? 'ring-2 ring-primary/70' : 'group-hover/board:ring-1 group-hover/board:ring-primary/30'"
    />

    <!-- Note paper -->
    <div
      v-if="element.kind === 'note'"
      class="absolute inset-0 rounded-lg shadow-sm"
      :style="{ background: element.color || '#fef08a' }"
    />

    <!-- Uploaded image / video -->
    <div
      v-if="isMedia"
      class="absolute inset-0 overflow-hidden rounded-lg bg-muted/40 select-none"
      @dragstart.prevent
    >
      <img
        v-if="element.kind === 'image' && hasSrc"
        :src="element.src"
        alt=""
        class="board-media pointer-events-none h-full w-full object-contain"
        draggable="false"
      >
      <template v-else-if="element.kind === 'video' && hasSrc">
        <video
          ref="videoEl"
          :src="element.src"
          class="board-media h-full w-full object-contain"
          :class="videoControlsOpen ? 'pointer-events-auto' : 'pointer-events-none'"
          :controls="videoControlsOpen"
          :loop="videoLoop"
          :muted="videoMuted"
          playsinline
          preload="auto"
          draggable="false"
          @dragstart.prevent
          @play="onVideoPlay"
          @pause="onVideoPause"
          @ended="onVideoPause"
          @pointerdown="onVideoPointerDown"
          @pointermove="bumpVideoControlsActivity"
          @click="bumpVideoControlsActivity"
          @seeking="bumpVideoControlsActivity"
          @seeked="bumpVideoControlsActivity"
          @volumechange="onVideoVolumeChange"
        />
        <!-- Quick play when the native bar is collapsed. -->
        <button
          v-if="!videoControlsOpen"
          type="button"
          data-board-tool
          class="absolute left-1/2 top-1/2 z-10 flex size-12 -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full bg-black/60 text-white shadow-md backdrop-blur-sm transition hover:bg-black/75"
          :class="videoChromeVisible"
          :aria-label="videoPlaying ? t('widget.board.pauseVideo') : t('widget.board.playVideo')"
          @pointerdown.stop
          @click.stop="toggleVideoPlayback()"
        >
          <UIcon :name="videoPlaying ? 'i-lucide-pause' : 'i-lucide-play'" class="size-6" :class="videoPlaying ? '' : 'translate-x-0.5'" />
        </button>
        <!-- Bottom chrome: controls / loop / mute — same hover fade as play. -->
        <div
          v-if="!videoControlsOpen"
          data-board-tool
          class="absolute bottom-2 left-1/2 z-10 flex -translate-x-1/2 items-center gap-1 transition"
          :class="videoChromeVisible"
          @pointerdown.stop
        >
          <button
            type="button"
            class="flex h-7 items-center gap-1 rounded-full bg-black/60 px-2.5 text-white shadow-md backdrop-blur-sm transition hover:bg-black/75"
            :aria-label="t('widget.board.videoControls')"
            @click.stop="openVideoControls()"
          >
            <UIcon name="i-lucide-sliders-horizontal" class="size-3.5" />
            <span class="text-[11px] font-medium leading-none">{{ t('widget.board.videoControls') }}</span>
          </button>
          <button
            type="button"
            class="flex size-7 items-center justify-center rounded-full bg-black/60 text-white shadow-md backdrop-blur-sm transition hover:bg-black/75"
            :class="videoLoop ? 'border border-dashed border-neutral-400/80' : ''"
            :aria-label="videoLoop ? t('widget.board.videoLoopOff') : t('widget.board.videoLoopOn')"
            :aria-pressed="videoLoop"
            @click.stop="toggleVideoLoop()"
          >
            <UIcon name="i-lucide-repeat" class="size-3.5" />
          </button>
          <button
            type="button"
            class="flex size-7 items-center justify-center rounded-full bg-black/60 text-white shadow-md backdrop-blur-sm transition hover:bg-black/75"
            :aria-label="videoMuted ? t('widget.board.videoUnmute') : t('widget.board.videoMute')"
            :aria-pressed="videoMuted"
            @click.stop="toggleVideoMute()"
          >
            <UIcon :name="videoMuted ? 'i-lucide-volume-x' : 'i-lucide-volume-2'" class="size-3.5" />
          </button>
        </div>
      </template>
      <div
        v-else
        class="flex h-full w-full items-center justify-center text-muted"
      >
        <UIcon :name="element.kind === 'video' ? 'i-lucide-video' : 'i-lucide-image'" class="size-8 opacity-50" />
      </div>
    </div>

    <!-- Shape / line drawing -->
    <svg v-else-if="!isText" class="absolute inset-0 h-full w-full" aria-hidden="true">
      <rect
        v-if="element.kind === 'rect'"
        :x="shapePad"
        :y="shapePad"
        :width="Math.max(1, box.w - 2 * shapePad)"
        :height="Math.max(1, box.h - 2 * shapePad)"
        rx="8"
        :style="{ stroke: ink, fill: ink, fillOpacity: element.filled ? 0.18 : 0, strokeWidth: thickness }"
      />
      <ellipse
        v-else-if="element.kind === 'ellipse'"
        :cx="box.w / 2"
        :cy="box.h / 2"
        :rx="Math.max(1, box.w / 2 - shapePad)"
        :ry="Math.max(1, box.h / 2 - shapePad)"
        :style="{ stroke: ink, fill: ink, fillOpacity: element.filled ? 0.18 : 0, strokeWidth: thickness }"
      />
      <template v-else>
        <defs v-if="element.kind === 'arrow'">
          <marker :id="markerId" markerWidth="7" markerHeight="6" refX="5.5" refY="3" orient="auto">
            <path d="M0,0 L6,3 L0,6 z" :style="{ fill: ink }" />
          </marker>
        </defs>
        <line
          :x1="linePts.x1"
          :y1="linePts.y1"
          :x2="linePts.x2"
          :y2="linePts.y2"
          stroke-linecap="round"
          :marker-end="element.kind === 'arrow' ? `url(#${markerId})` : undefined"
          :style="{ stroke: ink, strokeWidth: thickness }"
        />
      </template>
    </svg>

    <!-- Text: fills the box (text / note), or a centred label (shapes / lines) -->
    <!-- Note media: picture or clip on the paper, text below it -->
    <div
      v-if="noteMedia"
      class="pointer-events-none absolute inset-x-2 top-2 h-[52%] overflow-hidden rounded-md bg-black/5"
    >
      <img
        v-if="noteMedia.kind === 'image'"
        :src="noteMedia.src"
        alt=""
        class="h-full w-full object-cover"
        draggable="false"
      >
      <video
        v-else
        :src="noteMedia.src"
        class="h-full w-full object-cover"
        muted
        loop
        autoplay
        playsinline
      />
    </div>
    <div
      v-if="isText"
      class="absolute inset-x-0 bottom-0"
      :class="[element.kind === 'note' ? 'p-3' : 'p-2.5', noteMedia ? 'top-[54%]' : 'top-0']"
    >
      <div
        ref="textEl"
        class="h-full w-full overflow-auto whitespace-pre-wrap break-words outline-none"
        :class="editing ? 'cursor-text select-text' : 'pointer-events-none select-none'"
        :contenteditable="editing"
        spellcheck="false"
        :style="{ fontSize: `${fontSize}px`, lineHeight: 1.35, color: ink }"
        @input="onTextInput"
        @blur="stopEdit"
        @keydown="onTextKeydown"
      />
      <span
        v-if="!hasContent && !editing"
        class="pointer-events-none absolute left-2.5 top-2.5 opacity-40"
        :style="{ fontSize: `${fontSize}px`, color: ink }"
      >{{ t('widget.board.placeholder') }}</span>
    </div>
    <div
      v-else-if="!isMedia"
      class="pointer-events-none absolute inset-0 flex items-center justify-center"
    >
      <div
        ref="textEl"
        class="max-h-full overflow-hidden whitespace-pre-wrap break-words text-center outline-none"
        :class="[
          editing ? 'pointer-events-auto cursor-text select-text' : 'select-none',
          isLinear ? 'max-w-[85%] rounded-md px-2 py-0.5' : 'max-w-[calc(100%-2rem)]'
        ]"
        :contenteditable="editing"
        spellcheck="false"
        :style="{
          fontSize: `${fontSize}px`,
          lineHeight: 1.35,
          color: ink,
          background: isLinear && (hasContent || editing) ? 'var(--ui-bg, #ffffff)' : 'transparent'
        }"
        @input="onTextInput"
        @blur="stopEdit"
        @keydown="onTextKeydown"
      />
      <span
        v-if="!hasContent && !editing"
        class="pointer-events-none absolute opacity-0 transition-opacity group-hover/board:opacity-40"
        :class="selected ? 'opacity-40' : ''"
        :style="{ fontSize: `${fontSize}px`, color: ink }"
      >{{ t('widget.board.placeholder') }}</span>
    </div>

    <!-- Floating style toolbar (selected, screen unlocked) -->
    <div
      v-if="selected && !locked"
      data-board-tool
      class="absolute left-0 z-10 flex items-center gap-0.5 rounded-lg border border-default bg-elevated/90 px-1 py-0.5 shadow-sm backdrop-blur"
      :class="box.y < 48 ? 'top-full mt-1' : 'bottom-full mb-1'"
      @pointerdown.stop
      @click.stop
      @dblclick.stop
    >
      <template v-if="element.locked">
        <UTooltip :text="t('widget.board.unlock')">
          <UButton
            icon="i-lucide-lock-open"
            color="neutral"
            variant="ghost"
            size="xs"
            square
            :aria-label="t('widget.board.unlock')"
            @click="patch({ locked: false })"
          />
        </UTooltip>
      </template>
      <template v-else>
        <template v-if="!isMedia">
          <UTooltip :text="t('widget.board.smaller')">
            <UButton icon="i-lucide-a-arrow-down" color="neutral" variant="ghost" size="xs" square :aria-label="t('widget.board.smaller')" @click="stepFontSize(-1)" />
          </UTooltip>
          <UTooltip :text="t('widget.board.bigger')">
            <UButton icon="i-lucide-a-arrow-up" color="neutral" variant="ghost" size="xs" square :aria-label="t('widget.board.bigger')" @click="stepFontSize(1)" />
          </UTooltip>
          <UTooltip v-if="isShape" :text="t('widget.board.fill')">
            <UButton icon="i-lucide-paint-bucket" color="neutral" variant="ghost" size="xs" square :aria-label="t('widget.board.fill')" @click="patch({ filled: !element.filled })" />
          </UTooltip>
          <UTooltip v-if="isLinear" :text="t('widget.board.rotate')">
            <UButton icon="i-lucide-rotate-cw" color="neutral" variant="ghost" size="xs" square :aria-label="t('widget.board.rotate')" @click="rotateDir()" />
          </UTooltip>
          <template v-if="!isText">
            <UTooltip :text="t('widget.board.thinner')">
              <UButton icon="i-lucide-minus" color="neutral" variant="ghost" size="xs" square :aria-label="t('widget.board.thinner')" @click="stepThickness(-1)" />
            </UTooltip>
            <UTooltip :text="t('widget.board.thicker')">
              <UButton icon="i-lucide-plus" color="neutral" variant="ghost" size="xs" square :aria-label="t('widget.board.thicker')" @click="stepThickness(1)" />
            </UTooltip>
          </template>
          <span class="mx-0.5 h-4 w-px bg-default" />
          <button
            v-for="c in swatches"
            :key="c || 'theme'"
            type="button"
            class="size-3.5 shrink-0 rounded-full border border-default"
            :style="{ background: c || 'var(--ui-text, #334155)' }"
            :aria-label="t('widget.board.color')"
            @click="patch({ color: c })"
          />
          <span class="mx-0.5 h-4 w-px bg-default" />
        </template>
        <UTooltip
          v-if="element.kind === 'video' && hasSrc"
          :text="videoPlaying ? t('widget.board.pauseVideo') : t('widget.board.playVideo')"
        >
          <UButton
            :icon="videoPlaying ? 'i-lucide-pause' : 'i-lucide-play'"
            color="neutral"
            variant="ghost"
            size="xs"
            square
            :aria-label="videoPlaying ? t('widget.board.pauseVideo') : t('widget.board.playVideo')"
            @click="toggleVideoPlayback()"
          />
        </UTooltip>
        <UTooltip v-if="isMedia" :text="t('widget.board.replaceMedia')">
          <UButton
            icon="i-lucide-replace"
            color="neutral"
            variant="ghost"
            size="xs"
            square
            :loading="mediaUploading"
            :aria-label="t('widget.board.replaceMedia')"
            @click="replaceMedia()"
          />
        </UTooltip>
        <UTooltip :text="element.above ? t('widget.board.sendBelow') : t('widget.board.bringAbove')">
          <UButton
            :icon="element.above ? 'i-lucide-send-to-back' : 'i-lucide-bring-to-front'"
            color="neutral"
            variant="ghost"
            size="xs"
            square
            :aria-label="element.above ? t('widget.board.sendBelow') : t('widget.board.bringAbove')"
            @click="patch({ above: !element.above })"
          />
        </UTooltip>
        <UTooltip :text="t('widget.board.lock')">
          <UButton icon="i-lucide-lock" color="neutral" variant="ghost" size="xs" square :aria-label="t('widget.board.lock')" @click="patch({ locked: true })" />
        </UTooltip>
        <UTooltip :text="t('widget.board.delete')">
          <UButton
            icon="i-lucide-trash-2"
            color="error"
            variant="ghost"
            size="xs"
            square
            :aria-label="t('widget.board.delete')"
            @click="removeBoardElement(props.dashboardId, element.id)"
          />
        </UTooltip>
      </template>
    </div>

    <!-- Media: widget-style edge + corner grips (wide hit strips, visible pills).
         Hidden while stacked — the flow sizes the box, like WidgetBox's grips. -->
    <template v-if="isMedia && selected && !frozen && !stacked">
      <div
        data-board-grip
        class="grip grip-h grip-always absolute inset-x-0 top-0 z-20 flex h-4 -translate-y-1/2 cursor-row-resize touch-none items-center justify-center"
        role="separator"
        aria-orientation="horizontal"
        :aria-label="t('widget.resizeTop')"
        @pointerdown.stop="onResizePointerDown($event, 'top')"
        @pointermove="onPointerMove"
        @pointerup="onPointerUp"
        @pointercancel="onPointerUp"
      >
        <span class="grip-pill grip-pill-h" />
      </div>
      <div
        data-board-grip
        class="grip grip-v grip-always absolute inset-y-0 right-0 z-20 flex w-4 translate-x-1/2 cursor-col-resize touch-none items-center justify-center"
        role="separator"
        aria-orientation="vertical"
        :aria-label="t('widget.resizeRight')"
        @pointerdown.stop="onResizePointerDown($event, 'right')"
        @pointermove="onPointerMove"
        @pointerup="onPointerUp"
        @pointercancel="onPointerUp"
      >
        <span class="grip-pill grip-pill-v" />
      </div>
      <div
        data-board-grip
        class="grip grip-h grip-always absolute inset-x-0 bottom-0 z-20 flex h-4 translate-y-1/2 cursor-row-resize touch-none items-center justify-center"
        role="separator"
        aria-orientation="horizontal"
        :aria-label="t('widget.resizeBottom')"
        @pointerdown.stop="onResizePointerDown($event, 'bottom')"
        @pointermove="onPointerMove"
        @pointerup="onPointerUp"
        @pointercancel="onPointerUp"
      >
        <span class="grip-pill grip-pill-h" />
      </div>
      <div
        data-board-grip
        class="grip grip-v grip-always absolute inset-y-0 left-0 z-20 flex w-4 -translate-x-1/2 cursor-col-resize touch-none items-center justify-center"
        role="separator"
        aria-orientation="vertical"
        :aria-label="t('widget.resizeLeft')"
        @pointerdown.stop="onResizePointerDown($event, 'left')"
        @pointermove="onPointerMove"
        @pointerup="onPointerUp"
        @pointercancel="onPointerUp"
      >
        <span class="grip-pill grip-pill-v" />
      </div>
      <div
        data-board-grip
        class="grip grip-corner grip-always absolute left-0 top-0 z-30 size-6 -translate-x-1/2 -translate-y-1/2 cursor-nwse-resize touch-none"
        @pointerdown.stop="onResizePointerDown($event, 'top-left')"
        @pointermove="onPointerMove"
        @pointerup="onPointerUp"
        @pointercancel="onPointerUp"
      >
        <span class="grip-dot" />
      </div>
      <div
        data-board-grip
        class="grip grip-corner grip-always absolute right-0 top-0 z-30 size-6 -translate-y-1/2 translate-x-1/2 cursor-nesw-resize touch-none"
        @pointerdown.stop="onResizePointerDown($event, 'top-right')"
        @pointermove="onPointerMove"
        @pointerup="onPointerUp"
        @pointercancel="onPointerUp"
      >
        <span class="grip-dot" />
      </div>
      <div
        data-board-grip
        class="grip grip-corner grip-always absolute bottom-0 left-0 z-30 size-6 -translate-x-1/2 translate-y-1/2 cursor-nesw-resize touch-none"
        @pointerdown.stop="onResizePointerDown($event, 'bottom-left')"
        @pointermove="onPointerMove"
        @pointerup="onPointerUp"
        @pointercancel="onPointerUp"
      >
        <span class="grip-dot" />
      </div>
      <div
        data-board-grip
        class="grip grip-corner grip-always absolute bottom-0 right-0 z-30 size-6 translate-x-1/2 translate-y-1/2 cursor-nwse-resize touch-none"
        @pointerdown.stop="onResizePointerDown($event, 'bottom-right')"
        @pointermove="onPointerMove"
        @pointerup="onPointerUp"
        @pointercancel="onPointerUp"
      >
        <span class="grip-dot" />
      </div>
    </template>

    <!-- Non-media: compact SE grip -->
    <div
      v-else-if="selected && !frozen && !stacked"
      data-board-grip
      class="absolute -bottom-1.5 -right-1.5 z-10 size-3.5 cursor-nwse-resize touch-none rounded-full border border-primary bg-elevated"
      @pointerdown.stop="onResizePointerDown($event, 'bottom-right')"
      @pointermove="onPointerMove"
      @pointerup="onPointerUp"
      @pointercancel="onPointerUp"
    />
  </div>
</template>

<style scoped>
/* Gliding to a composed slot during Arrange — same spring as WidgetBox/GroupBox
   so a mixed screen (widgets + board media) re-composes as one motion. */
.board-element--arranging {
  transition-duration: 560ms !important;
  transition-timing-function: cubic-bezier(0.22, 1, 0.36, 1) !important;
}

@media (prefers-reduced-motion: reduce) {
  .board-element--arranging {
    transition-duration: 0ms !important;
  }
}

/* Kill the browser's native image/video drag ghost + blue selection flash. */
.board-media {
  -webkit-user-drag: none;
  user-select: none;
  -webkit-user-select: none;
}

/* Same grip language as WidgetBox: wide hit strips, slim pills/dots that light
   up under the pointer. Selected media always shows them (grip-always). */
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

.grip-always .grip-pill,
.grip-always .grip-dot {
  opacity: 0.55;
}

.grip:hover .grip-pill,
.grip:hover .grip-dot {
  opacity: 1;
  background: var(--ui-primary);
  transform: scale(1.15);
}

@media (pointer: coarse) {
  .grip-pill,
  .grip-dot {
    opacity: 0.55;
  }
}

@media (prefers-reduced-motion: reduce) {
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

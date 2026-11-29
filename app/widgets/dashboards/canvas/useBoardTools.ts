// DashboardCanvas: the board's own tools beyond select-and-drag — a freehand pen, find
// on the board, a minimap toggle, presenting the frames one by one (also the copilot's
// `present` op, through presentCanvas) and exporting the whole board as a PNG or PDF.
// State and behaviour only; DashboardBoardTools draws the controls, the canvas hosts
// the pen's capture layer (it has to sit in the zoomed content to draw in its space).
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch, type Ref } from 'vue'
import { boardElementDefaults, parseStrokePoints, type BoardElement } from '~/utils/dashboard/boardElement'
import type { BoardPlanInput } from '~/utils/dashboard/boardPlan'
import type { Widget } from '~/widgets/dashboards/types'
import { focusCanvas } from '~/widgets/dashboards/canvas/useCanvasViewport'
import { useWidgetCapture } from '~/composables/widgets/useWidgetCapture'

const presenters = new Map<string, (ids?: string[]) => boolean>()
const shooters = new Map<string, (maxEdge: number) => Promise<HTMLCanvasElement | null>>()

/** Walk the user through `ids` (or every frame, in reading order) on the mounted canvas
 *  of `dashboardId`. False when it isn't mounted or has no frames to show. */
export function presentCanvas(dashboardId: string, ids?: string[]): boolean {
  return presenters.get(dashboardId)?.(ids) ?? false
}

/** A picture of the whole board on the mounted canvas of `dashboardId` — everything
 *  framed at once, the view put back after. Null when it isn't mounted or the shot
 *  failed. How the copilot's `look` sees what it drew. */
export function captureBoard(dashboardId: string, maxEdge = 1600): Promise<HTMLCanvasElement | null> {
  return shooters.get(dashboardId)?.(maxEdge) ?? Promise.resolve(null)
}

interface Frameish { id: string; kind: string; fx: number; fy: number; fw: number; fh: number }

/** Frames in reading order: rows top to bottom (a frame starting within a row's upper
 *  half joins it), each row left to right. */
export function framesInReadingOrder(els: readonly Frameish[]): string[] {
  const frames = els.filter((e) => e.kind === 'frame').sort((a, b) => a.fy - b.fy)
  const rows: Frameish[][] = []
  for (const f of frames) {
    const row = rows[rows.length - 1]
    const top = row?.[0]
    if (row && top && f.fy < top.fy + top.fh / 2) row.push(f)
    else rows.push([f])
  }
  return rows.flatMap((r) => r.sort((a, b) => a.fx - b.fx).map((f) => f.id))
}

export interface BoardSearchHit { id: string; label: string; board: boolean }

/** What matches `query` on the board: element text and link URLs, widget titles. */
export function searchBoard(query: string, els: readonly BoardElement[], widgets: readonly Widget[]): BoardSearchHit[] {
  const q = query.trim().toLowerCase()
  if (!q) return []
  const hits: Array<BoardSearchHit & { fx: number; fy: number }> = []
  for (const e of els) {
    const text = `${e.content ?? ''}\n${e.kind === 'link' ? e.src ?? '' : ''}`
    if (text.toLowerCase().includes(q)) hits.push({ id: e.id, label: (e.content ?? e.src ?? '').split('\n')[0]!.slice(0, 80), board: true, fx: e.fx, fy: e.fy })
  }
  for (const w of widgets) {
    if (!w.hidden && !w.groupId && (w.title ?? '').toLowerCase().includes(q)) hits.push({ id: w.id, label: w.title ?? '', board: false, fx: w.fx, fy: w.fy })
  }
  return hits.sort((a, b) => a.fy - b.fy || a.fx - b.fx).map(({ id, label, board }) => ({ id, label, board }))
}

export interface BoardToolsDeps {
  dashboardId: () => string
  dashboardName: () => string
  elements: Ref<BoardElement[]>
  widgets: () => readonly Widget[]
  canvasEl: Ref<HTMLElement | null>
  size: Ref<{ w: number; h: number }>
  zoom: Ref<number>
  /** Client px → content px. */
  point: (clientX: number, clientY: number) => { x: number; y: number } | null
  setZoom: (z: number) => void
  locked: () => boolean
  /** Only the screen on display answers keys. */
  active: () => boolean
  applyBoardPlan: (plan: BoardPlanInput, dashboardId?: string) => unknown
  selectBoard: (id: string) => void
  clearSelection: () => void
}

const MINIMAP_KEY = 'nexow-board-minimap'

export function useBoardTools(d: BoardToolsDeps) {
  // ---- Pen ------------------------------------------------------------------------
  const penOn = ref(false)
  const penColor = ref('')
  const penWidth = ref(3)
  /** The stroke being drawn, in content px. */
  const penPreview = ref('')

  function penDown(e: PointerEvent) {
    if (e.button !== 0 || d.locked()) return
    e.preventDefault()
    e.stopPropagation()
    const pts: number[] = []
    const add = (ev: PointerEvent) => {
      const p = d.point(ev.clientX, ev.clientY)
      if (!p) return
      const n = pts.length
      if (n >= 2 && Math.hypot(p.x - pts[n - 2]!, p.y - pts[n - 1]!) < 2) return
      pts.push(p.x, p.y)
    }
    add(e)
    const paint = () => {
      let s = ''
      for (let i = 0; i < pts.length; i += 2) s += `${i ? ' L' : 'M'}${pts[i]!.toFixed(1)},${pts[i + 1]!.toFixed(1)}`
      penPreview.value = s
    }
    const move = (ev: PointerEvent) => {
      if (ev.pointerId !== e.pointerId) return
      for (const c of ev.getCoalescedEvents?.() ?? [ev]) add(c)
      paint()
    }
    const up = (ev: PointerEvent) => {
      if (ev.pointerId !== e.pointerId) return
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', up)
      window.removeEventListener('pointercancel', up)
      penPreview.value = ''
      if (ev.type === 'pointerup') commitStroke(pts)
    }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up)
    window.addEventListener('pointercancel', up)
  }

  /** The stroke as a `draw` element: its box is the stroke's bounds plus room for the
   *  ink, its points fractions of that box. One undo step. */
  function commitStroke(pts: number[]) {
    const s = d.size.value
    if (pts.length < 4 || !s.w || !s.h) return
    const xs = pts.filter((_, i) => i % 2 === 0)
    const ys = pts.filter((_, i) => i % 2 === 1)
    const pad = penWidth.value + 4
    const x0 = Math.min(...xs) - pad
    const y0 = Math.min(...ys) - pad
    const w = Math.max(Math.max(...xs) - Math.min(...xs) + 2 * pad, 8)
    const h = Math.max(Math.max(...ys) - Math.min(...ys) + 2 * pad, 8)
    const points = parseStrokePoints(pts.map((v, i) => (i % 2 ? (v - y0) / h : (v - x0) / w)))
    if (!points) return
    const element: Omit<BoardElement, 'id'> = {
      ...boardElementDefaults('draw'),
      fx: x0 / s.w, fy: y0 / s.h, fw: w / s.w, fh: h / s.h,
      points, color: penColor.value, thickness: penWidth.value, above: true
    }
    d.applyBoardPlan({ adds: [{ element }], updates: [], removes: [] }, d.dashboardId())
  }

  function togglePen(on = !penOn.value) {
    penOn.value = on && !d.locked()
    if (penOn.value) {
      presenting.value = null
      d.clearSelection()
    }
  }

  // ---- Find -----------------------------------------------------------------------
  const searchOpen = ref(false)
  const query = ref('')
  const hit = ref(-1)
  const matches = computed(() => searchBoard(query.value, d.elements.value, d.widgets()))
  watch(query, () => { hit.value = -1 })
  function goTo(step: 1 | -1) {
    const n = matches.value.length
    if (!n) return
    hit.value = hit.value < 0 ? (step > 0 ? 0 : n - 1) : (hit.value + step + n) % n
    const m = matches.value[hit.value]!
    // Close enough to read, never a sticky note blown up to fill the screen.
    focusCanvas(d.dashboardId(), [m.id], { maxZoom: Math.max(1, d.zoom.value) })
    if (m.board) d.selectBoard(m.id)
  }
  function openSearch() {
    presenting.value = null
    searchOpen.value = true
  }
  function closeSearch() {
    searchOpen.value = false
    query.value = ''
  }

  // ---- Minimap --------------------------------------------------------------------
  const minimapOn = ref(false)
  onMounted(() => {
    try { minimapOn.value = localStorage.getItem(MINIMAP_KEY) === '1' } catch { /* private mode */ }
  })
  function toggleMinimap() {
    minimapOn.value = !minimapOn.value
    try { localStorage.setItem(MINIMAP_KEY, minimapOn.value ? '1' : '0') } catch { /* private mode */ }
  }

  // ---- Present --------------------------------------------------------------------
  interface Presenting { ids: string[]; index: number; back: { zoom: number; left: number; top: number } }
  const presenting = ref<Presenting | null>(null)
  const presentTitle = computed(() => {
    const p = presenting.value
    const id = p?.ids[p.index]
    return d.elements.value.find((e) => e.id === id)?.content?.split('\n')[0] ?? ''
  })
  function showFrame() {
    const p = presenting.value
    if (p) focusCanvas(d.dashboardId(), [p.ids[p.index]!], { maxZoom: 2 })
  }
  function startPresenting(ids?: string[]): boolean {
    const el = d.canvasEl.value
    const live = new Set(d.elements.value.map((e) => e.id))
    const list = ids?.length ? ids.filter((id) => live.has(id)) : framesInReadingOrder(d.elements.value)
    if (!el || !list.length) return false
    penOn.value = false
    searchOpen.value = false
    d.clearSelection()
    presenting.value = { ids: list, index: 0, back: presenting.value?.back ?? { zoom: d.zoom.value, left: el.scrollLeft, top: el.scrollTop } }
    showFrame()
    return true
  }
  function stepPresenting(step: 1 | -1) {
    const p = presenting.value
    if (!p) return
    const next = p.index + step
    if (next < 0 || next >= p.ids.length) return
    p.index = next
    showFrame()
  }
  /** Back to where the user was before the walk-through. */
  function stopPresenting() {
    const p = presenting.value
    presenting.value = null
    const el = d.canvasEl.value
    if (!p || !el) return
    d.setZoom(p.back.zoom)
    void nextTick(() => el.scrollTo({ left: p.back.left, top: p.back.top, behavior: 'smooth' }))
  }

  // ---- Export ---------------------------------------------------------------------
  const exporting = ref(false)
  /** The whole board as one picture: frame everything, shoot the canvas (the same shot
   *  the screen pictures use: the DOM plus each widget's own capture), put the view
   *  back. One at a time. */
  let shooting: Promise<HTMLCanvasElement | null> | null = null
  function shootBoard(maxEdge: number): Promise<HTMLCanvasElement | null> {
    shooting ??= (async () => {
      const el = d.canvasEl.value
      if (!el) return null
      const back = { zoom: d.zoom.value, left: el.scrollLeft, top: el.scrollTop }
      const wasPresenting = presenting.value
      presenting.value = null
      d.clearSelection()
      try {
        if (!focusCanvas(d.dashboardId(), undefined, { instant: true })) return null
        await nextTick()
        // Let the zoom's layout and any glide settle before the shot.
        await new Promise((r) => setTimeout(r, 450))
        return await useWidgetCapture().renderDashboardShot(el, maxEdge)
      } catch (err) {
        console.error('[nexow] board capture failed', err)
        return null
      } finally {
        d.setZoom(back.zoom)
        void nextTick(() => el.scrollTo({ left: back.left, top: back.top, behavior: 'instant' }))
        presenting.value = wasPresenting
      }
    })().finally(() => { shooting = null })
    return shooting
  }

  /** The board as a PNG, or that picture on one PDF page. */
  async function exportBoard(format: 'png' | 'pdf') {
    if (exporting.value) return
    exporting.value = true
    try {
      const shot = await shootBoard(2400)
      if (!shot) return
      const png = await new Promise<Blob>((resolve, reject) => shot.toBlob((b) => (b ? resolve(b) : reject(new Error('empty'))), 'image/png'))
      const name = (d.dashboardName() || 'board').replace(/[^\w\- ]+/g, '').trim() || 'board'
      if (format === 'png') return save(png, `${name}.png`)
      const { PDFDocument } = await import('pdf-lib')
      const pdf = await PDFDocument.create()
      const img = await pdf.embedPng(await png.arrayBuffer())
      // A screen-sized page (points), the picture scaled to fill it.
      const k = Math.min(1, 1600 / img.width)
      const page = pdf.addPage([img.width * k, img.height * k])
      page.drawImage(img, { x: 0, y: 0, width: img.width * k, height: img.height * k })
      save(new Blob([await pdf.save() as BlobPart], { type: 'application/pdf' }), `${name}.pdf`)
    } catch (err) {
      console.error('[nexow] board export failed', err)
    } finally {
      exporting.value = false
    }
  }

  // ---- Keys -----------------------------------------------------------------------
  function onKey(e: KeyboardEvent) {
    if (!d.active()) return
    const t = e.target as HTMLElement | null
    const typing = !!t && (t.isContentEditable || t.tagName === 'INPUT' || t.tagName === 'TEXTAREA')
    if (presenting.value && !typing) {
      if (e.key === 'ArrowRight' || e.key === 'PageDown' || e.key === ' ') { e.preventDefault(); stepPresenting(1) }
      else if (e.key === 'ArrowLeft' || e.key === 'PageUp') { e.preventDefault(); stepPresenting(-1) }
      else if (e.key === 'Escape') { e.preventDefault(); stopPresenting() }
      return
    }
    if (penOn.value && e.key === 'Escape') { penOn.value = false; return }
    // ⌘/Ctrl+F finds on the board only while the canvas itself has focus — anywhere
    // else it is the browser's own find.
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'f' && t === d.canvasEl.value) {
      e.preventDefault()
      openSearch()
    }
  }

  onMounted(() => {
    window.addEventListener('keydown', onKey)
    presenters.set(d.dashboardId(), startPresenting)
    shooters.set(d.dashboardId(), shootBoard)
  })
  onBeforeUnmount(() => {
    window.removeEventListener('keydown', onKey)
    if (presenters.get(d.dashboardId()) === startPresenting) presenters.delete(d.dashboardId())
    if (shooters.get(d.dashboardId()) === shootBoard) shooters.delete(d.dashboardId())
  })

  return {
    penOn, penColor, penWidth, penPreview, penDown, togglePen,
    searchOpen, query, hit, matches, goTo, openSearch, closeSearch,
    minimapOn, toggleMinimap,
    presenting, presentTitle, startPresenting, stepPresenting, stopPresenting,
    exporting, exportBoard
  }
}

export type BoardTools = ReturnType<typeof useBoardTools>

function save(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  a.click()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

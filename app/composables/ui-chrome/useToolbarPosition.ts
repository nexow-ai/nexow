// Horizontal offset of the header toolbar within the slack between the screen
// tabs and the panel toggles. When the tab strip does not fill the nav, the
// toolbar can be dragged left into that empty space; otherwise it stays flush
// against the panels.
//
// Persistence mirrors useToolbar: useState + a module-level guard + localStorage.

const STORAGE_KEY = 'nexow-toolbar-offset'
let _initialized = false

export interface ToolbarPositionApi {
  offset: Ref<number>
  maxOffset: Ref<number>
  canMove: ComputedRef<boolean>
  dragging: Ref<boolean>
  reportEls: (els: { tabsNav?: HTMLElement | null, contentEnd?: HTMLElement | null }) => void
  scheduleMeasure: () => void
  onPointerDown: (e: PointerEvent) => void
  onPointerMove: (e: PointerEvent) => void
  onPointerUp: (e: PointerEvent) => void
}

function isInteractiveTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false
  return !!target.closest('button, a, [role="button"], input, textarea, select, [data-no-toolbar-drag]')
}

function build(): ToolbarPositionApi {
  const { lock, unlock } = useHeaderResponsive()

  const offset = useState<number>(STORAGE_KEY, () => 0)
  const maxOffset = ref(0)
  const dragging = ref(false)

  let tabsNavEl: HTMLElement | null = null
  let contentEndEl: HTMLElement | null = null
  let startX = 0
  let startOffset = 0
  let rafId: number | null = null
  let observer: ResizeObserver | null = null

  if (import.meta.client && !_initialized) {
    _initialized = true
    try {
      const saved = localStorage.getItem(STORAGE_KEY)
      if (saved != null) {
        const n = Number.parseInt(saved, 10)
        if (!Number.isNaN(n) && n >= 0) offset.value = n
      }
    }
    catch {}

    watch(offset, (v) => {
      try { localStorage.setItem(STORAGE_KEY, String(Math.round(v))) }
      catch {}
    })
  }

  const canMove = computed(() => maxOffset.value > 0)

  function measure() {
    if (!tabsNavEl || !contentEndEl) return
    const navRect = tabsNavEl.getBoundingClientRect()
    const endRect = contentEndEl.getBoundingClientRect()
    const slack = Math.max(0, Math.round(navRect.right - endRect.right))
    maxOffset.value = slack
    if (offset.value > slack) offset.value = slack
  }

  function scheduleMeasure() {
    if (typeof requestAnimationFrame === 'undefined') { measure(); return }
    if (rafId != null) return
    rafId = requestAnimationFrame(() => { rafId = null; measure() })
  }

  function reportEls(els: { tabsNav?: HTMLElement | null, contentEnd?: HTMLElement | null }) {
    if (els.tabsNav !== undefined) {
      tabsNavEl = els.tabsNav
      if (import.meta.client && typeof ResizeObserver !== 'undefined') {
        observer?.disconnect()
        observer = null
        if (tabsNavEl) {
          observer = new ResizeObserver(scheduleMeasure)
          observer.observe(tabsNavEl)
        }
      }
    }
    if (els.contentEnd !== undefined) contentEndEl = els.contentEnd
    scheduleMeasure()
  }

  function onPointerDown(e: PointerEvent) {
    if (!canMove.value || isInteractiveTarget(e.target)) return
    dragging.value = true
    startX = e.clientX
    startOffset = offset.value
    lock()
    ;(e.currentTarget as HTMLElement).setPointerCapture(e.pointerId)
  }

  function onPointerMove(e: PointerEvent) {
    if (!dragging.value) return
    const delta = startX - e.clientX
    offset.value = Math.max(0, Math.min(maxOffset.value, startOffset + delta))
  }

  function onPointerUp(e: PointerEvent) {
    if (!dragging.value) return
    dragging.value = false
    unlock()
    try { (e.currentTarget as HTMLElement).releasePointerCapture(e.pointerId) }
    catch {}
  }

  return {
    offset,
    maxOffset,
    canMove,
    dragging,
    reportEls,
    scheduleMeasure,
    onPointerDown,
    onPointerMove,
    onPointerUp
  }
}

function serverStub(): ToolbarPositionApi {
  const offset = ref(0)
  const maxOffset = ref(0)
  return {
    offset,
    maxOffset,
    canMove: computed(() => false),
    dragging: ref(false),
    reportEls: () => {},
    scheduleMeasure: () => {},
    onPointerDown: () => {},
    onPointerMove: () => {},
    onPointerUp: () => {}
  }
}

let singleton: ToolbarPositionApi | null = null

export function useToolbarPosition(): ToolbarPositionApi {
  if (import.meta.server) return serverStub()
  if (!singleton) singleton = build()
  return singleton
}

/** Re-read the toolbar offset from localStorage (after importBundle on account switch). */
export function reloadToolbarOffset() {
  const state = useState<number>(STORAGE_KEY, () => 0)
  if (!import.meta.client) return
  try {
    const saved = localStorage.getItem(STORAGE_KEY)
    if (saved != null) {
      const n = Number.parseInt(saved, 10)
      state.value = !Number.isNaN(n) && n >= 0 ? n : 0
    }
    else state.value = 0
  }
  catch {
    state.value = 0
  }
}

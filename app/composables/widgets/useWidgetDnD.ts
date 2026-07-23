// The widget drag-and-drop payload, shared by the encode side (the library
// panel rows) and the decode side (the canvas drop handler). Centralising the
// MIME type and the `<kind>:<id>` wire format here keeps the two ends in sync
// and makes the parsing unit-testable.

export const WIDGET_DND_MIME = 'application/x-nexow-widget'

/** `library` = a saved library entry; `open` = a widget already on a screen. */
export type WidgetDndKind = 'library' | 'open'

export interface WidgetDndPayload {
  kind: WidgetDndKind
  id: string
}

/** Encode a drag payload to its wire string (`library:<id>` / `open:<id>`). */
export function encodeWidgetDnd(kind: WidgetDndKind, id: string): string {
  return `${kind}:${id}`
}

/** Parse a drag payload string back into { kind, id }, or null if malformed. */
export function decodeWidgetDnd(raw: string | null | undefined): WidgetDndPayload | null {
  if (!raw) return null
  const sep = raw.indexOf(':')
  if (sep === -1) return null
  const kind = raw.slice(0, sep)
  const id = raw.slice(sep + 1)
  if ((kind !== 'library' && kind !== 'open') || !id) return null
  return { kind, id }
}

// Reused off-screen element for setDragImage — a lightweight label chip instead
// of the full library row (buttons, icons, blur) which browsers snapshot slowly.
let dragGhostEl: HTMLDivElement | null = null

function dragGhost(): HTMLDivElement {
  if (!dragGhostEl) {
    dragGhostEl = document.createElement('div')
    Object.assign(dragGhostEl.style, {
      position: 'fixed',
      top: '-1000px',
      left: '-1000px',
      padding: '6px 12px',
      borderRadius: '8px',
      background: 'var(--ui-bg-elevated, #1a1a1a)',
      border: '1px solid var(--ui-border, #333)',
      fontSize: '13px',
      fontWeight: '500',
      color: 'var(--ui-text-highlighted, #fff)',
      boxShadow: '0 4px 12px rgb(0 0 0 / 0.2)',
      pointerEvents: 'none',
      whiteSpace: 'nowrap',
      zIndex: '9999'
    })
    document.body.appendChild(dragGhostEl)
  }
  return dragGhostEl
}

export function useWidgetDnD() {
  // True while a library row is being dragged — drives the canvas drop shield so
  // drag events stay above widget iframes (HTML5 DnD over iframes is very laggy).
  const libraryDragging = useState('nexow-library-dragging', () => false)

  /** Prime a dragstart event to carry a widget payload. */
  function startDrag(e: DragEvent, kind: WidgetDndKind, id: string, label: string) {
    if (!e.dataTransfer) return
    // Canvas drops copy; the On-canvas tree's screen/worksheet headers move.
    e.dataTransfer.effectAllowed = 'copyMove'
    e.dataTransfer.setData(WIDGET_DND_MIME, encodeWidgetDnd(kind, id))
    // Firefox needs data on text/plain for the drag to initiate.
    e.dataTransfer.setData('text/plain', label)
    libraryDragging.value = true
    if (import.meta.client) {
      const ghost = dragGhost()
      ghost.textContent = label
      e.dataTransfer.setDragImage(ghost, ghost.offsetWidth / 2, ghost.offsetHeight / 2)
      // Safety net: `dragend` fires on the SOURCE element, but a drop that
      // moves the widget unmounts its row before that — the row-level
      // @dragend never runs and the canvas drop shield/preview stays stuck.
      // A one-shot window listener catches dragend wherever it lands.
      window.addEventListener('dragend', () => { libraryDragging.value = false }, { once: true, capture: true })
    }
  }

  /** Clear the library-drag flag when the drag ends (drop or cancel). */
  function endLibraryDrag() {
    libraryDragging.value = false
  }

  /** Read a drop event's widget payload, or null if it isn't one of ours. */
  function readDrop(e: DragEvent): WidgetDndPayload | null {
    return decodeWidgetDnd(e.dataTransfer?.getData(WIDGET_DND_MIME))
  }

  return { startDrag, endLibraryDrag, readDrop, libraryDragging, mime: WIDGET_DND_MIME }
}

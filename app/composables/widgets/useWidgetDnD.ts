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

export function useWidgetDnD() {
  /** Prime a dragstart event to carry a widget payload. */
  function startDrag(e: DragEvent, kind: WidgetDndKind, id: string, label: string) {
    if (!e.dataTransfer) return
    e.dataTransfer.effectAllowed = 'copy'
    e.dataTransfer.setData(WIDGET_DND_MIME, encodeWidgetDnd(kind, id))
    // Firefox needs data on text/plain for the drag to initiate.
    e.dataTransfer.setData('text/plain', label)

    // A compact ghost — the full library row would be as wide as the panel.
    const ghost = document.createElement('div')
    ghost.textContent = label
    Object.assign(ghost.style, {
      position: 'fixed',
      top: '-1000px',
      left: '-1000px',
      padding: '2px 8px',
      borderRadius: '4px',
      font: '500 11px/1.3 system-ui, sans-serif',
      maxWidth: '140px',
      overflow: 'hidden',
      textOverflow: 'ellipsis',
      whiteSpace: 'nowrap',
      background: 'var(--ui-bg-elevated, #1c1c1c)',
      border: '1px solid var(--ui-border, #333)',
      color: 'var(--ui-text, #eee)',
      boxShadow: '0 1px 3px rgb(0 0 0 / 0.2)'
    })
    document.body.appendChild(ghost)
    e.dataTransfer.setDragImage(ghost, 10, 12)
    requestAnimationFrame(() => ghost.remove())
  }

  /** Read a drop event's widget payload, or null if it isn't one of ours. */
  function readDrop(e: DragEvent): WidgetDndPayload | null {
    return decodeWidgetDnd(e.dataTransfer?.getData(WIDGET_DND_MIME))
  }

  return { startDrag, readDrop, mime: WIDGET_DND_MIME }
}

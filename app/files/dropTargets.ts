// Widgets that take files DROPPED on them (ctx.files.onDrop). The canvas covers every
// iframe with a drop shield during a file drag (the frames would swallow the drop), so it
// can't ask the widget under the pointer; it asks this registry instead, by the box's
// on-screen rect. A drop anywhere else becomes a File widget, as before.
type DropHandler = (files: File[]) => Promise<void>

const targets = new Map<string, DropHandler>()

export function setFileDropTarget(widgetId: string, handler: DropHandler | null): void {
  if (handler) targets.set(widgetId, handler)
  else targets.delete(widgetId)
}

/** The handler of the drop-target widget box under this viewport point, or null. */
export function fileDropTargetAt(x: number, y: number): DropHandler | null {
  if (typeof document === 'undefined') return null
  for (const [widgetId, handler] of targets) {
    const box = document.querySelector<HTMLElement>(`[data-widget-id="${CSS.escape(widgetId)}"]`)
    const r = box?.getBoundingClientRect()
    if (r && x >= r.left && x <= r.right && y >= r.top && y <= r.bottom) return handler
  }
  return null
}

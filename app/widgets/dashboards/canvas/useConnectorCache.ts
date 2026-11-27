// DashboardCanvas: keep each bound connector's STORED box (fx…fh, plus the legacy dir /
// reverse) where the arrow is really drawn. The live canvas routes bound arrows from
// their boxes at render time; everything else that reads fx…fh — the shared read-only
// view, the phone stack, the copilot's picture of the screen, an older client drawing
// the legacy straight line — sees the stored box, which a move would otherwise leave
// behind.
//
// Written once things settle, without an undo snapshot (it's a cache of geometry the
// undo step already owns), and only past a threshold: two devices on different window
// sizes compute slightly different fractions and must not ping-pong writes.
import { onBeforeUnmount, watch, type Ref } from 'vue'
import type { BoardElement } from '~/utils/dashboard/boardElement'
import { connectorCache, connectorPorts, type ConnectorPorts, type FracBox } from '~/utils/dashboard/connectorPath'

const SETTLE_MS = 400
const THRESHOLD = 0.02

export interface ConnectorCacheDeps {
  boardElements: Ref<BoardElement[]>
  boardBoxes: Ref<ReadonlyMap<string, FracBox>>
  size: Ref<{ w: number; h: number }>
  /** Only the screen on display, editable and laid out freely, writes. */
  enabled: () => boolean
  update: (id: string, patch: Partial<BoardElement>) => void
}

/** The patch that brings `el`'s stored box up to date, or null when it's close enough. */
export function connectorCachePatch(
  el: BoardElement,
  boxes: ReadonlyMap<string, FracBox>,
  size: { w: number; h: number },
  ports?: ConnectorPorts
): Partial<BoardElement> | null {
  if (el.locked) return null
  const c = connectorCache(el, boxes, size, ports)
  if (!c) return null
  const far = (a: number, b: number) => Math.abs(a - b) > THRESHOLD
  const moved = far(c.fx, el.fx) || far(c.fy, el.fy) || far(c.fw, el.fw) || far(c.fh, el.fh)
  if (!moved && c.dir === (el.dir ?? 'h') && c.reverse === !!el.reverse) return null
  return { fx: c.fx, fy: c.fy, fw: c.fw, fh: c.fh, dir: c.dir, reverse: c.reverse || undefined }
}

export function useConnectorCache({ boardElements, boardBoxes, size, enabled, update }: ConnectorCacheDeps) {
  let timer: ReturnType<typeof setTimeout> | undefined
  function refresh() {
    timer = undefined
    if (!enabled()) return
    const boxes = boardBoxes.value
    const ports = connectorPorts(boardElements.value, boxes, size.value)
    for (const el of boardElements.value) {
      if (!el.from || !el.to) continue
      const p = connectorCachePatch(el, boxes, size.value, ports.get(el.id))
      if (p) update(el.id, p)
    }
  }
  watch([boardBoxes, size], () => {
    clearTimeout(timer)
    timer = setTimeout(refresh, SETTLE_MS)
  })
  onBeforeUnmount(() => clearTimeout(timer))
}

// Keyboard control of a canvas widget box — pure key → action mapping.
//
// The box root and its resize grips are focusable (WidgetBox.vue). A key pressed
// on the FOCUSED BOX ITSELF (not bubbling up from a control inside it):
//   Arrow            move by KEY_STEP_PX            Shift+Arrow  by KEY_STEP_BIG_PX
//   Alt+Arrow        resize from the bottom-right corner (Right/Down grow, Left/Up shrink)
//   Shift+F10 / ContextMenu key   open the box's context menu
//   Enter / Space    while a "Link to…" pick is active: choose this box as the target
// A key on a focused RESIZE GRIP moves that edge (only along the axes it resizes).
// Every step commits through useWidgetDrag `nudge`, i.e. the same path as a mouse
// gesture, so magnet, make-room and the resize cascade apply unchanged.

import type { WidgetResizeEdge } from '~/composables/widgets/useWidgetDrag'

export const KEY_STEP_PX = 8
export const KEY_STEP_BIG_PX = 48

export type WidgetKeyAction =
  | { kind: 'move'; dx: number; dy: number }
  | { kind: 'resize'; edge: WidgetResizeEdge; dx: number; dy: number }
  | { kind: 'menu' }
  | { kind: 'pick' }

type KeyLike = Pick<KeyboardEvent, 'key' | 'shiftKey' | 'altKey' | 'ctrlKey' | 'metaKey'>

const ARROWS: Record<string, readonly [number, number]> = {
  ArrowLeft: [-1, 0],
  ArrowRight: [1, 0],
  ArrowUp: [0, -1],
  ArrowDown: [0, 1]
}

function step(e: KeyLike): number {
  return e.shiftKey ? KEY_STEP_BIG_PX : KEY_STEP_PX
}

/** A key pressed on the focused box. `picking` = a link pick is waiting for a target. */
export function boxKeyAction(e: KeyLike, picking = false): WidgetKeyAction | null {
  // Ctrl / Cmd chords belong to the browser and the OS (Ctrl+Arrow switches
  // desktops on macOS) — never claim them.
  if (e.ctrlKey || e.metaKey) return null
  if (e.key === 'ContextMenu' || (e.key === 'F10' && e.shiftKey)) return { kind: 'menu' }
  if (picking && (e.key === 'Enter' || e.key === ' ')) return { kind: 'pick' }
  const dir = ARROWS[e.key]
  if (!dir) return null
  const n = step(e)
  if (e.altKey) return { kind: 'resize', edge: 'bottom-right', dx: dir[0] * n, dy: dir[1] * n }
  return { kind: 'move', dx: dir[0] * n, dy: dir[1] * n }
}

const EDGE_AXES: Record<WidgetResizeEdge, { x: boolean; y: boolean }> = {
  top: { x: false, y: true },
  bottom: { x: false, y: true },
  left: { x: true, y: false },
  right: { x: true, y: false },
  'top-left': { x: true, y: true },
  'top-right': { x: true, y: true },
  'bottom-left': { x: true, y: true },
  'bottom-right': { x: true, y: true }
}

/** A key pressed on a focused resize grip: arrows move that edge, along the axes
 *  the grip resizes (a top grip ignores Left/Right). */
export function gripKeyAction(e: KeyLike, edge: WidgetResizeEdge): WidgetKeyAction | null {
  if (e.ctrlKey || e.metaKey || e.altKey) return null
  const dir = ARROWS[e.key]
  if (!dir) return null
  const axes = EDGE_AXES[edge]
  const dx = axes.x ? dir[0] : 0
  const dy = axes.y ? dir[1] : 0
  if (!dx && !dy) return null
  const n = step(e)
  return { kind: 'resize', edge, dx: dx * n, dy: dy * n }
}

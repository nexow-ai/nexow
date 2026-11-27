// Applying a planned batch of board edits to a screen's element list — shared by the
// browser store (useDashboards.applyBoardPlan, one undo step) and the server's layout
// writer (copilotLayoutOps.applyLayoutBoardOps, one transaction). Mutates `list`.
import { endpointId, type BoardElement, type BoardEndpoint } from '~/utils/dashboard/boardElement'

export interface BoardPlanInput {
  adds: Array<{ ref?: string; element: Omit<BoardElement, 'id'> }>
  updates: Array<{ id: string; patch: Partial<Omit<BoardElement, 'id' | 'kind'>> }>
  removes: string[]
}

/** Remove the connectors bound to any of `gone` (in place): an arrow into a box that no
 *  longer exists points at nothing. Locked ones stay — the user froze them. */
export function dropDanglingConnectors(list: BoardElement[], gone: ReadonlySet<string>) {
  for (let i = list.length - 1; i >= 0; i--) {
    const e = list[i]!
    if (e.locked) continue
    const a = endpointId(e.from)
    const b = endpointId(e.to)
    if ((a && gone.has(a)) || (b && gone.has(b))) list.splice(i, 1)
  }
}

function resolveRefs<T extends Partial<BoardElement>>(el: T, byRef: ReadonlyMap<string, string>): T {
  const fix = (e: BoardEndpoint | undefined) => {
    const id = endpointId(e)
    return id && byRef.has(id) ? { ...(e as { id: string }), id: byRef.get(id)! } : e
  }
  if (!el.from && !el.to) return el
  return { ...el, ...(el.from ? { from: fix(el.from) } : {}), ...(el.to ? { to: fix(el.to) } : {}) }
}

/**
 * Updates, then removes (with the connectors they leave dangling), then adds. Every add
 * id is minted first, so a connector anywhere in the batch can bind to a box added in it
 * (`{ id: "ref:<ref>" }`). Locked elements are left alone. Returns the new ids in add order.
 */
export function applyElementsPlan(
  list: BoardElement[],
  plan: BoardPlanInput,
  mint: () => string
): { ids: string[]; updated: number; removed: number } {
  const minted = plan.adds.map(() => mint())
  const byRef = new Map<string, string>()
  plan.adds.forEach((a, i) => { if (a.ref) byRef.set(`ref:${a.ref}`, minted[i]!) })
  let updated = 0
  for (const u of plan.updates) {
    const el = list.find((e) => e.id === u.id)
    if (!el || el.locked) continue
    Object.assign(el, resolveRefs(u.patch, byRef))
    updated++
  }
  let removed = 0
  const gone = new Set<string>()
  for (const id of plan.removes) {
    const idx = list.findIndex((e) => e.id === id)
    if (idx === -1 || list[idx]!.locked) continue
    list.splice(idx, 1)
    gone.add(id)
    removed++
  }
  if (gone.size) dropDanglingConnectors(list, gone)
  const ids = plan.adds.map((a, i) => {
    const el = { id: minted[i]!, ...resolveRefs(a.element, byRef) } as BoardElement
    list.push(el)
    return el.id
  })
  return { ids, updated, removed }
}

/** Room left between the origin and a board that was moved back onto it. */
const ORIGIN_MARGIN = 0.02

interface OriginScreen {
  widgets: Array<{ fx: number; fy: number; floating?: boolean }>
  groups?: Array<{ fx: number; fy: number }>
  boardElements?: BoardElement[]
}

/**
 * The canvas scrolls from its top-left, so it has no negative space: a board element
 * placed (or dragged) left of or above the origin moves the WHOLE screen right/down by
 * as much — widgets, groups, elements and free connector ends alike — so every relative
 * position is kept and the board has grown that way. Mutates; returns the fractions
 * everything moved by (0, 0 when nothing reached past the origin).
 */
export function normalizeBoardOrigin(s: OriginScreen): { dx: number; dy: number } {
  const els = s.boardElements ?? []
  let minX = 0
  let minY = 0
  const free = (e: BoardEndpoint | undefined) => (e && !endpointId(e) ? e as { x: number; y: number } : null)
  for (const e of els) {
    minX = Math.min(minX, e.fx)
    minY = Math.min(minY, e.fy)
    for (const p of [free(e.from), free(e.to)]) if (p) { minX = Math.min(minX, p.x); minY = Math.min(minY, p.y) }
  }
  const dx = minX < 0 ? ORIGIN_MARGIN - minX : 0
  const dy = minY < 0 ? ORIGIN_MARGIN - minY : 0
  if (!dx && !dy) return { dx, dy }
  const move = (b: { fx: number; fy: number }) => { b.fx += dx; b.fy += dy }
  // A floating window sits over the view, not on the board.
  for (const w of s.widgets) if (!w.floating) move(w)
  for (const g of s.groups ?? []) move(g)
  for (const e of els) {
    move(e)
    for (const k of ['from', 'to'] as const) {
      const p = free(e[k])
      if (p) e[k] = { x: p.x + dx, y: p.y + dy }
    }
  }
  return { dx, dy }
}

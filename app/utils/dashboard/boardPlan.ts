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

// Pure helpers over the workspace tree (ids, default titles, occupancy, window
// stacking, group tiling, default workspaces). No state, no reactivity — the
// useDashboards facade and its ops modules (~/widgets/dashboards/*) share them.
import { tileMembers, type FracGeom } from '~/utils/dashboard/layout'
import { CANVAS_BOX_Z, FLOATING_Z_MAX } from '~/utils/dashboard/boxLayer'
import type { Dashboard, Group, TopGeom, Widget, Workspace } from '~/widgets/dashboards/types'

export function uid(): string {
  if (typeof crypto !== 'undefined' && crypto.randomUUID) return crypto.randomUUID()
  return Math.random().toString(36).slice(2, 11)
}

/**
 * The placeholder name a freshly-added widget gets (e.g. "Widget 3"), held only
 * until the first prompt names it. Derived from the highest existing number
 * rather than the widget count — as nextGroupTitle already does — so deleting a
 * box in the middle can't hand the same number out to two widgets.
 */
export function defaultWidgetTitle(d: Dashboard): string {
  let max = 0
  for (const w of d.widgets) {
    const m = /^Widget (\d+)$/.exec(w.title.trim())
    if (m) max = Math.max(max, Number(m[1]))
  }
  return `Widget ${max + 1}`
}

/**
 * Next available "Group N" / "Join N" title. The two sequences are counted
 * independently (frozen Groups vs tab/mosaic Joins) and derived from the highest
 * existing number rather than the group count, so the numbering stays correct
 * even after groups are removed or the two kinds are mixed.
 */
export function nextGroupTitle(d: Dashboard, kind: 'group' | 'join'): string {
  const prefix = kind === 'group' ? 'Group' : 'Join'
  const re = new RegExp(`^${prefix} (\\d+)$`)
  let max = 0
  for (const g of d.groups ?? []) {
    const m = re.exec(g.title)
    if (m) max = Math.max(max, Number(m[1]))
  }
  return `${prefix} ${max + 1}`
}

/** Project a member's content-relative geometry back onto the canvas using its
 *  group's box, so a released member appears where it sat in the mosaic. */
export function projectMemberToCanvas(group: Group, member: Widget): FracGeom {
  return {
    fx: group.fx + member.fx * group.fw,
    fy: group.fy + member.fy * group.fh,
    fw: member.fw * group.fw,
    fh: member.fh * group.fh
  }
}

/** Canvas-level occupancy for placement: free widgets (real, so the "split the
 *  largest" fallback can shrink one) plus group boxes (copies, never mutated). */
/** Does this patch move or resize a box? (Renames, locks and hides do not.) */
export function touchesGeometry(patch: Partial<FracGeom>): boolean {
  return patch.fx !== undefined || patch.fy !== undefined || patch.fw !== undefined || patch.fh !== undefined
}

export function occupancy(d: Dashboard): FracGeom[] {
  return [
    // A window doesn't reserve a tile — new boxes may land underneath it.
    ...d.widgets.filter((w) => !w.groupId && !w.floating),
    ...(d.groups ?? []).map((g) => ({ fx: g.fx, fy: g.fy, fw: g.fw, fh: g.fh }))
  ]
}

/** Free widgets currently floating above the tiling. They are absent from every
 *  collision pass (make-room, cascade, auto-layout) so a drop never shoves them
 *  and they never punch a hole in the arrangement underneath. */
export function windowIds(d: Dashboard): Set<string> {
  return new Set(d.widgets.filter((w) => !w.groupId && w.floating).map((w) => w.id))
}

/** Highest stack rank that still maps inside the floating z-band. */
const FLOAT_RANK_MAX = FLOATING_Z_MAX - CANVAS_BOX_Z.floating

/** Put `w` on top of the other windows on this screen, compacting ranks when
 *  the band is full so the front window always paints strictly above the rest. */
export function raiseWindow(d: Dashboard, w: Widget) {
  const peers = d.widgets.filter((x) => x.floating && !x.groupId && x.id !== w.id)
  const max = peers.reduce((m, x) => Math.max(m, x.floatZ ?? 0), -1)
  if ((w.floatZ ?? -1) > max && (w.floatZ ?? 0) <= FLOAT_RANK_MAX) return
  if (max + 1 > FLOAT_RANK_MAX) {
    // The band is full. Keep the most recently raised peers, park the rest at
    // the back, and give this window the front rank so it paints strictly above.
    const ordered = [...peers].sort((a, b) => (a.floatZ ?? 0) - (b.floatZ ?? 0))
    const keep = ordered.slice(-FLOAT_RANK_MAX)
    for (const x of ordered.slice(0, ordered.length - keep.length)) x.floatZ = 0
    keep.forEach((x, i) => { x.floatZ = i })
    w.floatZ = keep.length
    return
  }
  w.floatZ = max + 1
}

export function clearWindowMode(w: Widget) {
  delete w.floating
  delete w.floatZ
}

/** Id + geometry of every canvas-level item (free widgets + groups) for cascade. */
export function topLevelGeom(d: Dashboard): TopGeom[] {
  const free = d.widgets.filter((w) => !w.groupId)
  return [...free, ...(d.groups ?? [])].map((it) => ({
    id: it.id,
    fx: it.fx,
    fy: it.fy,
    fw: it.fw,
    fh: it.fh
  }))
}

/** Re-tile a group's members into a proportional grid (content-relative). */
export function retileGroup(d: Dashboard, group: Group) {
  const members = group.memberIds
    .map((id) => d.widgets.find((w) => w.id === id))
    .filter((w): w is Widget => !!w)
  const tiles = tileMembers(members.length)
  members.forEach((m, i) => {
    const t = tiles[i]
    if (t) Object.assign(m, t)
  })
}

/** Dissolve a group: project every member back onto the canvas (where it sat in
 *  the mosaic) and drop the group. Used by ungroup() and the auto-ungroup that
 *  fires when a group is left with a single member. */
export function releaseGroup(d: Dashboard, group: Group) {
  for (const id of group.memberIds) {
    const m = d.widgets.find((w) => w.id === id)
    if (!m) continue
    Object.assign(m, projectMemberToCanvas(group, m))
    m.groupId = undefined
  }
  d.groups = (d.groups ?? []).filter((g) => g.id !== group.id)
}

/**
 * True when a title is still the auto-assigned "Widget N" placeholder — i.e. the
 * user hasn't named it. Used to decide whether to auto-name on the first prompt.
 */
export function isDefaultWidgetTitle(title: string): boolean {
  return /^Widget \d+$/.test(title.trim())
}

export function createDashboard(name: string): Dashboard {
  return { id: uid(), name, widgets: [] }
}

/** An axis scrolls unless this screen has explicitly turned it off. */
export function canvasScrollEnabled(flag: boolean | undefined): boolean {
  return flag !== false
}

/** Out-of-the-box layout for a first visit (no saved localStorage). */
export const DEFAULT_WORKSPACE_COUNT = 2
export const DEFAULT_SCREEN_COUNT = 3

function createScreens(count: number): Dashboard[] {
  return Array.from({ length: count }, (_, i) => createDashboard(`Screen ${i + 1}`))
}

export function createWorkspace(name: string, screenCount = 1): Workspace {
  const dashboards = createScreens(screenCount)
  return { id: uid(), name, dashboards, activeDashboardId: dashboards[0]!.id }
}

/** True when the workspace tree is still the untouched first-run default: two
 *  workspaces, three empty screens in the first, one empty screen in the second. */
export function isDefaultLayout(workspaces: Workspace[]): boolean {
  if (workspaces.length !== DEFAULT_WORKSPACE_COUNT) return false
  const expectedScreens = [DEFAULT_SCREEN_COUNT, 1]
  for (let wi = 0; wi < workspaces.length; wi++) {
    const ws = workspaces[wi]!
    if (ws.name !== `Workspace ${wi + 1}`) return false
    if (ws.dashboards.length !== expectedScreens[wi]) return false
    for (let si = 0; si < ws.dashboards.length; si++) {
      const d = ws.dashboards[si]!
      if (d.name !== `Screen ${si + 1}`) return false
      if (d.widgets.length !== 0) return false
      if (d.groups?.length) return false
    }
  }
  return true
}

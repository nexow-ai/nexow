// Widget groups of the useDashboards facade: frozen "Group with…" boxes and the
// tabs/mosaic Joins — create, add/remove members, ungroup, layout + tab switch,
// lock/header, patch, close (archive) and redeploy from the group library. Built by
// createGroupOps(ctx) inside useDashboards().
import type { ComputedRef, Ref } from 'vue'
import { createWidgetRecord, type GroupLibraryEntry } from '~/widgets/db'
import { dropGeometry, fillGaps, nextSlotGeometry } from '~/utils/dashboard/layout'
import type { useGroupLibrary } from '~/composables/library/useGroupLibrary'
import type { useRecycleBin } from '~/composables/widgets/useRecycleBin'
import {
  clearWindowMode,
  nextGroupTitle,
  projectMemberToCanvas,
  releaseGroup,
  retileGroup,
  touchesGeometry,
  uid
} from '~/utils/dashboard/tree'
import type { Dashboard, Group, PlaceOnScreen, Widget } from '~/widgets/dashboards/types'

export interface GroupOpsCtx {
  getDashboard: (id?: string) => Dashboard | undefined
  snapshot: () => void
  beginGesture: () => void
  endGesture: () => void
  placeOnScreen: PlaceOnScreen
  avoidTinySlot: () => boolean
  dashboards: Ref<Dashboard[]>
  activeDashboard: ComputedRef<Dashboard | undefined>
  recycleAndArchive: ReturnType<typeof useRecycleBin>['recycleAndArchive']
  archiveGroupToLibrary: ReturnType<typeof useGroupLibrary>['archiveGroup']
}

export function createGroupOps(ctx: GroupOpsCtx) {
  const {
    getDashboard,
    snapshot,
    beginGesture,
    endGesture,
    placeOnScreen,
    avoidTinySlot,
    dashboards,
    activeDashboard,
    recycleAndArchive,
    archiveGroupToLibrary
  } = ctx

  function getGroup(groupId: string, dashboardId?: string): Group | undefined {
    return getDashboard(dashboardId)?.groups?.find((g) => g.id === groupId)
  }

  /** The group a widget belongs to, if any (searched across all screens). */
  function groupForWidget(widgetId: string): Group | undefined {
    for (const d of dashboards.value) {
      const g = (d.groups ?? []).find((x) => x.memberIds.includes(widgetId))
      if (g) return g
    }
    return undefined
  }

  /**
   * Bundle `widgetIds` (≥2 free widgets) into a new group whose box is their
   * bounding rect. `layout`:
   *  - 'group'  → PRESERVE each member's original size/position (content-relative
   *               to the bounding box) — a frozen layout container.
   *  - 'tabs' / 'mosaic' → a Join: members are re-tiled into a grid.
   * Returns the new group id, or null.
   */
  function createGroup(
    widgetIds: string[],
    dashboardId?: string,
    layout: 'tabs' | 'mosaic' | 'group' = 'tabs'
  ): string | null {
    const d = getDashboard(dashboardId)
    if (!d || d.locked) return null
    const members = widgetIds
      .map((id) => d.widgets.find((w) => w.id === id))
      .filter((w): w is Widget => !!w && !w.groupId)
    if (members.length < 2) return null
    snapshot()
    const minX = Math.min(...members.map((m) => m.fx))
    const minY = Math.min(...members.map((m) => m.fy))
    const maxX = Math.max(...members.map((m) => m.fx + m.fw))
    const maxY = Math.max(...members.map((m) => m.fy + m.fh))
    const gw = maxX - minX
    const gh = maxY - minY
    const group: Group = {
      id: uid(),
      fx: minX,
      fy: minY,
      fw: gw,
      fh: gh,
      title: nextGroupTitle(d, layout === 'group' ? 'group' : 'join'),
      layout,
      memberIds: members.map((m) => m.id),
      activeWidgetId: members[0]!.id
    }
    for (const m of members) {
      m.groupId = group.id
      // A group is a tiled container again — window mode doesn't survive the join.
      clearWindowMode(m)
    }
    if (layout === 'group') {
      // Freeze the arrangement: each member's geometry becomes its position
      // relative to the bounding box…
      for (const m of members) {
        m.fx = (m.fx - minX) / gw
        m.fy = (m.fy - minY) / gh
        m.fw = m.fw / gw
        m.fh = m.fh / gh
      }
      // …then expand members to cover the whole box (no gaps), keeping arrangement.
      const filled = fillGaps(members.map((m) => ({ fx: m.fx, fy: m.fy, fw: m.fw, fh: m.fh })))
      members.forEach((m, i) => Object.assign(m, filled[i]))
    } else {
      retileGroup(d, group)
    }
    d.groups = [...(d.groups ?? []), group]
    return group.id
  }

  /** Add a free widget to an existing group. A 'group' (frozen-layout) container
   *  grows its box to include the widget at its current position; a Join re-tiles. */
  function addToGroup(groupId: string, widgetId: string, dashboardId?: string) {
    const d = getDashboard(dashboardId)
    if (!d || d.locked) return
    const group = (d.groups ?? []).find((g) => g.id === groupId)
    const widget = d.widgets.find((w) => w.id === widgetId)
    if (!group || !widget || widget.groupId) return
    snapshot()
    clearWindowMode(widget)
    if (group.layout === 'group') {
      // Current canvas rects of existing members + the incoming (free) widget.
      const existing = group.memberIds
        .map((id) => d.widgets.find((w) => w.id === id))
        .filter((w): w is Widget => !!w)
        .map((m) => ({ m, rect: projectMemberToCanvas(group, m) }))
      const add = { fx: widget.fx, fy: widget.fy, fw: widget.fw, fh: widget.fh }
      const all = [...existing.map((e) => e.rect), add]
      const minX = Math.min(...all.map((r) => r.fx))
      const minY = Math.min(...all.map((r) => r.fy))
      const maxX = Math.max(...all.map((r) => r.fx + r.fw))
      const maxY = Math.max(...all.map((r) => r.fy + r.fh))
      const gw = maxX - minX
      const gh = maxY - minY
      group.fx = minX
      group.fy = minY
      group.fw = gw
      group.fh = gh
      for (const e of existing) {
        e.m.fx = (e.rect.fx - minX) / gw
        e.m.fy = (e.rect.fy - minY) / gh
        e.m.fw = e.rect.fw / gw
        e.m.fh = e.rect.fh / gh
      }
      widget.fx = (add.fx - minX) / gw
      widget.fy = (add.fy - minY) / gh
      widget.fw = add.fw / gw
      widget.fh = add.fh / gh
      widget.groupId = groupId
      group.memberIds.push(widgetId)
      // Re-expand all members to keep the box gap-free after growing.
      const allMembers = group.memberIds
        .map((id) => d.widgets.find((w) => w.id === id))
        .filter((w): w is Widget => !!w)
      const filled = fillGaps(allMembers.map((m) => ({ fx: m.fx, fy: m.fy, fw: m.fw, fh: m.fh })))
      allMembers.forEach((m, i) => Object.assign(m, filled[i]))
    } else {
      widget.groupId = groupId
      group.memberIds.push(widgetId)
      retileGroup(d, group)
    }
    if (!group.activeWidgetId) group.activeWidgetId = widgetId
  }

  /** Pull one widget out of its group, releasing it to the canvas. Auto-ungroups
   *  a group left with a single member. */
  function removeFromGroup(groupId: string, widgetId: string, dashboardId?: string) {
    const d = getDashboard(dashboardId)
    if (!d || d.locked) return
    const group = (d.groups ?? []).find((g) => g.id === groupId)
    const widget = d.widgets.find((w) => w.id === widgetId)
    if (!group || !widget || widget.groupId !== groupId) return
    snapshot()
    Object.assign(widget, projectMemberToCanvas(group, widget))
    widget.groupId = undefined
    group.memberIds = group.memberIds.filter((id) => id !== widgetId)
    if (group.activeWidgetId === widgetId) group.activeWidgetId = group.memberIds[0]
    if (group.memberIds.length <= 1) releaseGroup(d, group)
    else retileGroup(d, group)
  }

  /** Dissolve a group, keeping all its widgets on the canvas. */
  function ungroup(groupId: string, dashboardId?: string) {
    const d = getDashboard(dashboardId)
    if (!d || d.locked) return
    const group = (d.groups ?? []).find((g) => g.id === groupId)
    if (!group) return
    snapshot()
    releaseGroup(d, group)
  }

  // The Join layout switcher (tabs ↔ mosaic). Members already carry tiled
  // content-relative geometry from creation, so no re-tile is needed here.
  function setGroupLayout(groupId: string, layout: 'tabs' | 'mosaic', dashboardId?: string) {
    const d = getDashboard(dashboardId)
    const group = (d?.groups ?? []).find((g) => g.id === groupId)
    if (!d || d.locked || !group || group.layout === layout) return
    snapshot()
    group.layout = layout
  }

  /** Switch the visible member in 'tabs' layout. Ephemeral — no undo entry. */
  function setGroupActiveTab(groupId: string, widgetId: string, dashboardId?: string) {
    const group = (getDashboard(dashboardId)?.groups ?? []).find((g) => g.id === groupId)
    if (!group || !group.memberIds.includes(widgetId)) return
    group.activeWidgetId = widgetId
  }

  /** Toggle a group's read-only lock. No-op while the dashboard lock owns it. */
  function toggleGroupLock(groupId: string, dashboardId?: string) {
    const d = getDashboard(dashboardId)
    if (!d || d.locked) return
    const group = (d.groups ?? []).find((g) => g.id === groupId)
    if (!group) return
    snapshot()
    group.locked = !group.locked
  }

  function toggleGroupHeader(groupId: string, dashboardId?: string) {
    const group = (getDashboard(dashboardId)?.groups ?? []).find((g) => g.id === groupId)
    if (!group) return
    snapshot()
    group.headerHidden = !group.headerHidden
  }

  /** Patch a group (title, or fx/fy during a drag). */
  function updateGroup(groupId: string, patch: Partial<Group>, dashboardId?: string) {
    const d = getDashboard(dashboardId)
    if (!d || d.locked) return
    const group = (d.groups ?? []).find((g) => g.id === groupId)
    if (!group) return
    snapshot()
    if (touchesGeometry(patch)) d.handArranged = true
    Object.assign(group, patch)
  }

  /** Close a group: archive every member to the widget library, then drop the
   *  group and its members. Use ungroup() to keep the widgets on the canvas. */
  function removeGroup(groupId: string, dashboardId?: string) {
    const d = getDashboard(dashboardId)
    if (!d || d.locked) return
    const group = (d.groups ?? []).find((g) => g.id === groupId)
    if (!group) return
    snapshot()
    const members = d.widgets.filter((w) => group.memberIds.includes(w.id))
    // Member geometry is content-relative — preserved so a redeploy restores the
    // exact arrangement.
    const meta = {
      title: group.title,
      layout: group.layout,
      members: members.map((m) => ({ id: m.id, title: m.title, fx: m.fx, fy: m.fy, fw: m.fw, fh: m.fh }))
    }
    d.widgets = d.widgets.filter((w) => !group.memberIds.includes(w.id))
    d.groups = (d.groups ?? []).filter((g) => g.id !== groupId)
    // Persist the group to the library, THEN archive + delete each member record
    // (sequenced so the group archive reads each record before it's deleted).
    if (import.meta.client) {
      const widgetMeta = members.map((m) => ({ id: m.id, title: m.title }))
      void archiveGroupToLibrary(meta).finally(() => {
        for (const m of widgetMeta) void recycleAndArchive(m)
      })
    }
  }

  /** Deploy a saved group as fresh, independent widgets bundled into a new group,
   *  restoring its layout and each member's relative geometry. */
  async function deployGroup(entry: GroupLibraryEntry, at?: { x: number; y: number }) {
    const d = activeDashboard.value
    if (!d || d.locked || !entry.members.length) return
    beginGesture()
    snapshot()
    const boxGeom = placeOnScreen(d, (items, b) =>
      at ? dropGeometry(at, b) : nextSlotGeometry(items, b, { avoidTiny: avoidTinySlot() }))
    const group: Group = {
      id: uid(),
      ...boxGeom,
      title: nextGroupTitle(d, entry.layout === 'group' ? 'group' : 'join'),
      layout: entry.layout,
      memberIds: []
    }
    for (const m of entry.members) {
      const newId = uid()
      if (m.versions.length) await createWidgetRecord(newId, m.versions, m.activeVersionId)
      d.widgets.push({ id: newId, title: m.title, groupId: group.id, fx: m.fx, fy: m.fy, fw: m.fw, fh: m.fh })
      group.memberIds.push(newId)
    }
    group.activeWidgetId = group.memberIds[0]
    d.groups = [...(d.groups ?? []), group]
    endGesture()
  }

  return {
    getGroup,
    groupForWidget,
    createGroup,
    addToGroup,
    removeFromGroup,
    ungroup,
    setGroupLayout,
    setGroupActiveTab,
    toggleGroupLock,
    toggleGroupHeader,
    updateGroup,
    removeGroup,
    deployGroup
  }
}

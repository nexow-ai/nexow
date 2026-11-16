// Widget groups of the useDashboards facade: frozen "Group with…" boxes and the
// tabs/mosaic Joins — create, add/remove members, ungroup, layout + tab switch,
// lock/header, patch, close (archive) and redeploy from the group library. Built by
// createGroupOps(ctx) inside useDashboards().
import type { ComputedRef, Ref } from 'vue'
import { createWidgetRecord, setWidgetState, putWidgetDataItem, type GroupLibraryEntry } from '~/widgets/db'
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
import { beginWidgetDataOperation } from '~/widgets/db/operationScope'
import { resolveOwnedArchiveSource } from '~/widgets/db/archiveSource'
import { versionFiles } from '~/widgets/files'
import { isCloudMode } from '~/sync/mode'
import { uid as persistenceOwner } from '~/sync/session'
import { commitOutboxJournal } from '~/sync/outbox'
import { notify } from '~/utils/notify'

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
  const rerender = useWidgetRerender()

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
  async function removeGroup(groupId: string, dashboardId?: string, opts: { assertCurrent?: () => void } = {}): Promise<boolean> {
    const d = getDashboard(dashboardId)
    if (!d || d.locked) return false
    const group = (d.groups ?? []).find((g) => g.id === groupId)
    if (!group) return false
    const operation = beginWidgetDataOperation()
    const members = d.widgets.filter((w) => group.memberIds.includes(w.id))
    // Member geometry is content-relative — preserved so a redeploy restores the
    // exact arrangement.
    const meta = {
      title: group.title,
      layout: group.layout,
      members: members.map((m) => ({ id: m.id, title: m.title, fx: m.fx, fy: m.fy, fw: m.fw, fh: m.fh }))
    }
    try {
      opts.assertCurrent?.()
      if (import.meta.client) {
        await archiveGroupToLibrary(meta, { resumeSources: true, assertCurrent: opts.assertCurrent })
        operation.assert()
        opts.assertCurrent?.()
        await Promise.all(members.map(member => recycleAndArchive({ id: member.id, title: member.title })))
      }
      operation.assert()
      opts.assertCurrent?.()
      if (getDashboard(dashboardId) !== d || d.locked || !d.groups?.includes(group)
        || group.memberIds.length !== members.length || group.memberIds.some(id => !members.some(member => member.id === id))) return false
      snapshot()
      d.widgets = d.widgets.filter((w) => !group.memberIds.includes(w.id))
      d.groups = (d.groups ?? []).filter((g) => g.id !== groupId)
      return true
    } catch (error) {
      notify({ level: 'error', title: 'Group could not be closed', description: error instanceof Error ? error.message : 'Its widgets have been kept. Try again.' })
      return false
    } finally { operation.dispose() }
  }

  /** Deploy a saved group as fresh, independent widgets bundled into a new group,
   *  restoring its layout and each member's relative geometry. */
  async function deployGroup(entry: GroupLibraryEntry, at?: { x: number; y: number }) {
    const d = activeDashboard.value
    if (!d || d.locked || !entry.members.length) return
    const operation = beginWidgetDataOperation(), ownerId = persistenceOwner()
    let gesture = false
    try {
      const sources = entry.resumeSources ? new Map(entry.resumeSources.map(source => [source.ref, source])) : null
      if (sources && sources.size !== entry.resumeSources!.length) throw new Error('The saved group sources are incomplete. Its archive has been kept.')
      const planned: Array<{ id: string; member: GroupLibraryEntry['members'][number]; shared: boolean }> = []
      let recovered = false
      for (const [index, member] of entry.members.entries()) {
        const source = sources?.get(String(index))
        if (sources && !source) throw new Error('A saved group member source is missing. Its archive has been kept.')
        const version = member.versions.find(item => item.id === member.activeVersionId) ?? member.versions.at(-1)
        const original = source ? await resolveOwnedArchiveSource(source, version ? versionFiles(version) : undefined) : null
        operation.assert()
        const id = original?.widgetId ?? uid()
        if (!original) {
          if (source && !source.runtimeData) throw new Error('The original widget was deleted and its private backup is unavailable. Its group archive has been kept.')
          if (member.versions.length) await createWidgetRecord(id, member.versions, member.activeVersionId)
          operation.assert()
          if (source?.runtimeData) {
            recovered = true
            await setWidgetState(id, JSON.parse(JSON.stringify(source.runtimeData.state)))
            operation.assert()
            for (const item of source.runtimeData.items) {
              await putWidgetDataItem({ ...JSON.parse(JSON.stringify(item)), widgetId: id })
              operation.assert()
            }
          }
        }
        planned.push({ id, member, shared: original?.shared ?? false })
      }
      if (new Set(planned.map(item => item.id)).size !== planned.length) throw new Error('The saved group repeats a source widget. Its archive has been kept.')
      if (entry.resumeSources && isCloudMode()) commitOutboxJournal(ownerId)
      operation.assert()
      if (activeDashboard.value !== d || d.locked) throw new Error('The destination screen changed. Reopen the group archive to retry.')
      const existing = d.groups?.find(group => group.memberIds.length === planned.length && planned.every(item => group.memberIds.includes(item.id)))
      if (entry.resumeSources && existing) {
        for (const item of planned) if (item.shared) rerender.rerender(item.id)
        return existing.id
      }
      beginGesture()
      gesture = true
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
      for (const { id, member: m, shared } of planned) {
        const current = d.widgets.find(widget => widget.id === id)
        if (current?.groupId) removeFromGroup(current.groupId, id, d.id)
        if (current) {
          clearWindowMode(current)
          Object.assign(current, { groupId: group.id, fx: m.fx, fy: m.fy, fw: m.fw, fh: m.fh })
        } else d.widgets.push({ id, title: m.title, groupId: group.id, fx: m.fx, fy: m.fy, fw: m.fw, fh: m.fh })
        group.memberIds.push(id)
        if (shared) rerender.rerender(id)
      }
      group.activeWidgetId = group.memberIds[0]
      d.groups = [...(d.groups ?? []), group]
      if (recovered) notify({ level: 'info', title: 'Restored archived widget copies', description: 'Their original sources were deleted. The recovered copies use the data saved with this group.' })
      return group.id
    } catch (error) {
      notify({ level: 'error', title: 'Group could not be restored', description: error instanceof Error ? error.message : 'Its archive has been kept. Try again.' })
      throw error
    } finally { if (gesture) endGesture(); operation.dispose() }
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

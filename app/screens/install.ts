// Turning a screen bundle back into live canvas objects.
//
// The inverse of ./capture.ts, and pure: it returns everything to write, and the caller
// (useScreenBundle) performs the I/O. That split is what makes the hard part testable —
// the hard part being the remap.
//
// EVERY ID IS RE-MINTED. Widget ids, group ids, version ids, link ids, board-element ids.
// A bundle carries folder-name refs precisely so it does not carry the ids of the device
// that made it, and an import that reused them would be an import you could only ever do
// once: a second copy of the same screen would share records with the first, and editing
// one would edit both. Fresh ids mean a screen can be imported twice, or imported back
// onto the machine it came from, and be a genuinely separate thing.
//
// Re-minting version ids has one consequence that has to be paid for rather than ignored:
// a chat turn points at the version it built (`versionId`), and the rail's "Widget updated"
// button follows that pointer. So the chat is remapped through the SAME map as the version
// list — the transcript keeps working, which no other copy path in the app manages.
//
// What the import refuses to take on faith: the tree caps (MAX_FILES / MAX_TREE_CHARS),
// the history cap, the chat cap and the draft cap are all re-applied here. A bundle is a
// file from outside the app, and the storage limits are the app's, not the file's.

import { commitFields, validateFiles, type WidgetFile } from '~/widgets/files'
import { MAX_CHAT_MESSAGES, MAX_DRAFT_CHARS, pruneVersions } from '~/widgets/db/prune'
import type { WidgetChatMessage, WidgetRecord, WidgetVersion } from '~/widgets/db'
import type { WidgetAttachment } from '~/widgets/db/attachmentDb'
import type { Link, LinkVersion } from '~/widgets/db/linkDb'
import { copiedLineage, newLineage, type LineageInstall } from '~/widgets/lineage'
import type { Dashboard, Group, Widget } from '~/composables/widgets/useDashboards'
import type { ScreenBundle, BundleWidget } from '~/screens/bundle'
import { reidBoardElements } from '~/utils/dashboard/boardElement'

/** Everything one imported widget needs written, in the shape the stores take it. */
export interface WidgetInstall {
  record: WidgetRecord
  state: Record<string, unknown>
  store: { key: string; value: unknown; updatedAt: number }[]
  attachments: WidgetAttachment[]
  thumbnail?: string
}

export interface BundleInstall {
  dashboard: Dashboard
  widgets: WidgetInstall[]
  links: Link[]
  /** Widgets in the file that could not be imported, by title — surfaced, never silent. */
  skipped: string[]
}

/** The tree a bundle version becomes, or null when it breaks the storage caps. A file
 *  from outside the app gets the same validation a build does. */
function storableTree(files: WidgetFile[]): { code: string; files?: WidgetFile[] } | null {
  const stored = commitFields({ files })
  return validateFiles(stored.files ?? [{ path: 'index.js', code: stored.code }]) ? null : stored
}

/**
 * One widget's versions, with fresh ids, plus the map from the bundle's ids to them.
 *
 * Returns the map as well as the list because the chat needs it: remapping the two
 * independently is how a transcript ends up pointing at versions that do not exist.
 */
function remapVersions(
  widget: BundleWidget,
  newId: () => string
): { versions: WidgetVersion[]; activeVersionId: string | null; idMap: Map<string, string> } {
  const idMap = new Map<string, string>()
  const kept: { source: BundleWidget['versions'][number]; version: WidgetVersion }[] = []
  for (const v of widget.versions) {
    const stored = storableTree(v.files)
    if (!stored) continue
    const id = newId()
    idMap.set(v.id, id)
    const { dir: _dir, files: _files, parentId: _parentId, ...rest } = v
    kept.push({ source: v, version: { ...rest, id, ...stored } })
  }
  // Parents are re-pointed in a second pass: a version's parent may appear after it in
  // the list, and a forward reference remapped on the fly would dangle.
  for (const { source, version } of kept) {
    const parentId = source.parentId ? idMap.get(source.parentId) : undefined
    if (parentId) version.parentId = parentId
  }
  const versions = kept.map((k) => k.version)
  const activeId = widget.activeVersionId ? idMap.get(widget.activeVersionId) : undefined
  const active = activeId ?? versions[versions.length - 1]?.id ?? null
  return { versions: pruneVersions(versions, active), activeVersionId: active, idMap }
}

/** The thread as it lands: capped, re-pointed at the new version ids, and stripped of the
 *  in-flight markers a live thread carries (an imported turn is never mid-build). */
function remapChat(chat: WidgetChatMessage[] | undefined, idMap: Map<string, string>, newId: () => string): WidgetChatMessage[] {
  if (!chat?.length) return []
  const recent = chat.length > MAX_CHAT_MESSAGES ? chat.slice(chat.length - MAX_CHAT_MESSAGES) : chat
  return recent.map((message) => {
    // `versionId` is dropped out of the spread and put back only when it RESOLVED: a
    // pointer to a version that did not survive the import would otherwise be left
    // naming the exporting device's id, which the rail would try to follow.
    const { pending: _pending, pendingSince: _pendingSince, versionId, ...rest } = message
    const mapped = versionId ? idMap.get(versionId) : undefined
    return {
      ...rest,
      // Message ids are re-minted for the same reason version ids are: a thread merge
      // (see mergeChatThreads) keys on them, and two copies of one screen must not both
      // claim the same turn.
      id: newId(),
      ...(mapped ? { versionId: mapped } : {})
    }
  })
}

/** The lineage the copy carries: the same widget, arrived from a file. A widget with no
 *  lineage in the bundle starts one, dated from its oldest commit. */
function installedLineage(widget: BundleWidget, versions: WidgetVersion[], install: LineageInstall, newId: () => string) {
  if (widget.lineage) return copiedLineage(widget.lineage, install)
  return newLineage(newId(), versions[0]?.createdAt ?? Date.now(), {
    authorId: versions[0]?.provenance?.authorId,
    authorUsername: versions[0]?.provenance?.authorUsername
  })
}

/**
 * Build one screen from a bundle.
 *
 * `newId` is injected so tests get deterministic ids and the app gets crypto.randomUUID.
 * `name` overrides the bundle's screen name (the caller de-duplicates it against the
 * workspace's existing screens).
 */
export function buildScreenBundle(
  bundle: ScreenBundle,
  newId: () => string,
  opts: { name?: string; install?: LineageInstall } = {}
): BundleInstall {
  const install = opts.install ?? { source: 'file' as const, at: Date.now() }
  const idByRef = new Map<string, string>()
  const refOf = (ref: string): string => {
    let id = idByRef.get(ref)
    if (!id) {
      id = newId()
      idByRef.set(ref, id)
    }
    return id
  }

  // Groups first: a member's box needs its group's new id while it is being built.
  const groups: Group[] = []
  const groupRefs = new Set<string>()
  for (const g of bundle.groups) {
    groupRefs.add(g.ref)
    groups.push({
      id: refOf(g.ref),
      fx: g.fx,
      fy: g.fy,
      fw: g.fw,
      fh: g.fh,
      ...(typeof g.mobileFh === 'number' ? { mobileFh: g.mobileFh } : {}),
      title: g.title,
      layout: g.layout,
      memberIds: [],
      ...(g.locked ? { locked: true } : {}),
      ...(g.headerHidden ? { headerHidden: true } : {})
    })
  }

  const boxes: Widget[] = []
  const widgets: WidgetInstall[] = []
  const skipped: string[] = []
  const installedRefs = new Set<string>()

  for (const w of bundle.widgets) {
    const { versions, activeVersionId, idMap } = remapVersions(w, newId)
    if (!versions.length) {
      skipped.push(w.title)
      continue
    }
    const widgetId = refOf(w.ref)
    installedRefs.add(w.ref)
    const inGroup = !!w.box.groupRef && groupRefs.has(w.box.groupRef)
    boxes.push({
      id: widgetId,
      title: w.title,
      fx: w.box.fx,
      fy: w.box.fy,
      fw: w.box.fw,
      fh: w.box.fh,
      ...(typeof w.box.mobileFh === 'number' ? { mobileFh: w.box.mobileFh } : {}),
      ...(inGroup ? { groupId: refOf(w.box.groupRef!) } : {}),
      ...(w.box.locked ? { locked: true } : {}),
      ...(w.box.headerHidden ? { headerHidden: true } : {}),
      ...(w.box.hidden ? { hidden: true } : {}),
      ...(typeof w.box.contentZoom === 'number' ? { contentZoom: w.box.contentZoom } : {}),
      ...(w.box.tiled ? { tiled: true } : {}),
      ...(w.box.tileRestore ? { tileRestore: { ...w.box.tileRestore } } : {})
    })

    const chat = remapChat(w.chat, idMap, newId)
    widgets.push({
      record: {
        widgetId,
        versions,
        activeVersionId,
        lineage: installedLineage(w, versions, install, newId),
        ...(chat.length ? { chat } : {}),
        ...(w.ancestry?.length ? { ancestry: w.ancestry } : {}),
        ...(w.meta ? { meta: w.meta } : {}),
        ...(w.origin ? { origin: w.origin } : {}),
        ...(w.draft ? { draft: w.draft.slice(0, MAX_DRAFT_CHARS) } : {}),
        ...(w.venues?.length ? { venues: w.venues } : {}),
        ...(w.api ? { api: w.api } : {})
      },
      state: w.state ?? {},
      store: (w.store ?? []).map((item) => ({ key: item.key, value: item.value, updatedAt: item.updatedAt })),
      attachments: (w.attachments ?? []).map((a) => ({
        id: newId(),
        widgetId,
        kind: a.kind,
        targetId: a.targetId,
        label: a.label,
        enabled: a.enabled !== false,
        createdAt: a.createdAt,
        updatedAt: a.updatedAt
      })),
      ...(w.thumbnail ? { thumbnail: w.thumbnail } : {})
    })
  }

  // Membership in bundle order, skipping members whose widget did not import.
  for (const g of bundle.groups) {
    const group = groups.find((x) => x.id === idByRef.get(g.ref))
    if (!group) continue
    group.memberIds = g.memberRefs.filter((ref) => installedRefs.has(ref)).map(refOf)
    const active = g.activeMemberRef && installedRefs.has(g.activeMemberRef) ? refOf(g.activeMemberRef) : group.memberIds[0]
    if (active) group.activeWidgetId = active
  }

  // A group emptied by that filter releases its (now free) members back to the canvas.
  const surviving = groups.filter((g) => g.memberIds.length > 0)
  const survivingIds = new Set(surviving.map((g) => g.id))
  for (const box of boxes) {
    if (box.groupId && !survivingIds.has(box.groupId)) delete box.groupId
  }

  const links: Link[] = []
  for (const l of bundle.links) {
    if (!installedRefs.has(l.sourceRef) || !installedRefs.has(l.targetRef)) continue
    const versionIds = new Map<string, string>()
    const versions: LinkVersion[] = l.versions.map((v) => {
      const id = newId()
      versionIds.set(v.id, id)
      return {
        id,
        prompt: v.prompt,
        code: v.code,
        createdAt: v.createdAt,
        ...(v.parentId ? { parentId: v.parentId } : {})
      }
    })
    for (const v of versions) {
      const source = l.versions.find((s) => versionIds.get(s.id) === v.id)
      v.parentId = source?.parentId ? versionIds.get(source.parentId) : undefined
      if (!v.parentId) delete v.parentId
    }
    const active = (l.activeVersionId && versionIds.get(l.activeVersionId)) || versions[versions.length - 1]?.id || null
    links.push({
      id: newId(),
      sourceWidgetId: refOf(l.sourceRef),
      targetWidgetId: refOf(l.targetRef),
      title: l.title,
      enabled: l.enabled !== false,
      bidirectional: !!l.bidirectional,
      versions: pruneVersions(versions, active),
      activeVersionId: active,
      createdAt: l.createdAt,
      updatedAt: l.updatedAt
    })
  }

  // Whiteboard annotations: pure data, fresh ids — connectors rebound to the new ids of
  // the elements, widgets and groups they join.
  const boardElements = reidBoardElements(bundle.screen.boardElements ?? [], newId, (ref) => idByRef.get(ref))

  // The phone stack order came out as refs; put it back as the ids they became, keeping
  // only entries whose box actually landed.
  const mobileOrder = (bundle.screen.mobileOrder ?? [])
    .filter((ref) => installedRefs.has(ref) || survivingIds.has(idByRef.get(ref) ?? ''))
    .map(refOf)

  const dashboard: Dashboard = {
    id: newId(),
    name: (opts.name ?? bundle.screen.name ?? '').trim() || 'Screen',
    widgets: boxes,
    ...(surviving.length ? { groups: surviving } : {}),
    ...(boardElements.length ? { boardElements } : {}),
    ...(bundle.screen.locked ? { locked: true } : {}),
    ...(bundle.screen.allowXScroll ? { allowXScroll: true } : {}),
    ...(bundle.screen.allowYScroll ? { allowYScroll: true } : {}),
    ...(typeof bundle.screen.zoom === 'number' ? { zoom: bundle.screen.zoom } : {}),
    ...(bundle.screen.handArranged ? { handArranged: true } : {}),
    ...(mobileOrder.length ? { mobileOrder } : {}),
    ...(bundle.screen.icon ? { icon: bundle.screen.icon } : {})
  }

  return { dashboard, widgets, links, skipped }
}

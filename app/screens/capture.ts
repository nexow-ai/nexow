// Reading a live screen out of the app, whole.
//
// The inverse of ./install.ts, and the wide cousin of app/marketplace/capture.ts: where
// the publish capture takes the one runnable version of each widget and drops everything
// else, this takes everything. Geometry from the workspace tree, code and history and the
// conversation from the widget record, runtime state and ctx.store items and declared
// attachments from their own stores, and the wires whose BOTH endpoints are on this screen.
//
// What it deliberately leaves behind, in every case because it is the DEVICE's and not the
// screen's:
//
//   • credentials of any kind — the connections a widget reads through are named (`venues`)
//     but never carried; the importing device connects with its own keys or not at all
//   • live-collaboration pointers (collabId / collabOwned), which name a session that does
//     not exist anywhere else
//   • logs and CPU/memory metrics, which are this machine's telemetry
//   • `dataCalls` — the record of reads that ACTUALLY RAN here, which is what gates
//     publishing a data endpoint. It is an observation, not a setting: a file cannot
//     vouch for what a widget did, and the copy re-earns the list the first time it runs
//   • chat attachment BYTES — the metadata travels (so the transcript stays honest about
//     what the model was shown) but a base64 screenshot is not part of a screen
//
// I/O only against the local record stores; nothing here touches the network.

import {
  getThumbnail,
  getWidgetRecord,
  getWidgetState,
  listWidgetData,
  type WidgetRecord
} from '~/widgets/db'
import { getAttachmentsForWidget } from '~/widgets/db/attachmentDb'
import { getAllLinks, type Link } from '~/widgets/db/linkDb'
import { versionFiles } from '~/widgets/files'
import type { Dashboard } from '~/composables/widgets/useDashboards'
import {
  ACTIVE_DIR,
  SCREEN_BUNDLE_FORMAT,
  SCREEN_BUNDLE_VERSION,
  folderRef,
  versionDir,
  type BundleGroup,
  type BundleLink,
  type BundleLinkVersion,
  type BundleVersion,
  type BundleWidget,
  type ScreenBundle
} from '~/screens/bundle'
import { remapBoardEnds } from '~/utils/dashboard/boardElement'

/** The version that runs, with the newest as the fallback — the same rule the canvas
 *  itself applies when `activeVersionId` names something that is no longer there. */
function activeIdOf(record: WidgetRecord): string | null {
  const versions = record.versions ?? []
  if (!versions.length) return null
  const active = record.activeVersionId && versions.some((v) => v.id === record.activeVersionId)
  return active ? record.activeVersionId : versions[versions.length - 1]!.id
}

/**
 * Where each version's files are written.
 *
 * The ACTIVE version goes to `src/` — open a widget folder and the code you are looking at
 * is the code that runs. Every other version keeps its position in the history as its
 * folder number, so `versions/` reads in commit order and the gap where `src` was taken
 * from is itself legible.
 */
function bundleVersions(record: WidgetRecord, activeVersionId: string | null): BundleVersion[] {
  return (record.versions ?? []).map((v, i) => {
    const { code: _code, files: _files, ...rest } = v
    return { ...rest, dir: v.id === activeVersionId ? ACTIVE_DIR : versionDir(i, v.id), files: versionFiles(v) }
  })
}

/** Chat as it travels: attachment BYTES never lived on the record, but strip anything
 *  transient the live thread may still be carrying (a turn mid-flight). */
function bundleChat(record: WidgetRecord): BundleWidget['chat'] {
  const chat = record.chat ?? []
  if (!chat.length) return undefined
  return chat.map(({ pending: _pending, pendingSince: _pendingSince, ...rest }) => rest)
}

/** One widget: its box, its record, and everything stored beside the record. */
async function captureWidget(
  box: Dashboard['widgets'][number],
  ref: string,
  groupRefById: Map<string, string>
): Promise<BundleWidget | null> {
  const record = await getWidgetRecord(box.id)
  if (!record?.versions?.length) return null
  const activeVersionId = activeIdOf(record)
  const versions = bundleVersions(record, activeVersionId)
  if (!versions.length) return null

  const chat = bundleChat(record)
  const [state, store, attachments, thumbnail] = await Promise.all([
    getWidgetState(box.id).catch(() => ({})),
    listWidgetData(box.id).catch(() => []),
    getAttachmentsForWidget(box.id).catch(() => []),
    getThumbnail(box.id).catch(() => undefined)
  ])

  return {
    ref,
    title: box.title,
    box: {
      fx: box.fx,
      fy: box.fy,
      fw: box.fw,
      fh: box.fh,
      ...(typeof box.mobileFh === 'number' ? { mobileFh: box.mobileFh } : {}),
      ...(box.locked ? { locked: true } : {}),
      ...(box.headerHidden ? { headerHidden: true } : {}),
      ...(box.hidden ? { hidden: true } : {}),
      ...(typeof box.contentZoom === 'number' && box.contentZoom !== 1 ? { contentZoom: box.contentZoom } : {}),
      ...(box.tiled ? { tiled: true } : {}),
      ...(box.tileRestore ? { tileRestore: { ...box.tileRestore } } : {}),
      ...(box.groupId && groupRefById.has(box.groupId) ? { groupRef: groupRefById.get(box.groupId)! } : {})
    },
    activeVersionId,
    versions,
    ...(chat ? { chat } : {}),
    ...(record.draft ? { draft: record.draft } : {}),
    ...(record.meta ? { meta: record.meta } : {}),
    ...(record.lineage ? { lineage: record.lineage } : {}),
    ...(record.ancestry?.length ? { ancestry: record.ancestry } : {}),
    ...(record.origin ? { origin: record.origin } : {}),
    ...(record.venues?.length ? { venues: record.venues } : {}),
    ...(record.api ? { api: record.api } : {}),
    ...(Object.keys(state).length ? { state } : {}),
    ...(store.length ? { store: store.map((d) => ({ key: d.key, value: d.value, updatedAt: d.updatedAt })) } : {}),
    ...(attachments.length
      ? {
          attachments: attachments.map((a) => ({
            kind: a.kind,
            targetId: a.targetId,
            label: a.label,
            enabled: a.enabled,
            createdAt: a.createdAt,
            updatedAt: a.updatedAt
          }))
        }
      : {}),
    ...(thumbnail?.dataUrl ? { thumbnail: thumbnail.dataUrl } : {})
  }
}

/** Wires with both endpoints on this screen. One whose far end is elsewhere would import
 *  as a wire to nothing, so it stays behind with the screen that owns the other half. */
function captureLinks(links: readonly Link[], refByWidgetId: Map<string, string>): BundleLink[] {
  const out: BundleLink[] = []
  let index = 0
  for (const link of links) {
    const sourceRef = refByWidgetId.get(link.sourceWidgetId)
    const targetRef = refByWidgetId.get(link.targetWidgetId)
    if (!sourceRef || !targetRef) continue
    const versions: BundleLinkVersion[] = (link.versions ?? [])
      .filter((v) => v.code?.trim())
      .map((v, i) => ({
        id: v.id,
        prompt: v.prompt,
        createdAt: v.createdAt,
        ...(v.parentId ? { parentId: v.parentId } : {}),
        dir: v.id === link.activeVersionId ? ACTIVE_DIR : versionDir(i, v.id),
        code: v.code
      }))
    if (!versions.length) continue
    // Same fallback as a widget's: an active id pointing at a version that carried no
    // code is answered by the newest one that did.
    const activeVersionId = versions.some((v) => v.id === link.activeVersionId)
      ? link.activeVersionId
      : versions[versions.length - 1]!.id
    // The active version has to live in `src/`, which the map above only did for an id
    // that was still there — re-point it when the fallback moved.
    for (const v of versions) if (v.id === activeVersionId) v.dir = ACTIVE_DIR
    out.push({
      ref: folderRef(index++, link.title, 'wire'),
      sourceRef,
      targetRef,
      title: link.title,
      enabled: link.enabled,
      bidirectional: link.bidirectional,
      createdAt: link.createdAt,
      updatedAt: link.updatedAt,
      activeVersionId,
      versions
    })
  }
  return out
}

/**
 * Snapshot a whole screen.
 *
 * `links` is injected so a caller capturing several screens loads the link store once.
 * Returns null when the screen has nothing on it at all — neither a widget with code nor
 * a whiteboard annotation, which is an empty canvas and not worth a file.
 */
export async function captureScreenBundle(
  dashboard: Dashboard,
  links: readonly Link[],
  opts: { appVersion?: string; at?: number } = {}
): Promise<ScreenBundle | null> {
  // Group refs first: a widget's box names its group, so the group's folder-style ref has
  // to exist before any box is written.
  const groupRefById = new Map<string, string>()
  ;(dashboard.groups ?? []).forEach((g, i) => groupRefById.set(g.id, folderRef(i, g.title, 'group')))

  const widgets: BundleWidget[] = []
  const refByWidgetId = new Map<string, string>()
  let index = 0
  for (const box of dashboard.widgets) {
    const ref = folderRef(index, box.title, 'widget')
    const widget = await captureWidget(box, ref, groupRefById)
    if (!widget) continue
    widgets.push(widget)
    refByWidgetId.set(box.id, ref)
    index++
  }

  // A group keeps only the members that made it into the bundle, and a group left with
  // none is dropped — exactly the consistency rule the publish capture applies.
  const groups: BundleGroup[] = []
  for (const g of dashboard.groups ?? []) {
    const memberRefs = g.memberIds.map((id) => refByWidgetId.get(id)).filter((r): r is string => !!r)
    if (!memberRefs.length) continue
    const active = g.activeWidgetId ? refByWidgetId.get(g.activeWidgetId) : undefined
    groups.push({
      ref: groupRefById.get(g.id)!,
      title: g.title,
      fx: g.fx,
      fy: g.fy,
      fw: g.fw,
      fh: g.fh,
      ...(typeof g.mobileFh === 'number' ? { mobileFh: g.mobileFh } : {}),
      layout: g.layout,
      memberRefs,
      activeMemberRef: active && memberRefs.includes(active) ? active : memberRefs[0],
      ...(g.locked ? { locked: true } : {}),
      ...(g.headerHidden ? { headerHidden: true } : {})
    })
  }

  // A widget whose group did not survive is free again, or it would import pointing at a
  // group that is not in the file.
  const groupRefs = new Set(groups.map((g) => g.ref))
  for (const w of widgets) {
    if (w.box.groupRef && !groupRefs.has(w.box.groupRef)) delete w.box.groupRef
  }

  // A connector attached to a widget or group names it by id; the file speaks refs, so
  // the import can rebind it to whatever id the box becomes.
  const elementIds = new Set((dashboard.boardElements ?? []).map((e) => e.id))
  const boardElements = (dashboard.boardElements ?? []).map((e) =>
    remapBoardEnds(e, (id) => refByWidgetId.get(id) ?? groupRefById.get(id) ?? (elementIds.has(id) ? id : undefined)))
  if (!widgets.length && !boardElements.length) return null

  // The phone stack order is written in canvas-level box ids; translate to refs so it
  // survives the id remap on import.
  const mobileOrder = (dashboard.mobileOrder ?? [])
    .map((id) => refByWidgetId.get(id) ?? groupRefById.get(id))
    .filter((ref): ref is string => !!ref && (groupRefs.has(ref) || widgets.some((w) => w.ref === ref)))

  return {
    format: SCREEN_BUNDLE_FORMAT,
    bundleVersion: SCREEN_BUNDLE_VERSION,
    exportedAt: opts.at ?? Date.now(),
    ...(opts.appVersion ? { appVersion: opts.appVersion } : {}),
    screen: {
      name: dashboard.name,
      ...(dashboard.icon ? { icon: dashboard.icon } : {}),
      ...(dashboard.locked ? { locked: true } : {}),
      ...(dashboard.allowXScroll ? { allowXScroll: true } : {}),
      ...(dashboard.allowYScroll ? { allowYScroll: true } : {}),
      ...(typeof dashboard.zoom === 'number' ? { zoom: dashboard.zoom } : {}),
      ...(dashboard.handArranged ? { handArranged: true } : {}),
      ...(mobileOrder.length ? { mobileOrder } : {}),
      ...(boardElements.length ? { boardElements } : {})
    },
    widgets,
    groups,
    links: captureLinks(links, refByWidgetId)
  }
}

/** Snapshot one screen, loading the link store for it. */
export async function captureScreen(dashboard: Dashboard, opts: { appVersion?: string } = {}) {
  return captureScreenBundle(dashboard, await getAllLinks(), opts)
}

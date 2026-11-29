// Capturing a live screen / workspace as a publishable payload.
//
// The canvas stores geometry in the workspaces blob and CODE in IndexedDB (one
// record per widget, one per link), so capturing is a join across the two: walk the
// screen's boxes, pull each widget's active version code, and keep the links whose
// BOTH endpoints travel with it. Widgets that have never generated code are dropped
// (an empty box is not worth shipping), and groups/links left dangling by that are
// dropped with them, so a captured payload is always internally consistent.
//
// Pure-ish: the only I/O is reading the local records. Nothing here talks to the
// network — publishing is a separate step (useAssetPublish).

import type { Dashboard, Workspace } from '~/composables/widgets/useDashboards'
import { getWidgetRecord, type WidgetRecord, type WidgetVersion } from '~/widgets/db'
import { isSingleFile, scannableCode, versionFiles, type WidgetFile } from '~/widgets/files'
import { publishableHistory } from '~/widgets/history'
import { activeLinkCode, getAllLinks, type Link } from '~/widgets/db/linkDb'
import type { AssetGroup, AssetLink, AssetWidget, ScreenPayload } from '~/marketplace/assetTypes'

/** The active version of a widget record (the newest as a fallback; undefined when
 *  it has none). */
export function activeWidgetVersion(record: WidgetRecord | undefined): WidgetVersion | undefined {
  if (!record?.versions?.length) return undefined
  const active = record.activeVersionId
    ? record.versions.find((v) => v.id === record.activeVersionId)
    : undefined
  return active ?? record.versions[record.versions.length - 1]
}

/** The active version's code of a widget record ('' when it has none). */
export function activeWidgetCode(record: WidgetRecord | undefined): string {
  return activeWidgetVersion(record)?.code ?? ''
}

/** The `files` key a captured widget carries — only for a real tree, so a
 *  single-file widget's payload is byte-for-byte what it was. */
function capturedFiles(version: WidgetVersion | undefined): { files?: WidgetFile[] } {
  if (!version) return {}
  const tree = versionFiles(version)
  return isSingleFile(tree) ? {} : { files: tree }
}

/** Links whose two endpoints are both in `widgetIds` — the rest belong to another
 *  screen and would install as broken wires. */
export function linksWithin(links: Link[], widgetIds: ReadonlySet<string>): AssetLink[] {
  const out: AssetLink[] = []
  for (const link of links) {
    if (!widgetIds.has(link.sourceWidgetId) || !widgetIds.has(link.targetWidgetId)) continue
    const code = activeLinkCode(link)
    if (!code.trim()) continue
    out.push({
      sourceRef: link.sourceWidgetId,
      targetRef: link.targetWidgetId,
      title: link.title,
      code,
      enabled: link.enabled,
      ...(link.bidirectional ? { bidirectional: true } : {})
    })
  }
  return out
}

/**
 * Snapshot one screen. `links` is passed in (rather than read here) so capturing a
 * whole workspace loads the link store once instead of once per screen.
 * Returns null when the screen has nothing runnable on it.
 */
export async function captureScreenPayload(
  dashboard: Dashboard,
  links: Link[]
): Promise<ScreenPayload | null> {
  const widgets: AssetWidget[] = []
  const kept = new Set<string>()

  for (const w of dashboard.widgets) {
    const record = await getWidgetRecord(w.id)
    const version = activeWidgetVersion(record)
    const code = version?.code ?? ''
    if (!code.trim()) continue
    kept.add(w.id)
    // Identity + commit record travel with the code. Without them a published screen
    // installed as a set of authorless widgets, and every contributor to each one was
    // erased at the moment of publication.
    const history = publishableHistory(record?.ancestry, record?.versions ?? [])
    widgets.push({
      ref: w.id,
      title: w.title,
      fx: w.fx,
      fy: w.fy,
      fw: w.fw,
      fh: w.fh,
      code,
      ...capturedFiles(version),
      ...(record?.lineage ? { lineage: record.lineage } : {}),
      ...(history.length ? { history } : {}),
      ...(w.groupId ? { groupRef: w.groupId } : {}),
      ...(w.locked ? { locked: true } : {}),
      ...(w.headerHidden ? { headerHidden: true } : {}),
      ...(w.hidden ? { hidden: true } : {}),
      ...(typeof w.contentZoom === 'number' && w.contentZoom !== 1 ? { contentZoom: w.contentZoom } : {})
    })
  }

  // Whiteboard annotations travel with the screen: pure data (no code, no
  // records), copied field-by-field so nothing else on the element leaks.
  const boardElements = (dashboard.boardElements ?? []).map((e) => ({
    id: e.id,
    kind: e.kind,
    fx: e.fx,
    fy: e.fy,
    fw: e.fw,
    fh: e.fh,
    ...(e.above ? { above: true } : {}),
    ...(e.content ? { content: e.content } : {}),
    ...(e.src ? { src: e.src } : {}),
    ...(e.color ? { color: e.color } : {}),
    ...(typeof e.fontSize === 'number' ? { fontSize: e.fontSize } : {}),
    ...(typeof e.thickness === 'number' ? { thickness: e.thickness } : {}),
    ...(typeof e.filled === 'boolean' ? { filled: e.filled } : {}),
    ...(e.dir ? { dir: e.dir } : {}),
    ...(e.reverse ? { reverse: true } : {}),
    // Widget refs here ARE widget ids, so a connector's ends travel unchanged.
    ...(e.from && e.to ? { from: e.from, to: e.to } : {}),
    ...(e.route ? { route: e.route } : {}),
    ...(e.head ? { head: e.head } : {}),
    ...(e.kind === 'note' && e.media ? { media: e.media } : {}),
    ...(e.rotation ? { rotation: e.rotation } : {}),
    ...(e.points?.length ? { points: e.points } : {})
  }))

  if (!widgets.length && !boardElements.length) return null

  // A group survives only with at least one member that made the cut; members that
  // didn't are pruned from its list (and from activeMemberRef).
  const groups: AssetGroup[] = []
  for (const g of dashboard.groups ?? []) {
    const memberRefs = g.memberIds.filter((id) => kept.has(id))
    if (!memberRefs.length) continue
    groups.push({
      ref: g.id,
      title: g.title,
      fx: g.fx,
      fy: g.fy,
      fw: g.fw,
      fh: g.fh,
      layout: g.layout,
      memberRefs,
      ...(g.activeWidgetId && memberRefs.includes(g.activeWidgetId)
        ? { activeMemberRef: g.activeWidgetId }
        : { activeMemberRef: memberRefs[0] }),
      ...(g.locked ? { locked: true } : {}),
      ...(g.headerHidden ? { headerHidden: true } : {})
    })
  }

  // A widget whose group was pruned becomes a free widget again — otherwise it would
  // install pointing at a group that isn't there.
  const groupRefs = new Set(groups.map((g) => g.ref))
  for (const w of widgets) {
    if (w.groupRef && !groupRefs.has(w.groupRef)) delete w.groupRef
  }

  return {
    title: dashboard.name,
    widgets,
    groups,
    links: linksWithin(links, kept),
    ...(boardElements.length ? { boardElements } : {}),
    ...(dashboard.allowXScroll ? { allowXScroll: true } : {}),
    ...(dashboard.allowYScroll ? { allowYScroll: true } : {})
  }
}

/** Snapshot every screen of a workspace that has something on it. */
export async function captureWorkspacePayload(
  workspace: Workspace
): Promise<{ title: string; icon?: string; screens: ScreenPayload[] } | null> {
  const links = await getAllLinks()
  const screens: ScreenPayload[] = []
  for (const d of workspace.dashboards) {
    const screen = await captureScreenPayload(d, links)
    if (screen) screens.push(screen)
  }
  if (!screens.length) return null
  return {
    title: workspace.name,
    ...(workspace.icon ? { icon: workspace.icon } : {}),
    screens
  }
}

/** Snapshot a single screen, loading the link store for it. */
export async function captureScreen(dashboard: Dashboard): Promise<ScreenPayload | null> {
  return captureScreenPayload(dashboard, await getAllLinks())
}

/** Venue ids referenced by every widget in a payload — the connector facets a
 *  published screen/workspace is filed under. `scan` is injected so this module
 *  stays free of the connections registry (and trivially testable). */
export function payloadConnectors(
  screens: ScreenPayload[],
  scan: (code: string) => string[]
): string[] {
  const ids = new Set<string>()
  for (const screen of screens) {
    for (const w of screen.widgets) {
      // EVERY file, not the entry: a `provider:` literal in lib/data.js says just as much
      // about what this screen will touch, and a facet that under-reports it is a listing
      // that misleads the buyer.
      for (const id of scan(scannableCode(w))) ids.add(id)
    }
  }
  return [...ids]
}

/** Total widgets across a set of screens (card subtitles, publish summaries). */
export function countWidgets(screens: ScreenPayload[]): number {
  return screens.reduce((n, s) => n + s.widgets.length, 0)
}

// Inventory + grouping for Settings → Performance's Connectors / Widgets / Screens /
// Workspaces breakdown. Pure: the panel walks useDashboards + useWidgetStats
// and hands the result in; these helpers never touch Vue.

import type { WidgetStatsSample } from '~/widgets/stats/types'
import { avg, percentile } from './statsMath'
import type { ConnectorRow } from './connectorStats'

export interface WidgetLocation {
  widgetId: string
  title: string
  hidden: boolean
  tiled: boolean
  screenId: string
  screenName: string
  workspaceId: string
  workspaceName: string
}

export interface WorkspaceLike {
  id: string
  name: string
  dashboards?: Array<{
    id: string
    name: string
    widgets?: Array<{
      id: string
      title: string
      hidden?: boolean
      tiled?: boolean
    }>
  }>
}

export function listWidgetLocations(workspaces: WorkspaceLike[]): WidgetLocation[] {
  const out: WidgetLocation[] = []
  const seen = new Set<string>()
  for (const ws of workspaces) {
    for (const screen of ws.dashboards ?? []) {
      for (const w of screen.widgets ?? []) {
        if (seen.has(w.id)) continue
        seen.add(w.id)
        out.push({
          widgetId: w.id,
          title: w.title,
          hidden: !!w.hidden,
          tiled: !!w.tiled,
          screenId: screen.id,
          screenName: screen.name,
          workspaceId: ws.id,
          workspaceName: ws.name
        })
      }
    }
  }
  return out
}

export type WidgetRunState = 'running' | 'parked' | 'idle'

export interface WidgetPerfRow {
  id: string
  title: string
  screenId: string
  screenName: string
  workspaceId: string
  workspaceName: string
  hidden: boolean
  tiled: boolean
  state: WidgetRunState
  cpuPct: number
  netRate: number
  netReqs: number
  netLatMs: number | null
  latP95: number | null
  fps: number | null
  frameMaxMs: number | null
  loopLagMs: number | null
  resCount: number
  lastAt: number | null
}

/** A widget with no probe newer than this is not running (canvas cadence is 5s;
 *  parked widgets skip their ticks entirely). */
export const FRESH_MS = 12_000

export function widgetPerfRows(
  locations: WidgetLocation[],
  latestFor: (id: string) => WidgetStatsSample | null,
  liveFor: (id: string) => WidgetStatsSample[],
  now: number,
  freshMs: number = FRESH_MS
): WidgetPerfRow[] {
  const rows: WidgetPerfRow[] = []
  for (const loc of locations) {
    const s = latestFor(loc.widgetId)
    const ring = liveFor(loc.widgetId)
    const lats = ring
      .map((x) => x.netLatMs)
      .filter((v): v is number => v !== null && Number.isFinite(v))
    let state: WidgetRunState = 'idle'
    if (s) state = (s.paused || now - s.at > freshMs) ? 'parked' : 'running'
    rows.push({
      id: loc.widgetId,
      title: loc.title,
      screenId: loc.screenId,
      screenName: loc.screenName,
      workspaceId: loc.workspaceId,
      workspaceName: loc.workspaceName,
      hidden: loc.hidden,
      tiled: loc.tiled,
      state,
      cpuPct: s && state === 'running' ? s.cpuPct : 0,
      netRate: s && state === 'running' ? ((s.netInBytes + s.netOutBytes) / s.winMs) * 1000 : 0,
      netReqs: s && state === 'running' ? s.netReqs : 0,
      netLatMs: s && state === 'running' ? s.netLatMs : null,
      latP95: percentile(lats, 95),
      fps: s && state === 'running' ? s.fps : null,
      frameMaxMs: s && state === 'running' ? s.frameMaxMs : null,
      loopLagMs: s && state === 'running' ? s.loopLagMs : null,
      resCount: s && state === 'running' ? s.resCount : 0,
      lastAt: s?.at ?? null
    })
  }
  rows.sort((a, b) => {
    const rank = (s: WidgetRunState) => (s === 'running' ? 0 : s === 'parked' ? 1 : 2)
    const d = rank(a.state) - rank(b.state)
    if (d !== 0) return d
    return b.cpuPct - a.cpuPct || a.title.localeCompare(b.title)
  })
  return rows
}

export interface GroupPerfRow {
  id: string
  title: string
  widgetCount: number
  running: number
  parked: number
  cpuPct: number
  netRate: number
  netReqs: number
  latAvg: number | null
}

function groupBy(
  rows: WidgetPerfRow[],
  key: (r: WidgetPerfRow) => string,
  title: (r: WidgetPerfRow) => string
): GroupPerfRow[] {
  const map = new Map<string, WidgetPerfRow[]>()
  for (const r of rows) {
    const k = key(r)
    const list = map.get(k)
    if (list) list.push(r)
    else map.set(k, [r])
  }
  const out: GroupPerfRow[] = []
  for (const [id, list] of map) {
    const lats = list
      .map((r) => r.netLatMs)
      .filter((v): v is number => v !== null && Number.isFinite(v))
    out.push({
      id,
      title: title(list[0]!),
      widgetCount: list.length,
      running: list.filter((r) => r.state === 'running').length,
      parked: list.filter((r) => r.state === 'parked').length,
      cpuPct: list.reduce((s, r) => s + r.cpuPct, 0),
      netRate: list.reduce((s, r) => s + r.netRate, 0),
      netReqs: list.reduce((s, r) => s + r.netReqs, 0),
      latAvg: avg(lats)
    })
  }
  out.sort((a, b) => b.cpuPct - a.cpuPct || a.title.localeCompare(b.title))
  return out
}

function emptyGroup(id: string, title: string, widgetCount: number): GroupPerfRow {
  return {
    id, title, widgetCount, running: 0, parked: 0,
    cpuPct: 0, netRate: 0, netReqs: 0, latAvg: null
  }
}

/** One row per screen in the tree — empty screens still appear, with zeros. */
export function groupByScreen(rows: WidgetPerfRow[], workspaces: WorkspaceLike[]): GroupPerfRow[] {
  const filled = new Map(groupBy(rows, (r) => r.screenId, (r) => r.screenName).map((r) => [r.id, r]))
  const out: GroupPerfRow[] = []
  const seen = new Set<string>()
  for (const ws of workspaces) {
    for (const screen of ws.dashboards ?? []) {
      if (seen.has(screen.id)) continue
      seen.add(screen.id)
      out.push(filled.get(screen.id) ?? emptyGroup(screen.id, screen.name, screen.widgets?.length ?? 0))
    }
  }
  out.sort((a, b) => b.cpuPct - a.cpuPct || a.title.localeCompare(b.title))
  return out
}

/** One row per workspace in the tree — empty workspaces still appear. */
export function groupByWorkspace(rows: WidgetPerfRow[], workspaces: WorkspaceLike[]): GroupPerfRow[] {
  const filled = new Map(groupBy(rows, (r) => r.workspaceId, (r) => r.workspaceName).map((r) => [r.id, r]))
  return workspaces.map((ws) => {
    const widgets = (ws.dashboards ?? []).reduce((n, d) => n + (d.widgets?.length ?? 0), 0)
    return filled.get(ws.id) ?? emptyGroup(ws.id, ws.name, widgets)
  }).sort((a, b) => b.cpuPct - a.cpuPct || a.title.localeCompare(b.title))
}

export interface InventoryCounts {
  workspaces: number
  screens: number
  widgets: number
  hidden: number
  tiled: number
  running: number
  parked: number
  idle: number
}

export function inventoryCounts(workspaces: WorkspaceLike[], rows: WidgetPerfRow[]): InventoryCounts {
  const screenIds = new Set<string>()
  let widgets = 0
  let hidden = 0
  let tiled = 0
  for (const ws of workspaces) {
    for (const screen of ws.dashboards ?? []) {
      screenIds.add(screen.id)
      for (const w of screen.widgets ?? []) {
        widgets++
        if (w.hidden) hidden++
        if (w.tiled) tiled++
      }
    }
  }
  return {
    workspaces: workspaces.length,
    screens: screenIds.size,
    widgets,
    hidden,
    tiled,
    running: rows.filter((r) => r.state === 'running').length,
    parked: rows.filter((r) => r.state === 'parked').length,
    idle: rows.filter((r) => r.state === 'idle').length
  }
}

export interface SavedConnection {
  id: string
  venueId: string
  label: string
  status: string
}

export interface ConnectorInventoryRow extends ConnectorRow {
  label: string
  status: string | null
  idle: boolean
}

const EMPTY_LIVE: Omit<ConnectorRow, 'venueId'> = {
  reqs: 0, ok: 0, fail: 0, ticks: 0, tickFail: 0, errorRatePct: 0,
  latAvg: null, latP50: null, latP95: null,
  inBytes: 0, outBytes: 0, tickBytes: 0, lastAt: null,
  widgetIds: [], methods: []
}

/** Live traffic first, then saved connections (and recently-used venues) that
 *  have not spoken this window — so the list is never blank just because
 *  nothing fetched in the last two minutes. */
export function mergeConnectorInventory(
  live: ConnectorRow[],
  saved: SavedConnection[],
  usedVenueIds: string[],
  labelFor: (venueId: string) => string
): ConnectorInventoryRow[] {
  const seen = new Set<string>()
  const out: ConnectorInventoryRow[] = []
  const statusByVenue = new Map<string, string>()
  const labelByVenue = new Map<string, string>()
  for (const c of saved) {
    if (!statusByVenue.has(c.venueId)) statusByVenue.set(c.venueId, c.status)
    if (!labelByVenue.has(c.venueId)) labelByVenue.set(c.venueId, c.label)
  }
  for (const row of live) {
    seen.add(row.venueId)
    out.push({
      ...row,
      label: labelByVenue.get(row.venueId) || labelFor(row.venueId),
      status: statusByVenue.get(row.venueId) ?? null,
      idle: false
    })
  }
  for (const c of saved) {
    if (seen.has(c.venueId)) continue
    seen.add(c.venueId)
    out.push({
      venueId: c.venueId,
      ...EMPTY_LIVE,
      label: c.label || labelFor(c.venueId),
      status: c.status,
      idle: true
    })
  }
  for (const venueId of usedVenueIds) {
    if (seen.has(venueId)) continue
    seen.add(venueId)
    out.push({
      venueId,
      ...EMPTY_LIVE,
      label: labelFor(venueId),
      status: null,
      idle: true
    })
  }
  return out
}

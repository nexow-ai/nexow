// Enumerates every widget a Link could point at, grouped screen-first: the widgets
// on THIS screen, then the rest of the current workspace, then everywhere else. A
// Link has no screenId/workspaceId (see linkDb.ts) and the bus/runtime layer already
// routes globally — the old `siblings` prop (this screen's widgets only, drilled down
// from DashboardCanvas.topLevelItems) was purely a UI-layer limit, not a data one.
// This composable replaces that prop so the Links tab's picker can reach any widget
// in the account while still surfacing the likely candidates first.
//
// Includes widgets that belong to a Group (mosaic/tabs) — they have real code and are
// linkable targets like any other widget. This is actually a small fix over the old
// `siblings` behavior: a FREE widget's old sibling list (DashboardCanvas.topLevelItems)
// offered a Group's BOX as a target, which had no real widget record behind it and so
// silently produced dead glue code; a GROUPED widget's old sibling list was its own
// group's members only. Enumerating real widget ids everywhere fixes the former and
// widens the latter (a grouped widget can now also link beyond its own group).

import { computed } from 'vue'
import { useDashboards, type Widget } from '~/composables/widgets/useDashboards'

export type LinkableScope = 'screen' | 'workspace' | 'other'

export interface LinkableWidgetEntry {
  id: string
  title: string
  scope: LinkableScope
  dashboardId: string
  workspaceId: string
}

/** A Link whose other endpoint isn't on the current screen — DashboardCanvas's edge
 *  badge (see WidgetBox.vue's `offScreenLinks` prop) instead of a drawn line. */
export interface OffScreenLinkEntry {
  linkId: string
  otherId: string
  otherTitle: string
  otherDashboardId: string
  otherWorkspaceId: string
}

function pushWidgets(
  out: LinkableWidgetEntry[],
  seen: Set<string>,
  widgets: Widget[],
  scope: LinkableScope,
  dashboardId: string,
  workspaceId: string
): void {
  for (const w of widgets) {
    if (seen.has(w.id)) continue
    seen.add(w.id)
    out.push({ id: w.id, title: w.title, scope, dashboardId, workspaceId })
  }
}

/** `widgetId` excludes itself from the result — it's the widget the tab is open on. */
export function useLinkableWidgets(widgetId: () => string) {
  const { activeDashboard, activeWorkspace, workspaces } = useDashboards()

  const entries = computed<LinkableWidgetEntry[]>(() => {
    const seen = new Set<string>([widgetId()])
    const out: LinkableWidgetEntry[] = []

    const screen = activeDashboard.value
    const ws = activeWorkspace.value
    if (screen) pushWidgets(out, seen, screen.widgets, 'screen', screen.id, ws?.id ?? '')

    if (ws) {
      for (const d of ws.dashboards) {
        pushWidgets(out, seen, d.widgets, 'workspace', d.id, ws.id)
      }
    }

    for (const other of workspaces.value) {
      for (const d of other.dashboards) {
        pushWidgets(out, seen, d.widgets, 'other', d.id, other.id)
      }
    }

    return out
  })

  const byId = computed(() => new Map(entries.value.map((e) => [e.id, e])))

  function titleFor(id: string): string | undefined {
    return byId.value.get(id)?.title
  }

  return { entries, byId, titleFor }
}

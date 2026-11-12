// DashboardCanvas: Wires (code `link*`) as the canvas draws them — the lines
// between wired boxes on this screen, the live drag line, the off-screen badges
// and which boxes carry a live wire.
import { computed, type Ref } from 'vue'
import type { Dashboard, Group, Widget, Workspace } from '~/composables/widgets/useDashboards'
import { activeLinkCode } from '~/widgets/db/linkDb'
import { edgeSegment, wireDirection, type Rect, type WireDirection, type WireLine } from '~/widgets/wireLines'
import type { OffScreenLinkEntry } from '~/composables/links/useLinkableWidgets'
import type { useLinks } from '~/composables/links/useLinks'
import type { useLinkPick } from '~/composables/links/useLinkPick'

export interface CanvasWiresDeps {
  dashboard: () => Dashboard
  links: ReturnType<typeof useLinks>['links']
  linkPick: ReturnType<typeof useLinkPick>
  workspaces: Ref<Workspace[]>
  /** id -> widget index for this dashboard. */
  byId: Ref<Map<string, Widget>>
  groups: Ref<Group[]>
  size: Ref<{ w: number; h: number }>
  reflow: Ref<boolean>
  /** Box rects in px while reflowing (the phone stack), keyed by free-widget / group id. */
  reflowRects: Ref<Map<string, Rect>>
  canvasEl: Ref<HTMLElement | null>
  t: (key: string, params?: Record<string, unknown>) => string
}

export function createCanvasWires({ dashboard, links, linkPick, workspaces, byId, groups, size, reflow, reflowRects, canvasEl, t }: CanvasWiresDeps) {
  // Lines between wired widgets (both endpoints on this screen). Drawn behind the
  // widgets; purely cosmetic, no interaction. Each runs from one box's edge to the
  // other's (see edgeSegment) and carries arrowheads for the way its code sends.
  //
  // Which way a wire sends depends only on its code, never on geometry — a separate
  // computed, so a drag (which re-runs linkLines every frame) doesn't re-scan code.
  const wireDirections = computed(() => {
    const m = new Map<string, WireDirection>()
    for (const l of links.value) {
      const code = activeLinkCode(l)
      if (code) m.set(l.id, wireDirection(code, l.bidirectional))
    }
    return m
  })

  const linkLines = computed(() => {
    const w = size.value.w
    const h = size.value.h
    if (!w || !h) return []
    // Reflow (a phone, or a canvas under the minimum widget width) lays boxes out by
    // the flow engine, not their fractions — so read the same rects the boxes are
    // drawn at. Wires used to be dropped there entirely: on a phone no wire showed.
    // The stack's 12px gaps make most neighbours SEAMS (see edgeSegment).
    const flowRects = reflow.value ? reflowRects.value : null
    // A link endpoint may be a grouped member, which has no canvas position — in
    // that case anchor the line to the member's GROUP box instead.
    const idx = byId.value
    const box = (id: string): Rect | null => {
      const wd = idx.get(id)
      // A hidden widget keeps its slot but draws nothing; a line would point at
      // empty canvas.
      if (!wd || (!wd.groupId && wd.hidden)) return null
      if (flowRects) return flowRects.get(wd.groupId ?? wd.id) ?? null
      const r = wd.groupId ? groups.value.find((gr) => gr.id === wd.groupId) : wd
      return r ? { x: r.fx * w, y: r.fy * h, w: r.fw * w, h: r.fh * h } : null
    }
    const out: WireLine[] = []
    for (const l of links.value) {
      const a = box(l.sourceWidgetId)
      const b = box(l.targetWidgetId)
      if (!a || !b) continue
      const seg = edgeSegment(a, b)
      if (!seg) continue // overlapping boxes: nothing of the line would show
      const dir = wireDirections.value.get(l.id)
      out.push({
        id: l.id,
        // "Live" = actually wiring events: enabled AND has generated code. A just-
        // created, not-yet-described link is drawn faint/dashed until it does.
        live: l.enabled && !!dir,
        // Arrowheads only on a live wire: one without code carries nothing either way.
        ab: l.enabled && !!dir?.ab,
        ba: l.enabled && !!dir?.ba,
        targetId: l.targetWidgetId,
        ...seg
      })
    }
    return out
  })

  // Where every widget in the account lives, for resolving a Link endpoint that isn't
  // on THIS screen (linkLines' anchor() only knows this screen's widgets). First
  // dashboard/workspace found wins — a widget id is unique across the account.
  const globalWidgetLocation = computed(() => {
    const m = new Map<string, { title: string, dashboardId: string, workspaceId: string }>()
    for (const ws of workspaces.value) {
      for (const d of ws.dashboards) {
        for (const w of d.widgets) {
          if (!m.has(w.id)) m.set(w.id, { title: w.title, dashboardId: d.id, workspaceId: ws.id })
        }
      }
    }
    return m
  })

  // Enabled links with exactly one endpoint on this screen — nothing to draw a line
  // between (linkLines skips them), but the local widget still gets a small edge badge
  // pointing at where the wiring actually goes (see WidgetBox.vue's off-screen-links
  // prop). Keyed by the LOCAL free-widget id; a local endpoint that's a grouped member
  // is skipped — grouped widgets render inside GroupBox with no box of their own to
  // anchor a badge to.
  // ONE shared empty array for the (overwhelmingly common) widget with no off-screen
  // links. A fresh `[]` per widget per render is never `Object.is`-equal to the last
  // one, so Vue saw changed props for EVERY box on every canvas render — which is every
  // frame of a drag, because the geometry a drag writes invalidates the canvas itself.
  // One allocation turned a one-box gesture into N box re-renders per frame.
  const NO_LINKS: OffScreenLinkEntry[] = []

  const offScreenLinksByWidget = computed(() => {
    const map = new Map<string, OffScreenLinkEntry[]>()
    const idx = byId.value
    for (const l of links.value) {
      if (!l.enabled) continue
      const localIsSource = idx.has(l.sourceWidgetId)
      const localIsTarget = idx.has(l.targetWidgetId)
      if (localIsSource === localIsTarget) continue // both here (drawn as a line) or neither here
      const localId = localIsSource ? l.sourceWidgetId : l.targetWidgetId
      if (idx.get(localId)?.groupId) continue
      const otherId = localIsSource ? l.targetWidgetId : l.sourceWidgetId
      const loc = globalWidgetLocation.value.get(otherId)
      const entry = {
        linkId: l.id,
        otherId,
        otherTitle: loc?.title ?? t('links.unknownWidget'),
        otherDashboardId: loc?.dashboardId ?? '',
        otherWorkspaceId: loc?.workspaceId ?? ''
      }
      const list = map.get(localId)
      if (list) list.push(entry)
      else map.set(localId, [entry])
    }
    return map
  })

  // Widgets with at least one LIVE wire (enabled, generated) touching them: their link
  // port stays visible and pings when a wire delivers (WidgetBox). One Set per canvas
  // render, and a boolean prop per box — the same reason NO_LINKS exists above.
  const wiredWidgetIds = computed(() => {
    const ids = new Set<string>()
    for (const l of links.value) {
      if (!l.enabled || !activeLinkCode(l)) continue
      ids.add(l.sourceWidgetId)
      ids.add(l.targetWidgetId)
    }
    return ids
  })

  // The live line drawn while dragging from a widget's rhombus port: from the
  // source widget's bottom-centre to the current cursor (mapped to canvas coords).
  const dragLine = computed(() => {
    if (reflow.value) return null
    if (!linkPick.dragging.value || !linkPick.sourceId.value) return null
    const src = dashboard().widgets.find((w) => w.id === linkPick.sourceId.value)
    const el = canvasEl.value
    if (!src || !el) return null
    const rect = el.getBoundingClientRect()
    return {
      x1: (src.fx + src.fw / 2) * size.value.w,
      y1: (src.fy + src.fh) * size.value.h,
      x2: linkPick.pointer.value.x - rect.left,
      y2: linkPick.pointer.value.y - rect.top
    }
  })

  return { linkLines, NO_LINKS, offScreenLinksByWidget, wiredWidgetIds, dragLine }
}

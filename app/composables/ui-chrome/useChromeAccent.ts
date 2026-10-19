// The app chrome's accent rule — one continuous line, stroked as a single SVG path.
//
// It starts at the bottom of the rail's right edge, climbs, breaks to dodge around
// the active workspace square, carries on to the header, turns along the header's
// bottom, dodges up over the active screen tab / open panel toggle and runs out to
// the app column's trailing edge — one stroke, one comet.
// The tabs draw no border of their own: the rule *is* their border on the sides that
// face the chrome, and the side facing the canvas is left open, so an active tab
// reads as a notch cut into the line rather than a box parked beside it.
//
// PUSH MODE carries it further. There the open panel stack is a sibling of the app
// column, so every panel's title bar sits on the header's own row and its rule is
// the same horizontal line: the rule runs straight on across them to the far edge
// of the last panel, and dips DOWN around the active tab of any tab row hung under
// it. That dip is a header tab mirrored — the chrome's tabs open up into the bar,
// a panel's open down into the panel — so one light serves the whole width instead
// of every tab strip lighting a rule of its own.
// OVERLAY floats the stack under the header instead, where there is no such line to
// continue: the rule stops at the app column and only the comet carries on, split
// into the stack's own borders by chromeAccentLegs.
//
// One path, one coordinate space, one overlay above the whole chrome — not a piece
// inside each bar. Two reasons. The bars stack (the header paints over the rail), so
// a rail-owned stroke could never reach the header's row — which it must, because a
// workspace square flush against the top of the rail has the header's rule for a top
// edge. And one path means one comet: the light crosses the corner because it never
// left the path, rather than being handed between two animations kept in step.
//
// The overlay reads live rects, so a bar sliding away under auto-hide takes its part
// of the line with it (getBoundingClientRect sees the transform). Once the bar has
// left, that edge is not a rule: auto-hide parks it on the overlay boundary, where
// a stroke would stay visible. ChromeAccent drops a hidden bar rather than stroking it.

export interface Pt { x: number, y: number }

/** Anything the header's rule breaks around: the active screen tab, an open panel.
 *  `top` is the edge the line runs along while it is up and around the tab. */
export interface HeaderTab { left: number, right: number, top: number }

/** The active tab of a panel tab row hung under the rule — the same break, dipped
 *  the other way, so `bottom` is the edge the line runs along while it is down. */
export interface PanelTab { left: number, right: number, bottom: number }

export interface ChromeGeo {
  /** The overlay's own box — the full workspace row (app column + push panels). */
  width: number
  height: number
  /** Trailing edge of the app column — where the main header rule ends. */
  appColumnWidth: number
  /** Bottom edge of the header, or null when there is no header to rule off. */
  headerBottom: number | null
  /** The rail's box; null when it is closed. */
  rail: { right: number, top: number, bottom: number } | null
  /** Docked = the rail is in flow and its edge meets the header at the corner. */
  railDocked: boolean
  /** The active workspace square. */
  square: { top: number, bottom: number, left: number } | null
  /** Everything on the header's rule, left to right: the active screen tab, then a
   *  tab per open panel at the trailing edge. */
  tabs: HeaderTab[]
  /** The open side-panel stack, plus where its title-bar rule sits; null when every
   *  panel is closed. Docked (push mode), that rule is the header's own line carried
   *  on, so the rule runs across it, dipping around each hung tab. Overlaid, only the
   *  beam travels the stack — the panels stroke their own borders. */
  panel: {
    left: number
    right: number
    top: number
    bottom: number
    headerBottom: number
    /** Docked = the stack is beside the app column, on the header's row. */
    docked: boolean
    /** Active tabs of the rows hung under the title-bar rule, left to right. */
    tabs: PanelTab[]
  } | null
  radius: number
}

const EPS = 0.01

function fmt(p: Pt): string {
  return `${Math.round(p.x * 100) / 100},${Math.round(p.y * 100) / 100}`
}

/**
 * Stroke a polyline with every corner rounded to `radius`.
 *
 * Doing the geometry this way — a list of corners, rounded generically — is what
 * keeps the flush cases honest. When a tab's edge lands *on* the rule's axis, the
 * corner it would have turned becomes collinear with its neighbours and drops out on
 * its own, leaving one straight run: the rail's line flowing into the first tab's
 * edge with nothing to wiggle around. No special-casing, no snapping at draw time.
 */
export function roundedPolyline(points: Pt[], radius: number): string {
  const p: Pt[] = []
  for (const q of points) {
    const last = p[p.length - 1]
    if (!last || Math.abs(last.x - q.x) > EPS || Math.abs(last.y - q.y) > EPS) p.push(q)
  }
  if (p.length < 2) return ''

  const out = [`M${fmt(p[0]!)}`]

  for (let i = 1; i < p.length - 1; i++) {
    const a = p[i - 1]!
    const b = p[i]!
    const c = p[i + 1]!
    const d1 = { x: b.x - a.x, y: b.y - a.y }
    const d2 = { x: c.x - b.x, y: c.y - b.y }
    const l1 = Math.hypot(d1.x, d1.y)
    const l2 = Math.hypot(d2.x, d2.y)
    if (l1 < EPS || l2 < EPS) continue

    const u1 = { x: d1.x / l1, y: d1.y / l1 }
    const u2 = { x: d2.x / l2, y: d2.y / l2 }
    // y grows downward, so a positive cross product is a clockwise turn on screen —
    // which is SVG's positive sweep.
    const cross = u1.x * u2.y - u1.y * u2.x
    if (Math.abs(cross) < EPS) continue // straight through: no corner here

    // Half the neighbouring runs, so two tight corners can never overrun each other.
    const r = Math.min(radius, l1 / 2, l2 / 2)
    if (r < EPS) { out.push(`L${fmt(b)}`); continue }

    out.push(`L${fmt({ x: b.x - u1.x * r, y: b.y - u1.y * r })}`)
    out.push(`A${r},${r} 0 0 ${cross > 0 ? 1 : 0} ${fmt({ x: b.x + u2.x * r, y: b.y + u2.y * r })}`)
  }

  out.push(`L${fmt(p[p.length - 1]!)}`)
  return out.join('')
}

/** One break in the rule: the span it leaves its axis for, and the `edge` it runs
 *  along while it is away — a header tab's top, a hung panel tab's bottom. */
interface Dodge { left: number, right: number, edge: number }

/**
 * Order the dodges along a rule and fuse any it can't fit between.
 *
 * Two open panel buttons sit 4px apart. Dipping all the way down to the rule and back
 * up inside 4px would draw a sharp V between them, not two tabs — so anything closer
 * than a dip's worth of room is fused into one tab spanning both. That reads as what
 * it is: a run of open panels sharing an edge. A closed button between two open ones
 * leaves enough room, so it splits them again.
 *
 * `furthest` is which edge a fused pair takes — the one further from the rule, so the
 * single dodge clears both tabs. That is Math.min going up and Math.max going down.
 */
function mergeDodges(dodges: Dodge[], radius: number, furthest: (a: number, b: number) => number): Dodge[] {
  const sorted = [...dodges].sort((a, b) => a.left - b.left)
  const need = radius * 2 + 2 // the two fillets a dip needs, plus a pixel to read as one
  const out: Dodge[] = []

  for (const t of sorted) {
    const prev = out[out.length - 1]
    if (prev && t.left - prev.right < need) {
      prev.right = Math.max(prev.right, t.right)
      prev.edge = furthest(prev.edge, t.edge)
      continue
    }
    out.push({ ...t })
  }
  return out
}

/**
 * The corners the rule turns, in the order the comet travels them: bottom of the
 * rail, up and around the active square, through the corner, along the header, over
 * the active screen tab and each open panel, out to the trailing edge.
 *
 * The rule's axes sit half a pixel inside each bar, so a 1px stroke lands crisply on
 * the bar's last row of pixels. Tab edges that are flush against a bar's edge are
 * pulled onto that axis (they are a *hair* off it — the tab's box starts where the
 * bar's last pixel ends), which is what makes them collinear with the rule instead of
 * half a pixel adrift.
 */
export function chromeAccentPath(geo: ChromeGeo): string {
  const { rail, railDocked, headerBottom, square, tabs, radius, appColumnWidth, panel } = geo
  const colW = appColumnWidth

  const ax = rail ? rail.right - 0.5 : null // the rail's rule: a vertical axis
  const ay = headerBottom != null ? headerBottom - 0.5 : null // the header's: horizontal

  const railPts: Pt[] = []
  if (rail && ax != null) {
    railPts.push({ x: ax, y: rail.bottom })
    if (square) {
      // Flush against the top of the rail = its top edge IS the header's rule.
      const top = ay != null && Math.abs(square.top - rail.top) <= 1 ? ay : square.top
      railPts.push({ x: ax, y: square.bottom })
      railPts.push({ x: square.left, y: square.bottom })
      railPts.push({ x: square.left, y: top })
      railPts.push({ x: ax, y: top })
    }
    railPts.push({ x: ax, y: ay != null && railDocked ? ay : rail.top })
  }

  const headPts: Pt[] = []
  if (ay != null) {
    // Docked, the header's rule picks up exactly where the rail's leaves off, and the
    // two are one run. Undocked, the rail floats over the canvas and never meets the
    // header, so the rule just spans the bar.
    headPts.push({ x: railDocked && ax != null ? ax : 0, y: ay })

    const headerDodges = tabs.map(t => ({ left: t.left, right: t.right, edge: t.top }))
    for (const t of mergeDodges(headerDodges, radius, Math.min)) {
      // Flush against the rail's edge = the tab's leading edge IS the rail's rule, so
      // the line climbs straight out of the rail into the tab with no corner at all.
      const left = ax != null && Math.abs(t.left - (ax + 0.5)) <= 1 ? ax : t.left
      headPts.push({ x: left, y: ay })
      headPts.push({ x: left, y: t.edge })
      headPts.push({ x: t.right, y: t.edge })
      headPts.push({ x: t.right, y: ay })
    }

    headPts.push({ x: colW, y: ay })
  }

  // Push mode: the panels' title bars stand on the header's own row, so the rule
  // runs on across them to the far edge of the stack, dipping DOWN around each tab
  // hung under it — a header tab mirrored, opening into the panel instead of into
  // the chrome. The panels hand it their border, so this run is drawn whether or
  // not there is a header rule to join: within a pixel of the header's axis the two
  // are pulled onto one line (the app column's corner then drops out as collinear),
  // and otherwise — no header, or one slid away under auto-hide — the panels' rule
  // is a subpath of its own rather than a jog off the header's.
  const panelPts: Pt[] = []
  let fused = false

  if (panel?.docked) {
    fused = ay != null && Math.abs(panel.headerBottom - 0.5 - ay) <= 1
    const py = fused ? ay! : panel.headerBottom - 0.5

    panelPts.push({ x: panel.left, y: py })
    const panelDodges = panel.tabs.map(t => ({ left: t.left, right: t.right, edge: t.bottom }))
    for (const t of mergeDodges(panelDodges, radius, Math.max)) {
      panelPts.push({ x: t.left, y: py })
      panelPts.push({ x: t.left, y: t.edge })
      panelPts.push({ x: t.right, y: t.edge })
      panelPts.push({ x: t.right, y: py })
    }
    panelPts.push({ x: panel.right, y: py })

    if (fused) headPts.push(...panelPts)
  }

  // Docked, it is all one stroke; otherwise the rules are separate subpaths (the dash
  // pattern still runs through them in order, so the comet sweeps the rail, then the
  // header, then the panels just the same).
  const runs = railDocked && railPts.length && headPts.length
    ? [roundedPolyline([...railPts, ...headPts.slice(1)], radius)]
    : [roundedPolyline(railPts, radius), roundedPolyline(headPts, radius)]

  if (!fused) runs.push(roundedPolyline(panelPts, radius))

  return runs.filter(Boolean).join(' ')
}

/**
 * The legs that carry the light through an open panel stack's borders. The panels
 * stroke those borders themselves (plain --ui-border, not the accent), so the
 * static rule does not travel them — only the beam does. They fan out from the
 * junction where the header's rule meets the stack: up the title bar's left edge
 * to the top, down the body's left edge to the bottom, and — overlaid, where the
 * rule stopped at the app column — out along the title bar's rule to the trailing
 * edge. Docked, that third run is part of the rule itself, so the comet travels it
 * rather than splitting into it. Each leg is its own path rather than a subpath of
 * the rule — a dash walks subpaths one after another, which would run the borders
 * in sequence; separate paths phased to the junction (see useChromeAccentBeam)
 * light up together.
 *
 * `len` rides along because the legs are straight lines — no arcs, so no DOM
 * getTotalLength round-trip needed.
 */
export interface AccentLeg { d: string, len: number }

export function chromeAccentLegs(geo: ChromeGeo): AccentLeg[] {
  const { panel } = geo
  if (!panel) return []

  const px = panel.left + 0.5 // the stack's left border: the panels' first pixel column
  const py = panel.headerBottom - 0.5 // the title-bar rule, seated like the header's

  const runs: [Pt, Pt][] = [
    [{ x: px, y: py }, { x: px, y: panel.top }],
    [{ x: px, y: py }, { x: px, y: panel.bottom }]
  ]
  if (!panel.docked) runs.push([{ x: px, y: py }, { x: panel.right, y: py }])
  return runs.map(([a, b]) => ({
    d: roundedPolyline([a, b], geo.radius),
    len: Math.hypot(b.x - a.x, b.y - a.y)
  }))
}

// ---- The comet ------------------------------------------------------------
// A light sweeps the line bottom-left to top-right, then it rests dark.
//
// One path, so this is just a dash walked along it: `stroke-dashoffset` runs from 0
// to -sweep, putting the dash's head at path position `s`. `sweep` overshoots the
// path's length — the overshoot is the head running off the end, which is the rest
// between passes. The gap outruns a whole cycle, so only ever one comet is on the
// line.
//
// The panel legs run the same animation, just phased by the distance to the
// junction (`--beam-from: junction` instead of 0): a leg's dash head reaches its
// position 0 at the exact moment the main head passes the junction, so the light
// splits into the stack's borders as it arrives — same speed, same clock, no
// per-leg timers to keep in step. Overlaid the junction IS the end of the rule;
// docked the rule carries on across the panels past it, which is why the phase is
// a number of its own rather than the rule's length. The one thing that must line
// up is the animations' start times, which is why ChromeAccent keys the beam group
// on the leg count: legs appearing mid-cycle remount the whole group, restarting
// every dash on the same frame.

const HEAD_PX = 14 // the bright leading dash
const TAIL_PX = 78 // the glow trailing behind it
const SPEED_PX_S = 320
const REST_MS = 2600

export function useChromeAccentBeam(
  length: Ref<number>,
  legs: Ref<AccentLeg[]>,
  /** Distance along the rule to the panel stack — where the legs branch off.
   *  Defaults to the rule's end, which is where it is whenever the rule stops at
   *  the app column. */
  junction: Ref<number> = length
) {
  // The legs run concurrently, so the cycle only has to outlast the longest one —
  // measured from the junction it leaves the rule at, not from the rule's end.
  const maxLeg = computed(() => legs.value.reduce((m, l) => Math.max(m, l.len), 0))
  const span = computed(() => Math.max(length.value, junction.value + maxLeg.value))
  const sweep = computed(() => span.value + (SPEED_PX_S * REST_MS) / 1000)
  const cycleMs = computed(() => (sweep.value / SPEED_PX_S) * 1000)
  const enabled = computed(() => length.value > 0)

  const varsFrom = (from: number) => ({
    '--beam-from': `${from}px`,
    '--beam-to': `${from - sweep.value}px`,
    '--beam-head': `${HEAD_PX}px`,
    '--beam-tail': `${TAIL_PX}px`,
    '--beam-gap': `${sweep.value + HEAD_PX + TAIL_PX}px`,
    '--beam-cycle': `${cycleMs.value}ms`
  })

  const vars = computed(() => varsFrom(0))
  const legVars = computed(() => varsFrom(junction.value))

  return { enabled, vars, legVars }
}

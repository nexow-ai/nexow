// @vitest-environment node
//
// The app chrome's accent rule — one continuous line stroked as a single SVG path.
// This file protects the geometry the look depends on, all of which is invisible in
// a snapshot but obvious to the eye when it breaks:
//
//   * ONE stroke while the rail is docked (that is what lets the comet cross the
//     corner), two subpaths while it floats;
//   * the "flush edges drop out" trick — an edge that lands ON the rule's axis must
//     become collinear and lose its corner rather than wiggling half a pixel;
//   * fusing panel tabs too close together to dip between (4px apart would draw a
//     sharp V, not two tabs);
//   * the half-pixel axes (`bottom - 0.5`, `left + 0.5`) that keep a 1px stroke on a
//     bar's last row of pixels;
//   * the beam's phase contract — the legs start a rule-length late so the light
//     splits into all three panel borders the instant it leaves the rule, and the
//     gap outruns a whole cycle so only one comet is ever on the line.
//
// The module is pure (no DOM, no Nuxt app), so this runs in the node environment.

import { describe, it, expect } from 'vitest'
import { ref } from 'vue'
import {
  chromeAccentLegs,
  chromeAccentPath,
  roundedPolyline,
  useChromeAccentBeam,
  type AccentLeg,
  type ChromeGeo,
  type HeaderTab
} from '~/composables/ui-chrome/useChromeAccent'

/** How many rounded corners the path actually turns. */
function arcCount(d: string): number {
  return (d.match(/A/g) ?? []).length
}

/** How many disjoint subpaths (one `M` each) the path is made of. */
function subpathCount(d: string): number {
  return (d.match(/M/g) ?? []).length
}

/** Every vertex the path visits, arcs flattened to their landing point. */
function points(d: string): { x: number, y: number }[] {
  const flat = d.replace(/A[\d.]+,[\d.]+ 0 0 [01] /g, 'L')
  return [...flat.matchAll(/[ML](-?[\d.]+),(-?[\d.]+)/g)].map(m => ({
    x: Number(m[1]),
    y: Number(m[2])
  }))
}

/** A workspace row with a docked rail and a header, and nothing on the rule. */
function geo(over: Partial<ChromeGeo> = {}): ChromeGeo {
  return {
    width: 1200,
    height: 800,
    appColumnWidth: 1000,
    headerBottom: 48,
    rail: { right: 56, top: 0, bottom: 800 },
    railDocked: true,
    square: null,
    tabs: [],
    panel: null,
    radius: 6,
    ...over
  }
}

const tab = (left: number, right: number, top = 8): HeaderTab => ({ left, right, top })

describe('roundedPolyline', () => {
  it('strokes a two-point run as a plain line', () => {
    expect(roundedPolyline([{ x: 0, y: 0 }, { x: 10, y: 0 }], 6)).toBe('M0,0L10,0')
  })

  it('collapses repeated points and refuses to draw a degenerate run', () => {
    // Duplicates are exactly what a flush edge produces (a tab's leading edge IS the
    // rail's rule), so they must fold away instead of leaving a zero-length segment.
    expect(roundedPolyline([{ x: 0, y: 0 }, { x: 0, y: 0 }, { x: 10, y: 0 }], 6)).toBe('M0,0L10,0')
    expect(roundedPolyline([{ x: 4, y: 4 }, { x: 4, y: 4 }], 6)).toBe('')
    expect(roundedPolyline([{ x: 4, y: 4 }], 6)).toBe('')
    expect(roundedPolyline([], 6)).toBe('')
  })

  it('drops a collinear corner entirely — one straight run, nothing to wiggle around', () => {
    const d = roundedPolyline([{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 20, y: 0 }], 6)
    expect(d).toBe('M0,0L20,0')
    expect(arcCount(d)).toBe(0)
  })

  it("rounds a real corner with SVG's positive sweep for a clockwise-on-screen turn", () => {
    // Up the rail, then right along the header. y grows downward, so this reads as a
    // clockwise turn on screen and must use sweep flag 1.
    const d = roundedPolyline([{ x: 0, y: 100 }, { x: 0, y: 0 }, { x: 100, y: 0 }], 6)
    expect(d).toBe('M0,100L0,6A6,6 0 0 1 6,0L100,0')
  })

  it('uses sweep 0 for the opposite turn', () => {
    const d = roundedPolyline([{ x: 0, y: 0 }, { x: 0, y: 100 }, { x: 100, y: 100 }], 6)
    expect(d).toContain('A6,6 0 0 0 ')
  })

  it('clamps the fillet to half the shorter neighbouring run so two corners cannot overrun', () => {
    // The second run is only 4px long, so the requested r=6 must come down to 2.
    expect(roundedPolyline([{ x: 0, y: 10 }, { x: 0, y: 0 }, { x: 4, y: 0 }], 6))
      .toBe('M0,10L0,2A2,2 0 0 1 2,0L4,0')
  })

  it('falls back to a hard corner when there is no room to fillet at all', () => {
    const d = roundedPolyline([{ x: 0, y: 0.015 }, { x: 0, y: 0 }, { x: 100, y: 0 }], 6)
    expect(arcCount(d)).toBe(0)
    expect(d).toContain('L0,0')
  })
})

describe('chromeAccentPath — one line through the chrome', () => {
  it('is a single stroke when the rail is docked, seated half a pixel inside each bar', () => {
    const d = chromeAccentPath(geo())
    expect(subpathCount(d)).toBe(1)
    // rail.right - 0.5, and headerBottom - 0.5 for the horizontal run.
    expect(d).toBe('M55.5,800L55.5,53.5A6,6 0 0 1 61.5,47.5L1000,47.5')
  })

  it('splits into two subpaths when the rail floats over the canvas', () => {
    const d = chromeAccentPath(geo({ railDocked: false }))
    expect(subpathCount(d)).toBe(2)
    // Undocked the rail never meets the header, so it runs to its own top…
    expect(d).toContain('M55.5,800L55.5,0')
    // …and the header's rule just spans the bar, from x=0.
    expect(d).toContain('M0,47.5L1000,47.5')
  })

  it('stops at the app column, not the overlay edge — side panels stroke their own borders', () => {
    const d = chromeAccentPath(geo({ width: 1600, appColumnWidth: 900 }))
    expect(d.endsWith('L900,47.5')).toBe(true)
    expect(d).not.toContain('1600')
  })

  it('draws only the rail when there is no header, and only the header when there is no rail', () => {
    expect(chromeAccentPath(geo({ headerBottom: null }))).toBe('M55.5,800L55.5,0')
    expect(chromeAccentPath(geo({ rail: null }))).toBe('M0,47.5L1000,47.5')
  })

  it('draws nothing at all when there is neither', () => {
    expect(chromeAccentPath(geo({ rail: null, headerBottom: null }))).toBe('')
  })
})

describe('chromeAccentPath — the active workspace square', () => {
  it('breaks out around the square and climbs back to the rail axis', () => {
    const d = chromeAccentPath(geo({ square: { top: 120, bottom: 180, left: 8 } }))
    // Four corners around the square, plus the rail/header corner.
    expect(arcCount(d)).toBe(5)
    expect(d).toContain('A6,6 0 0 1 14,120') // the turn along the square's top edge
  })

  it("pulls a square flush with the top of the rail onto the header's own axis", () => {
    // square.top within 1px of rail.top: its top edge IS the header's rule, so the
    // dodge lands on ay (47.5) rather than the square's own 0 — and the return leg
    // then runs straight into the header, losing the corner it would have turned.
    const d = chromeAccentPath(geo({ square: { top: 0, bottom: 180, left: 8 } }))
    expect(d).toContain('A6,6 0 0 1 14,47.5')
    expect(arcCount(d)).toBe(3)
    expect(subpathCount(d)).toBe(1)
  })
})

describe('chromeAccentPath — tabs cut into the line', () => {
  it('dips down-up around a tab that sits away from the rail', () => {
    const d = chromeAccentPath(geo({ tabs: [tab(80, 200)] }))
    // The rail/header corner plus the four corners of the dip.
    expect(arcCount(d)).toBe(5)
    expect(d).toContain('80,')
    expect(d).toContain('200,')
  })

  it('climbs straight out of the rail into a tab flush against its edge — no corner at all', () => {
    // The tab's box starts where the rail's last pixel ends, so its leading edge is
    // pulled onto the rail's axis and the two runs become one collinear climb.
    const d = chromeAccentPath(geo({ tabs: [tab(56, 200)] }))
    expect(arcCount(d)).toBe(3)
    expect(d.startsWith('M55.5,800')).toBe(true)
    // No horizontal jog along the header before the climb.
    expect(d).not.toContain('56,47.5')
  })

  it('fuses two tabs the rule cannot dip between into one', () => {
    // 4px apart with radius 6 → a dip needs 14px, so they read as what they are: one
    // run of open panels sharing an edge. A single dip, not a sharp V.
    const d = chromeAccentPath(geo({ rail: null, railDocked: false, tabs: [tab(700, 760), tab(764, 820)] }))
    expect(arcCount(d)).toBe(4)
    expect(d).toContain('700,')
    expect(d).toContain('820,')
    expect(d).not.toContain('760,')
  })

  it('splits them again once a closed button leaves room between', () => {
    const d = chromeAccentPath(geo({ rail: null, railDocked: false, tabs: [tab(700, 760), tab(790, 850)] }))
    expect(arcCount(d)).toBe(8)
    expect(d).toContain('760,')
    expect(d).toContain('790,')
  })

  it('fuses to the shallower top, and orders tabs left to right whatever order they arrive in', () => {
    const d = chromeAccentPath(geo({
      rail: null,
      railDocked: false,
      tabs: [tab(764, 820, 4), tab(700, 760, 8)]
    }))
    expect(arcCount(d)).toBe(4)
    const pts = points(d)
    expect(Math.min(...pts.map(p => p.y))).toBe(4)
    // The rule never doubles back: unsorted input still draws left to right.
    const xs = pts.map(p => p.x)
    expect(xs).toEqual([...xs].sort((a, b) => a - b))
  })
})

describe('chromeAccentLegs — the light through an open panel stack', () => {
  const panel = { left: 1000, right: 1400, top: 0, bottom: 800, headerBottom: 48 }

  it('has no legs while every panel is closed', () => {
    expect(chromeAccentLegs(geo())).toEqual([])
  })

  it('fans three legs out of the junction, each carrying its own length', () => {
    const legs = chromeAccentLegs(geo({ panel }))
    expect(legs).toHaveLength(3)
    // px = panel.left + 0.5 (the panels' first pixel column); py = headerBottom - 0.5.
    expect(legs[0]!.d).toBe('M1000.5,47.5L1000.5,0') // up the title bar's left edge
    expect(legs[1]!.d).toBe('M1000.5,47.5L1000.5,800') // down the body's left edge
    expect(legs[2]!.d).toBe('M1000.5,47.5L1400,47.5') // out along the title-bar rule
    // Straight lines, so the length rides along instead of a getTotalLength round-trip.
    expect(legs.map(l => Math.round(l.len))).toEqual([48, 753, 400])
  })
})

describe('useChromeAccentBeam', () => {
  const leg = (len: number): AccentLeg => ({ d: '', len })

  it('stays dark until the rule has a length to travel', () => {
    const { enabled } = useChromeAccentBeam(ref(0), ref<AccentLeg[]>([]))
    expect(enabled.value).toBe(false)
  })

  it('overshoots the path so the head runs off the end — that overshoot is the rest', () => {
    const { enabled, vars } = useChromeAccentBeam(ref(1000), ref<AccentLeg[]>([]))
    expect(enabled.value).toBe(true)
    // sweep = length + longest leg + SPEED * REST = 1000 + 0 + 320 * 2.6 = 1832.
    expect(vars.value['--beam-from']).toBe('0px')
    expect(vars.value['--beam-to']).toBe('-1832px')
    expect(vars.value['--beam-cycle']).toBe(`${(1832 / 320) * 1000}ms`)
  })

  it('keeps the gap longer than a whole cycle, so only one comet is ever on the line', () => {
    const { vars } = useChromeAccentBeam(ref(1000), ref<AccentLeg[]>([]))
    const gap = parseFloat(vars.value['--beam-gap'])
    const sweep = -parseFloat(vars.value['--beam-to'])
    const head = parseFloat(vars.value['--beam-head'])
    const tail = parseFloat(vars.value['--beam-tail'])
    expect(gap).toBe(sweep + head + tail)
    expect(gap).toBeGreaterThan(sweep)
  })

  it('phases the legs a rule-length late so all three light up as the head leaves the rule', () => {
    const { vars, legVars } = useChromeAccentBeam(ref(1000), ref([leg(400), leg(120)]))
    expect(vars.value['--beam-from']).toBe('0px')
    expect(legVars.value['--beam-from']).toBe('1000px')
    // Same clock, same speed — only the start position differs.
    expect(legVars.value['--beam-cycle']).toBe(vars.value['--beam-cycle'])
    expect(parseFloat(legVars.value['--beam-from']) - parseFloat(legVars.value['--beam-to']))
      .toBe(parseFloat(vars.value['--beam-from']) - parseFloat(vars.value['--beam-to']))
  })

  it('stretches the cycle to outlast the LONGEST leg, not their sum', () => {
    const legs = ref([leg(400), leg(120)])
    const { vars } = useChromeAccentBeam(ref(1000), legs)
    expect(vars.value['--beam-to']).toBe(`-${1000 + 400 + 832}px`)

    // The legs run concurrently, so a shorter one changes nothing…
    legs.value = [leg(400), leg(120), leg(50)]
    expect(vars.value['--beam-to']).toBe(`-${1000 + 400 + 832}px`)
    // …while a longer one stretches the cycle.
    legs.value = [leg(900)]
    expect(vars.value['--beam-to']).toBe(`-${1000 + 900 + 832}px`)
  })

  it('follows the rule as the chrome reflows', () => {
    const length = ref(500)
    const { enabled, vars, legVars } = useChromeAccentBeam(length, ref<AccentLeg[]>([]))
    expect(vars.value['--beam-to']).toBe(`-${500 + 832}px`)
    length.value = 0
    expect(enabled.value).toBe(false)
    expect(legVars.value['--beam-from']).toBe('0px')
  })
})

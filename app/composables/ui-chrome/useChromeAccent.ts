// The app chrome's accent rule — one continuous line, drawn as an SVG stroke.
//
// It starts at the bottom of the rail's right edge, climbs, breaks to dodge around
// the active workspace square, carries on up to the header, turns at the corner
// into the header's bottom rule, dodges around the active screen tab and runs out
// to the header's trailing edge. The tabs themselves draw no border: the rule is
// what surrounds them, so an active tab reads as a notch cut into the line rather
// than a box parked next to it.
//
// Why a stroke and not borders: the dodges need real arcs (in + out of the line on
// the theme radius), which borders can only fake with box-shadow fillets that seam
// at the joins. A stroke also gives us a single path for the comet to travel.
//
// The line is split across the two bars — the rail owns the vertical half, the
// header the horizontal half — so each half lives inside its own bar and auto-hide
// slides it away with the bar it belongs to. This module is what keeps the halves
// reading as one line: they share the comet clock below, so the light crosses the
// corner at constant speed with no seam.

export interface AccentBar { w: number, h: number }
/** The active workspace square, relative to the rail's box. */
export interface RailTab { top: number, bottom: number, left: number }
/** The active screen tab, relative to the header's box. */
export interface HeaderTab { left: number, right: number, top: number }

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(v, hi))
}

/**
 * The rail's half: a vertical line on the rail's last pixel, drawn bottom → top so
 * the comet climbs. Where the active square meets that edge the line breaks and
 * dodges left around it — in along the square's bottom, around its two outer
 * corners, back out along its top — leaving the square open to the canvas.
 */
export function railAccentPath(bar: AccentBar, tab: RailTab | null, radius: number): string {
  const x = bar.w - 0.5 // stroke centre, so a 1px stroke lands on the last pixel
  if (!tab || tab.bottom <= tab.top || tab.left >= x) return `M${x},${bar.h}L${x},0`

  const half = (tab.bottom - tab.top) / 2
  // `f` rounds the two corners where the dodge rejoins the line (concave); `r` the
  // square's own outer corners (convex). Both are clamped so a short rail or a tab
  // flush against an end can't make the arcs overrun each other.
  const f = clamp(radius, 0, Math.min(half, tab.top, bar.h - tab.bottom))
  const r = clamp(radius, 0, Math.min(half, (x - tab.left) / 2))
  const l = tab.left

  return [
    `M${x},${bar.h}`, // bottom of the rail
    `L${x},${tab.bottom + f}`, // climb to the square
    `A${f},${f} 0 0 0 ${x - f},${tab.bottom}`, // break inwards off the line
    `L${l + r},${tab.bottom}`, // in along the square's bottom
    `A${r},${r} 0 0 1 ${l},${tab.bottom - r}`,
    `L${l},${tab.top + r}`, // up its outer edge
    `A${r},${r} 0 0 1 ${l + r},${tab.top}`,
    `L${x - f},${tab.top}`, // back out along its top
    `A${f},${f} 0 0 0 ${x},${tab.top - f}`, // rejoin the line
    `L${x},0` // on up to the header's corner
  ].join('')
}

/**
 * The header's half: a horizontal line on the header's last pixel, drawn left →
 * right so the comet carries on the way the rail's half left it. It starts at
 * `startX` — the docked rail's edge, so the two halves meet at the corner — and
 * dodges up and over the active screen tab, leaving it open to the canvas below.
 */
export function headerAccentPath(
  bar: AccentBar,
  tab: HeaderTab | null,
  radius: number,
  startX: number
): string {
  const y = bar.h - 0.5
  if (!tab || tab.right <= tab.left || tab.top >= y) return `M${startX},${y}L${bar.w},${y}`

  const half = (tab.right - tab.left) / 2
  const f = clamp(radius, 0, Math.min(half, tab.left - startX, bar.w - tab.right))
  const r = clamp(radius, 0, Math.min(half, (y - tab.top) / 2))

  return [
    `M${startX},${y}`, // the rail's corner (or the header's left edge when undocked)
    `L${tab.left - f},${y}`, // run along to the tab
    `A${f},${f} 0 0 0 ${tab.left},${y - f}`, // break upwards off the line
    `L${tab.left},${tab.top + r}`, // up its leading edge
    `A${r},${r} 0 0 1 ${tab.left + r},${tab.top}`,
    `L${tab.right - r},${tab.top}`, // over its top
    `A${r},${r} 0 0 1 ${tab.right},${tab.top + r}`,
    `L${tab.right},${y - f}`, // down its trailing edge
    `A${f},${f} 0 0 0 ${tab.right + f},${y}`, // rejoin the line
    `L${bar.w},${y}` // out to the header's trailing edge
  ].join('')
}

// ---- The comet ------------------------------------------------------------
// A light sweeps the whole line, bottom-left to top-right, then the line rests
// dark before the next pass.
//
// Both halves animate `stroke-dashoffset` linearly with the SAME duration, from a
// shared clock, so they can never drift apart. Think of one virtual head sweeping a
// distance `sweep` per cycle: the rail draws it at path position `s`, the header at
// `s - railLength`. While `s` is off the end of a given half, that half's dash sits
// past its path and nothing shows — which is what makes the light hand over cleanly
// at the corner, and what produces the dark rest at the end of each cycle.

const HEAD_PX = 14 // the bright leading dash
const TAIL_PX = 78 // the glow trailing behind it
const SPEED_PX_S = 320
const REST_MS = 2600 // dark between sweeps

export function useChromeAccent() {
  const railLength = useState('nexow-chrome-accent-rail', () => 0)
  const headerLength = useState('nexow-chrome-accent-header', () => 0)
  // Measured by the rail, read by the header: where the header's line has to start
  // for the two halves to meet at the corner.
  const railWidth = useState('nexow-chrome-accent-rail-width', () => 0)

  const total = computed(() => railLength.value + headerLength.value)
  const travelMs = computed(() => (total.value / SPEED_PX_S) * 1000)
  const cycleMs = computed(() => travelMs.value + REST_MS)
  /** Distance the virtual head covers in one cycle; the overshoot is the rest. */
  const sweep = computed(() => total.value + (SPEED_PX_S * REST_MS) / 1000)

  const enabled = computed(() => total.value > 0)

  /** The dash gap outruns a whole cycle, so only ever one comet is on the line. */
  const gap = computed(() => sweep.value + HEAD_PX + TAIL_PX)

  function vars(from: number, to: number): Record<string, string> {
    return {
      '--beam-from': `${from}px`,
      '--beam-to': `${to}px`,
      '--beam-head': `${HEAD_PX}px`,
      '--beam-tail': `${TAIL_PX}px`,
      '--beam-gap': `${gap.value}px`,
      '--beam-cycle': `${cycleMs.value}ms`
    }
  }

  // dashoffset = -(position of the head on this half's path).
  const railBeam = computed(() => vars(0, -sweep.value))
  const headerBeam = computed(() => vars(railLength.value, railLength.value - sweep.value))

  // Both halves key their comet on this. It flips only when the rail appears or
  // disappears — the one event that would otherwise restart one half's animation
  // without the other, putting the two out of phase. Flipping it remounts both in
  // the same patch, so they restart together.
  const beamKey = computed(() => (railLength.value > 0 ? 'railed' : 'bare'))

  return {
    railLength,
    headerLength,
    railWidth,
    enabled,
    railBeam,
    headerBeam,
    beamKey
  }
}

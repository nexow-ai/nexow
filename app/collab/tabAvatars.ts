// The arithmetic behind the collaborator stack on a screen tab.
//
// This is a pure module for one reason: `useHeaderResponsive` decides which
// screen tabs fit by rendering a hidden mirror row and measuring every tab's
// natural width. Anything that changes a tab's width without the mirror changing
// identically makes the header's fit calculation wrong — tabs fall into the "+N"
// overflow for no visible reason, or overlap.
//
// So the stack does not get to be "however wide it turns out". Its width is a
// pure function of the collaborator COUNT, computed here, applied as an explicit
// style, and asserted by a test that renders the live row and the mirror row and
// compares them. The numbers come from Nuxt UI v4's own theme:
//
//   UAvatar size="3xs"      → `size-4`     = 16px
//   UAvatarGroup size="3xs" → `ring -me-0.5` = -2px per neighbour, `first:me-0`
//
// Keeping the width count-only also keeps the header cheap: presence churns at
// cursor cadence (40ms), and re-measuring every tab on every frame would run N
// getBoundingClientRect() calls per mouse move. The tab strip watches the coarse
// signature below instead.

/** UAvatar `3xs` — `size-4`. */
export const TAB_AVATAR_PX = 16
/** UAvatarGroup `3xs` — `-me-0.5`, applied to every child but the first. */
export const TAB_OVERLAP_PX = 2

/** Faces shown before the rest collapse into "+N", on a roomy header. */
export const TAB_STACK_MAX = 2
/** Same, once the header has started shedding chrome. */
export const TAB_STACK_MAX_COMPACT = 1

/**
 * How many circles the stack actually draws.
 *
 * Note the `+ 1`: at the cutoff the "+N" bubble is itself a circle, so five
 * people at max 2 draw THREE circles, not two. Getting this wrong is a 14px
 * measurement error per live tab — small enough to look like a rounding bug and
 * big enough to push a tab into overflow.
 */
export function stackCircles(people: number, max: number): number {
  const total = Math.max(0, Math.floor(people))
  const cap = Math.max(1, Math.floor(max))
  return total <= cap ? total : cap + 1
}

/** Layout width of `circles` overlapping avatars. The ring is a box-shadow, so
 *  it costs nothing in layout — only the negative margins count. */
export function stackWidthPx(circles: number): number {
  if (circles <= 0) return 0
  return circles * TAB_AVATAR_PX - (circles - 1) * TAB_OVERLAP_PX
}

/**
 * The coarse signature the tab strip re-measures on.
 *
 * Deliberately count-only. Presence STATE (viewing → editing → idle) repaints a
 * chip colour and changes no geometry, so it must not appear here: including it
 * would put a full header re-measure behind every peer's mouse movement.
 */
export function stackShape(entries: readonly { screenId: string; count: number }[]): string {
  return entries
    .map((e) => `${e.screenId}:${e.count}`)
    .sort()
    .join('|')
}

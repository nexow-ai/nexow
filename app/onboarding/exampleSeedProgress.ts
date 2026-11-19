// WHAT AN "ADD SCREENS" RUN LOOKS LIKE FROM THE CANVAS — the state behind its loader.
//
// Browse examples builds its workspaces in the background (useStarterPack →
// seedExampleWorkspaces): chunks are downloaded, every widget's docs are written and
// saved, and only THEN does a workspace join the layout. For all of that the canvas
// has nothing new to draw, so without this it sat frozen until boxes appeared.
//
// Two phases, two indicators:
//
//   BUILDING — nothing of the run is on the layout yet (docs first, layout last), so
//   there is no slot to draw a skeleton in. The canvas on display shows a centred
//   loader with what is still to come: `screens` and `widgets`.
//
//   LANDING — a workspace was added. Its widgets now have real geometry, so each one
//   is a skeleton at its own slot until its BOX has mounted (`pendingWidgetIds`), not
//   until the seeding promise settles.
//
// Skeletons are always derived from widgets that exist on a screen (seedSkeletonRects
// takes the canvas's own list), so a failed, skipped or undone workspace can never
// leave one behind: no widget, no skeleton.
//
// Pure and immutable, so the composable can keep it in one useState and the tests can
// pin every transition without a component.
import type { PlannedWorkspace } from '~/onboarding/templateCategories'

export interface ExampleSeedProgress {
  /** A run is in flight (from the click to the last workspace settling). */
  running: boolean
  /** Screens / widgets the run has not settled yet — what the centred loader counts. */
  screens: number
  widgets: number
  /** Planned screens that could not be added (unreadable, or refused by the save). */
  failedScreens: number
  /** Seeded widgets on the layout whose box has not mounted yet. */
  pendingWidgetIds: string[]
}

export function idleSeedProgress(): ExampleSeedProgress {
  return { running: false, screens: 0, widgets: 0, failedScreens: 0, pendingWidgetIds: [] }
}

const plannedWidgets = (ws: PlannedWorkspace) => ws.screens.reduce((n, screen) => n + screen.slugs.length, 0)

/** The click: everything the plan holds is still to come. Starts from a clean slate,
 *  so ids left over from an earlier run (an undone workspace) do not linger. */
export function beginSeed(plan: readonly PlannedWorkspace[]): ExampleSeedProgress {
  return {
    running: true,
    screens: plan.reduce((n, ws) => n + ws.screens.length, 0),
    widgets: plan.reduce((n, ws) => n + plannedWidgets(ws), 0),
    failedScreens: 0,
    pendingWidgetIds: []
  }
}

/**
 * One planned workspace is settled. `boards` are the screens that actually joined the
 * layout — empty when the workspace was skipped (nothing readable, save refused, or it
 * threw). Its planned counts leave the loader either way; only widgets that are really
 * on the layout start waiting for their box.
 */
export function settleSeedWorkspace(
  state: ExampleSeedProgress,
  planned: PlannedWorkspace,
  boards: readonly { widgets: readonly { id: string }[] }[]
): ExampleSeedProgress {
  return {
    ...state,
    screens: Math.max(0, state.screens - planned.screens.length),
    widgets: Math.max(0, state.widgets - plannedWidgets(planned)),
    failedScreens: state.failedScreens + Math.max(0, planned.screens.length - boards.length),
    pendingWidgetIds: [...state.pendingWidgetIds, ...boards.flatMap((board) => board.widgets.map((w) => w.id))]
  }
}

/** A widget box mounted. Returns the SAME object when the id was not waiting, so the
 *  thousands of ordinary box mounts never touch the shared state. */
export function markSeedWidgetMounted(state: ExampleSeedProgress, widgetId: string): ExampleSeedProgress {
  if (!state.pendingWidgetIds.includes(widgetId)) return state
  return { ...state, pendingWidgetIds: state.pendingWidgetIds.filter((id) => id !== widgetId) }
}

/** The run is over, however it went. Whatever was never settled (the run threw before
 *  reaching it) counts as failed, and nothing is left "still to come". */
export function endSeed(state: ExampleSeedProgress): ExampleSeedProgress {
  return { ...state, running: false, failedScreens: state.failedScreens + state.screens, screens: 0, widgets: 0 }
}

export interface SeedSkeletonRect {
  id: string
  x: number
  y: number
  w: number
  h: number
}

/**
 * Where to draw a skeleton on ONE canvas: every widget of that screen still waiting for
 * its box, at the pixel rect the box will take — its fractions of the canvas size, or
 * its reflow rect while the canvas is stacking (a phone). Nothing while unmeasured.
 */
export function seedSkeletonRects(
  widgets: readonly { id: string; fx: number; fy: number; fw: number; fh: number }[],
  pendingWidgetIds: readonly string[],
  size: { w: number; h: number },
  reflowRects?: ReadonlyMap<string, { x: number; y: number; w: number; h: number }> | null
): SeedSkeletonRect[] {
  if (!pendingWidgetIds.length || !widgets.length || size.w <= 0 || size.h <= 0) return []
  const pending = new Set(pendingWidgetIds)
  const out: SeedSkeletonRect[] = []
  for (const widget of widgets) {
    if (!pending.has(widget.id)) continue
    if (reflowRects) {
      const rect = reflowRects.get(widget.id)
      if (rect) out.push({ id: widget.id, x: rect.x, y: rect.y, w: rect.w, h: rect.h })
      continue
    }
    out.push({
      id: widget.id,
      x: widget.fx * size.w,
      y: widget.fy * size.h,
      w: widget.fw * size.w,
      h: widget.fh * size.h
    })
  }
  return out
}

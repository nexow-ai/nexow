// The workspace tree's shapes (Widget → Dashboard → Workspace). Re-exported by the
// useDashboards facade (~/composables/widgets/useDashboards), which is where the rest of
// the app imports them from; this leaf exists so the facade's own modules can share
// the types without importing the facade.
import type { BoardElement } from '~/utils/dashboard/boardElement'
import type { Bounds, FracGeom } from '~/utils/dashboard/layout'

export interface Widget {
  id: string
  // Geometry stored as fractions of the canvas (0..1) so the layout scales
  // proportionally with the screen and never overflows.
  //
  // DUAL MEANING: when `groupId` is set, these fractions are relative to the
  // owning Group's CONTENT area (mosaic tiling), NOT the canvas. A free widget's
  // fractions are canvas-relative as usual. All canvas-level placement/collision
  // therefore operates on FREE widgets + groups only (members are excluded).
  fx: number
  fy: number
  fw: number
  fh: number
  // Height this widget takes in the small-screen flow layout, as a fraction of
  // flowRefHeight — the ONE piece of geometry a phone edit is allowed to write.
  // Absent = follow `fh`. Kept apart from the canvas fractions on purpose: a
  // phone shows a wrapped single-column stack, so a resize there means "make this
  // taller in my stack", not "rebuild the desktop layout" (see layout.ts).
  mobileFh?: number
  title: string
  // Per-widget read-only lock (independent of the dashboard-wide lock): blocks
  // dragging and resizing of just this widget.
  locked?: boolean
  // Hide the title/drag header to reclaim the space for the widget content.
  headerHidden?: boolean
  // Where the builder footer pill sits along the widget's bottom edge, 0 (left) .. 1
  // (right). Dragged by its grips (DashboardWidgetBoxFooter); absent = centred. Layout,
  // like headerHidden: it follows the widget across devices.
  footerPos?: number
  // Hidden widgets stay in the layout (their spot keeps blocking placement so
  // unhiding never overlaps) but don't render on the canvas. Toggled from the
  // widget's context menu and the library's On-canvas rows.
  hidden?: boolean
  // Interior zoom factor for the running widget (1 = 100%). Scales the sandbox
  // content up/down via the context-menu zoom controls; the geometry/box size is
  // unchanged. Stepped + clamped in WidgetBox, applied in WidgetRuntime.
  contentZoom?: number
  // Collapsed to an app-icon-sized square on the canvas: the body is unmounted
  // (so the sandbox stops working) and only an icon + title show. A single click
  // restores it to `tileRestore` — its size before collapsing — NOT to
  // maximize or full screen; those stay deliberate header actions.
  //
  // Persisted, unlike `maximized`: a tidied screen should still be tidy after a
  // reload.
  tiled?: boolean
  /** Title-only collapsed window. Data/runtime retained and paused while hidden. */
  collapsed?: boolean
  collapseRestore?: { fh: number; headerHidden?: boolean }
  // Canvas fractions to restore when the tile is opened. Written when collapsing
  // so the widget returns to exactly the size it had.
  tileRestore?: { fw: number; fh: number }
  // When set, this widget is a member of the Group with this id; it renders
  // inside the group box (not free on the canvas). See the geometry note above.
  groupId?: string
  // Window mode: the box floats above the tiled layout. A drag keeps the spot
  // it was released on and does NOT shove neighbours (or swap with them) — it
  // overlaps freely, the way a desktop window does. `floatZ` is the stack
  // order among windows (higher paints closer). Cleared when the widget joins
  // a group, which is a tiled container again.
  floating?: boolean
  floatZ?: number
}

/**
 * A Group bundles several independent widgets into one container box with a
 * single shared header. Members keep their own code/version-history/links/state;
 * the group only positions them and fans header actions out to all of them.
 */
export interface Group {
  id: string
  // Group box geometry, fractions of the canvas (like a free widget).
  fx: number
  fy: number
  fw: number
  fh: number
  // Small-screen flow height override — see Widget.mobileFh.
  mobileFh?: number
  title: string
  // Three flavours:
  //  - 'group'  = "Group with…": a frozen layout box — members keep their
  //               ORIGINAL relative sizes/positions (single named header).
  //  - 'tabs'   = "Join with…": one member shown at a time (editable tab header).
  //  - 'mosaic' = "Join with…" tiled: all members re-tiled in a grid.
  // 'tabs'/'mosaic' are the two switchable Join layouts; 'group' has no switcher.
  layout: 'tabs' | 'mosaic' | 'group'
  // Ordered member widget ids (tab order / mosaic order).
  memberIds: string[]
  // Which member is shown in 'tabs' layout.
  activeWidgetId?: string
  locked?: boolean
  headerHidden?: boolean
}

/** One widget createScreenWithWidgets places: code to mint a record from, or a
 *  record that already exists. */
export type ScreenWidgetSpec =
  | { title: string; code: string; prompt?: string }
  | { title: string; existingWidgetId: string }

export interface Dashboard {
  id: string
  name: string
  widgets: Widget[]
  // Widget groups on this screen. Optional so older persisted payloads (which
  // predate groups) load unchanged.
  groups?: Group[]
  // Whiteboard annotations (text, notes, shapes, lines) in their own layer over
  // or under the widgets. Optional for the same backward-compat reason.
  boardElements?: BoardElement[]
  // When locked, the dashboard is read-only: no drag, resize, add or remove.
  locked?: boolean
  // The canvas can grow (and scroll) past the viewport on that axis so widgets
  // can be placed beyond the initial screen bounds. Stored per screen.
  // Absent means ON — every canvas scrolls both ways until someone turns an
  // axis off. Only an explicit `false` disables it.
  allowXScroll?: boolean
  allowYScroll?: boolean
  // How big this screen's canvas is DRAWN (1 = 100%); see utils/dashboard/zoom.
  // A view transform, not geometry: every fraction below is still relative to
  // the unzoomed viewport, so a zoomed screen and an unzoomed one are the same
  // layout. Absent = 100%.
  zoom?: number
  // Stack order for the small-screen flow layout: canvas-level box ids (free
  // widgets + groups) top to bottom. Written ONLY by the phone arrange gesture,
  // read ONLY by the flow layout — the desktop canvas has no notion of order, so
  // rearranging on a phone leaves the big-screen layout exactly as it was. Ids
  // that aren't listed (a box added later, or on another device) fall in behind
  // the arranged ones in reading order; see orderFlowItems.
  mobileOrder?: string[]
  // The user has personally arranged this screen — they dragged, resized or
  // swapped a box on it. It exists so the Copilot's automatic composition can
  // STOP: adding a widget to a screen someone laid out by hand must not re-tile
  // their work, and locking every box one by one is not a discoverable opt-out.
  // Cleared by an explicit compose (the toolbar's Arrange, or asking the Copilot
  // to arrange), which is the user handing the layout back.
  handArranged?: boolean
  // ---- live collaboration (migration 0129) --------------------------------
  // The session projecting this screen. When set, this screen's GEOMETRY is
  // authoritative in `screen_collab_layout`, not in the workspace blob — see
  // contentBlob, which emits a geometry-free pointer for an owned one and drops
  // a joined one entirely.
  collabId?: string
  // This account owns the session. The owner keeps a pointer node in their own
  // durable tree (so the screen survives a reload and reaches their other
  // devices); a guest's node is ephemeral and never persisted.
  collabOwned?: boolean
  // Optional 1–2 char / emoji label shown on the tab. When unset, the tab
  // derives it from the name's first letter — same contract as Workspace.icon.
  icon?: string
}

/**
 * The synthetic workspace holding screens other people have shared with us.
 *
 * A REAL entry in the reactive tree — so the rail, the workspace pane and the
 * header need no special case — but never persisted: contentBlob drops it by id.
 * That is what keeps a workspace the guest does not own, cannot rename and cannot
 * reorder out of their own durable layout row.
 */
export const COLLAB_WORKSPACE_ID = 'collab:shared'

/**
 * A Workspace is a named collection of screens (dashboards) with its own active
 * screen. Workspaces stack on the VERTICAL axis (switched from the left rail; the
 * canvas area slides vertically between them), while screens within a workspace
 * stay on the HORIZONTAL axis (the header tabs). Together they form a 2D grid.
 */
export interface Workspace {
  id: string
  name: string
  dashboards: Dashboard[]
  activeDashboardId: string
  // Optional 1–2 char label shown in the rail. When unset, the rail derives it
  // from the name's first letter; setting it lets the user override that.
  icon?: string
}

/** Minimal id+geometry of a canvas-level item (free widget or group). */
export interface TopGeom {
  id: string
  fx: number
  fy: number
  fw: number
  fh: number
}

/** The facade's zoom-aware placement of a NEW box on a screen (see placeOnScreen in
 *  useDashboards), handed to the ops modules that drop boxes. */
export type PlaceOnScreen = (
  d: Dashboard,
  place: (items: FracGeom[], b: Bounds, toView: (g: FracGeom) => FracGeom) => FracGeom
) => FracGeom

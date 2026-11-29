// Content-carrying additions of the useDashboards facade: new (empty) widgets, the
// image / file / website widgets whose record is written directly, starter code and
// installs poured into an empty box, and whiteboard board elements. Built by
// createContentOps(ctx) inside useDashboards().
import {
  createWidgetRecord,
  getWidgetRecord,
  setWidgetChat,
  type WidgetChatMessage,
  type WidgetMeta,
  type WidgetVersion
} from '~/widgets/db'
import { commitFields, type WidgetFile } from '~/widgets/files'
import {
  adjacentSlotGeometry,
  dropGeometry,
  nextSlotGeometry,
  presetSlotGeometry,
  type FracGeom,
  type SizePreset
} from '~/utils/dashboard/layout'
import type { WidgetLineage } from '~/widgets/lineage'
import type { PublicCommit } from '~/widgets/history'
import type { WidgetApiSpec } from '~/widgets/apiSpec'
import type { AssetOrigin } from '~/marketplace/assetTypes'
import { markArriving } from '~/composables/widgets/useLayoutChoreography'
import { imageWidgetCode, imageWidgetTitle } from '~/utils/dashboard/imageWidget'
import { embedWidgetCode, embedWidgetTitle } from '~/utils/dashboard/embedWidget'
import { phoneWidgetCode } from '~/utils/dashboard/phoneWidget'
import { boardElementDefaults, BOARD_ELEMENT_SIZES, type BoardElement, type BoardElementKind } from '~/utils/dashboard/boardElement'
import { applyElementsPlan, dropDanglingConnectors, normalizeBoardOrigin, type BoardPlanInput } from '~/utils/dashboard/boardPlan'
import { panCanvas } from '~/widgets/dashboards/canvas/useCanvasViewport'
import { canvasScrollEnabled, defaultWidgetTitle, uid } from '~/utils/dashboard/tree'
import type { Dashboard, PlaceOnScreen } from '~/widgets/dashboards/types'

export interface ContentOpsCtx {
  getDashboard: (id?: string) => Dashboard | undefined
  snapshot: () => void
  placeOnScreen: PlaceOnScreen
  avoidTinySlot: () => boolean
}


export function createContentOps(ctx: ContentOpsCtx) {
  const { getDashboard, snapshot, placeOnScreen, avoidTinySlot } = ctx

  /**
   * Add a widget. Prefers an empty slot; if the board is full, it makes room by
   * splitting the largest widget in half — so adding never fails. An optional
   * size preset (Copilot) aims for a content-shaped slot instead of the default.
   *
   * Returns the new widget's id, or null when the board refused it (missing or
   * locked). Callers that only care whether it worked can still treat this as a
   * boolean — null is falsy — but having the id lets a caller address the box it
   * just made (onboarding seeds its composer draft; see useOnboardingStarter).
   */
  function addWidget(dashboardId?: string, opts?: { size?: SizePreset }): string | null {
    const d = getDashboard(dashboardId)
    if (!d || d.locked) return null
    snapshot()
    const title = defaultWidgetTitle(d)
    const geom = placeOnScreen(d, (items, b) => opts?.size
      ? presetSlotGeometry(items, b, opts.size, { avoidTiny: avoidTinySlot() })
      : nextSlotGeometry(items, b, { avoidTiny: avoidTinySlot() }))
    const id = uid()
    d.widgets.push({ id, title, ...geom })
    // A new box materializes onto the canvas rather than blinking into it.
    markArriving(id)
    return id
  }

  async function addImageWidget(
    input: { url: string; title?: string; at?: { x: number; y: number } },
    dashboardId?: string
  ): Promise<boolean> {
    const d = getDashboard(dashboardId)
    if (!d || d.locked || !input.url.trim()) return false
    snapshot()
    const title = imageWidgetTitle(input.title)
    const widgetId = uid()
    const version: WidgetVersion = {
      id: uid(),
      prompt: `Dropped image: ${title}`,
      code: imageWidgetCode({ url: input.url, title }),
      createdAt: Date.now()
    }
    await createWidgetRecord(widgetId, [version], version.id)
    const geom = placeOnScreen(d, (items, b) =>
      input.at ? dropGeometry(input.at, b) : nextSlotGeometry(items, b, { avoidTiny: avoidTinySlot() }))
    d.widgets.push({ id: widgetId, title, ...geom })
    return true
  }

  /**
   * Drop a File widget on the canvas: one uploaded file (its bytes already stored — see
   * ~/widgets/assetStore) shown by the host's file viewer. Shaped like addImageWidget, one
   * snapshot so one undo removes it. The tree comes from ~/files/fileWidgetTree.
   */
  async function addFileWidget(
    input: {
      tree: { code: string; files: WidgetFile[]; title: string; prompt: string }
      at?: { x: number; y: number }
      /** Starting size in canvas pixels (~/files/fileWidgetTree fileWidgetSize). */
      size?: { w: number; h: number }
    },
    dashboardId?: string
  ): Promise<boolean> {
    const d = getDashboard(dashboardId)
    if (!d || d.locked) return false
    snapshot()
    const widgetId = uid()
    const version: WidgetVersion = {
      id: uid(),
      prompt: input.tree.prompt,
      ...commitFields({ code: input.tree.code, files: input.tree.files }),
      createdAt: Date.now()
    }
    await createWidgetRecord(widgetId, [version], version.id)
    const geom = placeOnScreen(d, (items, b) =>
      input.at ? dropGeometry(input.at, b, input.size) : nextSlotGeometry(items, b, { avoidTiny: avoidTinySlot() }))
    d.widgets.push({ id: widgetId, title: input.tree.title, ...geom })
    return true
  }

  /** Canvas-space rect of the widget a link was clicked in, for placing its child
   *  next to it. A GROUP MEMBER's fractions are relative to the group's content
   *  area, not the canvas, so the group's own rect is the right anchor — using the
   *  member's would place the new box somewhere unrelated. */
  function canvasAnchorFor(d: Dashboard, widgetId: string): FracGeom | null {
    const w = d.widgets.find((x) => x.id === widgetId)
    if (!w) return null
    if (w.groupId) {
      const g = (d.groups ?? []).find((x) => x.id === w.groupId)
      return g ? { fx: g.fx, fy: g.fy, fw: g.fw, fh: g.fh } : null
    }
    return { fx: w.fx, fy: w.fy, fw: w.fw, fh: w.fh }
  }

  /**
   * Drop a website widget on the canvas — a link inside another widget, or in a
   * copilot answer, was clicked (see useSiteLaunch).
   *
   * Always the ordinary web-embed starter, the same module the "Insert web page"
   * dialog writes. A site that refuses to be framed is NOT a special payload: the
   * embed runtime's blocked panel is what offers the server-rendered preview and
   * the remote browser, and a widget that never calls ctx.embed.web can't reach
   * either of them.
   *
   * Modelled on addImageWidget rather than composed from addWidget +
   * applyStarterCode, because those snapshot separately: one click would cost the
   * user TWO undo presses. Placed beside `near` when there is room, since the new
   * widget is semantically that widget's child. Deliberately does NOT markArriving
   * — the launcher hides the box and reveals it when the flyer lands.
   *
   * A full canvas is never a refusal: a screen with a scroll axis enabled grows
   * its content layer to take the new box, and one with both axes off makes room
   * the way every other placement does — by halving its largest widget. Landing
   * the site is what the click asked for, and undo is one press away either way.
   *
   * Returns the new widget's id, or null when the dashboard is locked or missing.
   */
  async function addSiteWidget(
    input: { url: string; title?: string; near?: string },
    dashboardId?: string
  ): Promise<string | null> {
    const d = getDashboard(dashboardId)
    if (!d || d.locked || !input.url.trim()) return null

    // Snapshot BEFORE placement: adjacentSlotGeometry may halve the largest
    // widget in place when the canvas is full and cannot scroll. Capturing
    // after that would make one undo drop the new site and leave the neighbor
    // permanently half-sized.
    snapshot()
    const anchor = input.near ? canvasAnchorFor(d, input.near) : null
    // 'phone', not 'tall': a website is a page, and the web that a page is
    // designed for is a handset — the mobile layout is the one that fits a box
    // this size, and the shape says "this is a site" at a glance on the canvas.
    const geom = placeOnScreen(d, (items, b, toView) => adjacentSlotGeometry(anchor && toView(anchor), items, b, 'phone', {
      avoidTiny: avoidTinySlot(),
      // Where the room comes from on a full canvas: a scrollable screen just gets
      // taller (or wider) and nothing already placed is touched.
      grow: { x: canvasScrollEnabled(d.allowXScroll), y: canvasScrollEnabled(d.allowYScroll) }
    }))
    const title = (input.title ?? '').trim() || embedWidgetTitle(input.url)
    const widgetId = uid()
    const version: WidgetVersion = {
      id: uid(),
      prompt: `Opened link: ${input.url}`,
      code: embedWidgetCode({ url: input.url, title }),
      createdAt: Date.now()
    }
    await createWidgetRecord(widgetId, [version], version.id)
    d.widgets.push({ id: widgetId, title, ...geom })

    // On a phone the canvas reflows into a vertical stack ordered by mobileOrder,
    // and anything missing from it falls in at the BOTTOM — potentially thousands
    // of pixels below the link that was just tapped. Slot the child in right after
    // its parent instead. Only meaningful once an order exists (the user has
    // rearranged); otherwise reading order already puts it near the source.
    if (input.near && d.mobileOrder?.length) {
      const at = d.mobileOrder.indexOf(input.near)
      if (at >= 0) d.mobileOrder = [...d.mobileOrder.slice(0, at + 1), widgetId, ...d.mobileOrder.slice(at + 1)]
    }

    return widgetId
  }

  /**
   * A new Phone widget showing `phoneId` on the active screen — the Copilot's spawn path
   * (the empty-hero tile fills a widget already placed via applyStarterCode instead).
   * Placed in a handset-shaped slot; callers reshape it to life size. Null when the
   * screen is locked or missing.
   */
  async function addPhoneWidget(input: { phoneId: string; title: string; prompt: string }, dashboardId?: string): Promise<string | null> {
    const d = getDashboard(dashboardId)
    if (!d || d.locked) return null
    snapshot()
    const geom = placeOnScreen(d, (items, b) => adjacentSlotGeometry(null, items, b, 'phone', {
      avoidTiny: avoidTinySlot(),
      grow: { x: canvasScrollEnabled(d.allowXScroll), y: canvasScrollEnabled(d.allowYScroll) }
    }))
    const widgetId = uid()
    const version: WidgetVersion = { id: uid(), prompt: input.prompt, code: phoneWidgetCode({ phoneId: input.phoneId }), createdAt: Date.now() }
    await createWidgetRecord(widgetId, [version], version.id)
    d.widgets.push({ id: widgetId, title: input.title, ...geom })
    return widgetId
  }

  /**
   * Give an EMPTY widget already on the canvas its first version straight from a
   * pre-built code module — no AI turn, no new widget: the empty-hero's photo /
   * camera / embed tiles (EmptyHero.vue) use this so their widget id and geometry
   * stay the one already placed, unlike addImageWidget which always drops a fresh
   * widget. Mirrors addImageWidget/createScreenWithWidgets' "record written
   * directly" pattern. Returns false when the dashboard is locked, the widget
   * can't be found, or it already has a version (never clobber a widget mid-build).
   */
  async function applyStarterCode(
    widgetId: string,
    /** `files` carries a multi-file source across (the Library tile can hand over a widget
     *  the agent had split); without it the copy is index.js alone and fails on its first
     *  relative import. Absent for the single-file starters, which stay exactly as they were. */
    input: { code: string; prompt: string; title?: string; files?: WidgetFile[] },
    dashboardId?: string
  ): Promise<boolean> {
    const d = getDashboard(dashboardId)
    if (!d || d.locked) return false
    const w = d.widgets.find((widget) => widget.id === widgetId)
    if (!w) return false
    const existing = await getWidgetRecord(widgetId)
    if (existing?.versions.length) return false
    snapshot()
    const version: WidgetVersion = {
      id: uid(),
      prompt: input.prompt,
      ...commitFields({ code: input.code, files: input.files }),
      createdAt: Date.now()
    }
    await createWidgetRecord(widgetId, [version], version.id)
    if (input.title) w.title = input.title
    return true
  }

  /**
   * Give an EMPTY widget already on the canvas a published install — the community
   * gallery uses this so "browse, then use" fills the box the hero is sitting in
   * instead of dropping a second widget beside it. Same guards as applyStarterCode.
   * The versions, lineage and origin are the install's own (already stamped by the
   * caller); this only places them.
   */
  async function applyInstalledWidget(
    widgetId: string,
    input: {
      title: string
      versions: WidgetVersion[]
      activeVersionId: string | null
      meta?: WidgetMeta
      lineage?: WidgetLineage
      ancestry?: PublicCommit[]
      origin?: AssetOrigin
      api?: WidgetApiSpec
      chat?: WidgetChatMessage[]
    },
    dashboardId?: string
  ): Promise<boolean> {
    const d = getDashboard(dashboardId)
    if (!d || d.locked) return false
    const w = d.widgets.find((widget) => widget.id === widgetId)
    if (!w) return false
    if (!input.versions.length) return false
    const existing = await getWidgetRecord(widgetId)
    if (existing?.versions.length) return false
    snapshot()
    await createWidgetRecord(
      widgetId,
      input.versions,
      input.activeVersionId,
      input.meta,
      input.lineage,
      input.ancestry,
      input.origin,
      input.api
    )
    if (input.chat?.length) await setWidgetChat(widgetId, input.chat)
    if (input.title) w.title = input.title
    return true
  }

  /**
   * Drop a whiteboard board element (text, sticky note, shape, line…) on the
   * screen. NOT a widget: it joins the screen's annotation layer, overlaps
   * freely (no collision) and paints under or above the widget boxes. Centred
   * on `at` when given, else on the canvas centre. Returns the new id.
   */
  function addBoardElement(
    input: { kind: BoardElementKind; at?: { x: number; y: number }; src?: string },
    dashboardId?: string
  ): string | null {
    const d = getDashboard(dashboardId)
    if (!d || d.locked) return null
    snapshot()
    const size = BOARD_ELEMENT_SIZES[input.kind]
    // No point given: the middle of the canvas as the screen shows it.
    const geom = placeOnScreen(d, (_items, b) => dropGeometry(input.at ?? { x: b.w / 2, y: b.h / 2 }, b, size))
    const el: BoardElement = {
      id: uid(),
      ...boardElementDefaults(input.kind),
      ...geom,
      ...(input.src ? { src: input.src } : {})
    }
    ;(d.boardElements ??= []).push(el)
    return el.id
  }

  /**
   * Patch a board element. Gesture-driven geometry writes pass
   * `withSnapshot: false` (the drag start already snapshotted via beginGesture)
   * so undo lands on whole gestures, not per-frame steps; likewise per-keystroke
   * content edits, so typing doesn't flood the undo stack.
   */
  function updateBoardElement(
    dashboardId: string,
    elementId: string,
    patch: Partial<Omit<BoardElement, 'id' | 'kind'>>,
    opts: { withSnapshot?: boolean } = {}
  ) {
    const d = getDashboard(dashboardId)
    if (!d || d.locked) return
    const el = (d.boardElements ?? []).find((e) => e.id === elementId)
    if (!el || (el.locked && patch.locked === undefined)) return
    if (opts.withSnapshot !== false) snapshot()
    Object.assign(el, patch)
  }

  function removeBoardElement(dashboardId: string, elementId: string) {
    const d = getDashboard(dashboardId)
    if (!d || d.locked) return
    const list = d.boardElements ?? []
    const idx = list.findIndex((e) => e.id === elementId)
    if (idx === -1 || list[idx]!.locked) return
    snapshot()
    list.splice(idx, 1)
    dropDanglingConnectors(list, new Set([elementId]))
  }

  /**
   * Apply a whole batch of board-element edits (Copilot's `canvas_elements`) as ONE
   * undo step: adds with every field set, updates, removes. Locked elements and
   * locked screens are left alone. Returns the new ids in add order.
   */
  function applyBoardPlan(
    plan: BoardPlanInput,
    dashboardId?: string
  ): { ids: string[]; updated: number; removed: number } | null {
    const d = getDashboard(dashboardId)
    if (!d || d.locked) return null
    if (!plan.adds.length && !plan.updates.length && !plan.removes.length) return { ids: [], updated: 0, removed: 0 }
    snapshot()
    const done = applyElementsPlan((d.boardElements ??= []), plan, uid)
    settleBoardOrigin(d.id)
    return done
  }

  /**
   * Put a board that reaches left of / above the origin back onto it (everything moves
   * together — see normalizeBoardOrigin) and scroll the view by as much, so nothing
   * jumps on screen. Part of whatever undo step is open (a plan, a drag).
   */
  function settleBoardOrigin(dashboardId: string) {
    const d = getDashboard(dashboardId)
    if (!d) return
    const { dx, dy } = normalizeBoardOrigin(d)
    if (dx || dy) panCanvas(d.id, dx, dy)
  }

  /**
   * Restack board elements: `front` paints them over every other element (the list is
   * paint order), `back` under. Their relative order is kept. One undo step.
   */
  function reorderBoardElements(dashboardId: string, ids: readonly string[], to: 'front' | 'back') {
    const d = getDashboard(dashboardId)
    if (!d || d.locked || !ids.length) return
    const list = d.boardElements ?? []
    const want = new Set(ids)
    const moving = list.filter((e) => want.has(e.id))
    if (!moving.length) return
    const rest = list.filter((e) => !want.has(e.id))
    const next = to === 'front' ? [...rest, ...moving] : [...moving, ...rest]
    if (next.every((e, i) => e === list[i])) return
    snapshot()
    list.splice(0, list.length, ...next)
  }

  return {
    reorderBoardElements,
    applyBoardPlan,
    settleBoardOrigin,
    addWidget,
    addImageWidget,
    addFileWidget,
    addSiteWidget,
    addPhoneWidget,
    applyStarterCode,
    applyInstalledWidget,
    addBoardElement,
    updateBoardElement,
    removeBoardElement
  }
}

// The `app` tool group in a SERVER run (platform mode): where each call lands.
//
// One rule decides it (app/copilot/appActions.ts APP_TOOL_PLACE): the server is the ONLY
// layout writer of a server run. Workspace/screen/widget-box edits run here through the
// layout ops (copilotLayoutOps.ts, compare-and-set on workspace_layouts); everything
// that needs the live app — what the user is LOOKING at, panels, their social session,
// captures — goes to the tab that sent the turn as a browser call
// (copilotBrowserCalls.ts), which runs the SAME executor the browser loop uses.
//
// Before a view call that follows a layout write, the tab is told the revision to wait
// for (`afterRev`), so "create a workspace and go there" never switches to a screen the
// tab hasn't received yet.
//
// Consequential server ops (delete a workspace, clear a screen) get the user's yes
// through a `__confirm` browser call first; the tab claims the call before answering,
// so a yes that lands after a timeout or a Stop never runs anything.

import type { SupabaseClient } from '@supabase/supabase-js'
import type { Database, Json } from '~/types/database.types'
import type { ToolResult } from '~/copilot/copilotAgentLoop'
import type { CopilotRunPayload } from '~/copilot/copilotRun'
import {
  APP_TOOL_PLACE,
  SCREEN_OPS,
  TIDY_STYLES,
  WIDGET_OPS,
  WIDGET_RESIZE_PRESETS,
  WORKSPACE_OPS,
  enumArg,
  isAppTool,
  parseCanvasScroll,
  resolveScreen,
  resolveWidget,
  resolveWorkspace,
  screenPath,
  strArg,
  widgetOpPlace,
  type AppTree
} from '~/copilot/appActions'
import type { AppConfirmRequest } from '~/copilot/copilotAppTools'
import type { CopilotSizePreset } from '~/copilot/copilotTools'
import { applyMoves, planArrange, screenBoxes } from '~/copilot/canvasArrange'
import { parseCanvasElementInput } from '~/copilot/canvasElement'
import { describeElements } from '~/copilot/canvasElements'
import type { BrowserCallBroker } from './copilotBrowserCalls'
import { NO_APP_WINDOW } from './copilotBrowserCalls'
import {
  createScreen,
  readLayout,
  rememberActiveScreen,
  updateScreen,
  type ActiveScreenPick,
  type LayoutBlob
} from './copilotUserData'
import {
  applyLayoutBoardOps,
  archiveLayoutWidget,
  clearLayoutScreen,
  createLayoutWorkspace,
  deleteLayoutWorkspace,
  insertLayoutCanvasElement,
  moveLayoutScreen,
  moveLayoutWidget,
  renameLayoutScreen,
  renameLayoutWidget,
  renameLayoutWorkspace,
  resizeLayoutWidget,
  setLayoutScreenLock,
  setLayoutScreenZoom,
  setLayoutScreenScroll,
  setLayoutWidgetHidden,
  setLayoutWidgetLock
} from './copilotLayoutOps'
import { addWidgetToScreen, generateServerTitle, queueServerWidgetTurn, renameWidgetOnScreen, tidyScreen } from './copilotWidgetBuild'

type Db = SupabaseClient<Database>

export interface ServerAppToolContext {
  db: Db
  userId: string
  runId: string
  conversationId: string
  payload: CopilotRunPayload
  /** The screen server-side widget tools act on; moved by switch/create. */
  screen: ActiveScreenPick | null
  /** Unset when the turn has no tab to ask (lanes, old clients, missing table). */
  browser?: BrowserCallBroker
  signal?: AbortSignal
}

/** Workspaces → screens → widgets as the layout row has them. */
export function appTreeFromLayout(layout: LayoutBlob, active: ActiveScreenPick | null): AppTree {
  const workspaces = layout.workspaces.map((ws) => ({
    id: ws.id,
    name: ws.name,
    screens: ws.dashboards
      .filter((d) => d && typeof d === 'object' && typeof d.id === 'string')
      .map((d) => ({
        id: d.id,
        name: d.name,
        locked: !!d.locked,
        widgets: (Array.isArray(d.widgets) ? d.widgets : []).map((w) => ({ id: w.id, title: w.title, ...(w.tiled ? { tiled: true } : {}), ...(w.collapsed ? { collapsed: true } : {}), ...(w.hidden ? { hidden: true } : {}) })),
        ...(d.boardElements?.length ? { boardElements: d.boardElements.map(el => ({ ...el })) } : {}),
        ...(typeof d.zoom === 'number' ? { zoom: d.zoom } : {}),
        ...(typeof d.allowXScroll === 'boolean' ? { allowXScroll: d.allowXScroll } : {}),
        ...(typeof d.allowYScroll === 'boolean' ? { allowYScroll: d.allowYScroll } : {})
      }))
  }))
  const ws = workspaces.find((w) => w.id === active?.workspaceId) ?? workspaces[0]
  return {
    workspaces,
    activeWorkspaceId: ws?.id ?? '',
    activeScreenId: active?.screenId ?? ws?.screens[0]?.id ?? ''
  }
}

const NEEDS_APP = (what: string): ToolResult => ({ content: `${what} ${NO_APP_WINDOW}`, isError: true })

/**
 * The server-side executor for app tools (and the browser-first screen tools). Returns
 * null for a tool it doesn't own.
 */
export function makeServerAppExecutor(ctx: ServerAppToolContext) {
  const { db, userId } = ctx
  const layoutGuard = { assertCurrent: () => ctx.signal?.throwIfAborted() }

  async function tree(): Promise<{ tree: AppTree, rev: number }> {
    const row = await readLayout(db, userId)
    if (!row) throw new Error('This account has no workspace yet — open the app once to create one.')
    return { tree: appTreeFromLayout(row.layout, ctx.screen), rev: row.rev }
  }

  async function currentRev(): Promise<number | undefined> {
    try {
      return (await readLayout(db, userId))?.rev
    } catch {
      return undefined
    }
  }

  /** Hand the whole call to the tab, after any layout write it must see first. */
  async function inBrowser(toolUseId: string, name: string, input: Record<string, unknown>): Promise<ToolResult> {
    if (!ctx.browser?.available()) return NEEDS_APP('')
    return ctx.browser.ask(toolUseId, name, input, { afterRev: await currentRev() })
  }

  /** Move the user's view (best effort — the server's own screen already moved). */
  async function showScreen(toolUseId: string, workspaceId: string, screenId: string, rev: number | undefined): Promise<string> {
    ctx.screen = { workspaceId, screenId }
    await rememberActiveScreen(db, userId, ctx.screen).catch(() => {})
    if (!ctx.browser?.available()) return ' (The app window will open there next time — it is not open now.)'
    const r = await ctx.browser.ask(toolUseId, 'switch_screen', { screen: screenId, workspace: workspaceId }, { afterRev: rev })
    return r.isError ? ` (The app window could not switch: ${r.content})` : ` ${r.content}`
  }

  /** The user's yes, through the tab (which claims the call before answering). */
  async function confirm(toolUseId: string, req: AppConfirmRequest): Promise<boolean> {
    if (!ctx.browser?.available()) return false
    const r = await ctx.browser.ask(toolUseId, '__confirm', req as unknown as Record<string, unknown>)
    return !ctx.signal?.aborted && !r.isError && r.content === 'approved'
  }

  const declined = (what: string): ToolResult => ({ content: `Not done — the user declined: ${what}.`, meta: { declined: true } })

  return async function executeServerAppTool(name: string, input: Record<string, unknown>, toolUseId: string): Promise<ToolResult | null> {
    ctx.signal?.throwIfAborted()
    // ── the browser-first screen tools ──
    if (name === 'switch_screen' && ctx.payload.scope.app) {
      const { tree: t, rev } = await tree()
      const r = resolveScreen({ screen: String(input.screen ?? ''), workspace: strArg(input, 'workspace', 80) }, t)
      if (!r.ok) throw new Error(r.error)
      const moved = await showScreen(toolUseId, r.value.workspace.id, r.value.screen.id, rev)
      return { content: `Now on "${screenPath(r.value)}" (screen id ${r.value.screen.id}). New widgets land here.${moved}`, meta: { id: r.value.screen.id, name: r.value.screen.name } }
    }
    if (name === 'create_screen' && ctx.payload.scope.app) {
      const { tree: t } = await tree()
      const ws = t.workspaces.find((w) => w.id === ctx.screen?.workspaceId) ?? t.workspaces[0]
      if (!ws) throw new Error('This account has no workspace yet — open the app once to create one.')
      const nm = strArg(input, 'name', 60) ?? `Screen ${ws.screens.length + 1}`
      const screen = await createScreen(db, userId, ws.id, nm)
      const moved = await showScreen(toolUseId, ws.id, screen.id, await currentRev())
      return { content: `Created screen "${screen.name}" (id ${screen.id}) and switched to it. New widgets land here.${moved}`, meta: { id: screen.id, name: screen.name } }
    }
    if (!isAppTool(name)) return null
    if (!ctx.payload.scope.app) return { content: 'App control is turned off for this conversation.', isError: true }

    const place = APP_TOOL_PLACE[name]
    if (place === 'browser') return inBrowser(toolUseId, name, input)

    switch (name) {
      case 'widget_action': {
        const op = enumArg(input, 'op', WIDGET_OPS)
        if (!op) throw new Error(`widget_action needs op: ${WIDGET_OPS.join(', ')}.`)
        // Views, library/back-end ops and duplicates (a new widget RECORD) are the tab's.
        if (widgetOpPlace(op) === 'browser' || op === 'duplicate' || (op==='resize' && strArg(input,'widget',120)?.startsWith('panel:'))) return inBrowser(toolUseId, name, input)
        const { tree: t } = await tree()
        const r = resolveWidget(strArg(input, 'widget', 120) ?? '', t)
        if (!r.ok) throw new Error(r.error)
        const id = r.value.widget.id
        switch (op) {
          case 'rename': {
            const title = strArg(input, 'name', 80)
            if (!title) throw new Error('Say the new title.')
            return { content: (await renameLayoutWidget(db, userId, id, title)).summary }
          }
          case 'close': {
            if (!ctx.browser?.available()) return NEEDS_APP('Closing a widget needs the user\'s yes.')
            const ok = await confirm(toolUseId, { action: 'widgetAction', args: { widget: r.value.widget.title, action: 'close and archive' }, danger: true })
            if (!ok) return declined(`close "${r.value.widget.title}"`)
            return { content: `${(await archiveLayoutWidget(db, userId, id, layoutGuard)).summary} revert_last_change can put it back.` }
          }
          case 'move_to_screen': {
            const s = resolveScreen({ screen: strArg(input, 'screen', 80) ?? '', workspace: strArg(input, 'workspace', 80) }, t)
            if (!s.ok) throw new Error(s.error)
            return { content: (await moveLayoutWidget(db, userId, id, s.value.screen.id)).summary }
          }
          case 'resize': {
            const preset = enumArg(input, 'preset', WIDGET_RESIZE_PRESETS)
            if (!preset) throw new Error(`resize needs a preset: ${WIDGET_RESIZE_PRESETS.join(', ')}.`)
            return { content: (await resizeLayoutWidget(db, userId, id, preset)).summary }
          }
          case 'lock':
          case 'unlock':
            return { content: (await setLayoutWidgetLock(db, userId, id, op === 'lock')).summary }
          case 'hide':
          case 'show':
            return { content: (await setLayoutWidgetHidden(db, userId, id, op === 'hide')).summary }
        }
        return null
      }

      case 'manage_workspace': {
        const op = enumArg(input, 'op', WORKSPACE_OPS)
        if (!op) throw new Error(`manage_workspace needs op: ${WORKSPACE_OPS.join(', ')}.`)
        const { tree: t } = await tree()
        if (op === 'create') {
          const nm = strArg(input, 'name', 60)
          if (!nm) throw new Error('A new workspace needs a name.')
          const res = await createLayoutWorkspace(db, userId, { name: nm, icon: strArg(input, 'icon', 2) })
          const moved = await showScreen(toolUseId, res.workspaceId, res.screenId, res.rev)
          return { content: `Created the workspace "${res.name}" and switched to it.${moved}`, meta: { id: res.workspaceId } }
        }
        const r = resolveWorkspace(strArg(input, 'workspace', 80) ?? t.activeWorkspaceId, t)
        if (!r.ok) throw new Error(r.error)
        if (op === 'rename') {
          const nm = strArg(input, 'name', 60)
          if (!nm) throw new Error('Say the new name.')
          return { content: (await renameLayoutWorkspace(db, userId, r.value.id, { name: nm, icon: strArg(input, 'icon', 2) })).summary }
        }
        if (t.workspaces.length <= 1) throw new Error('This is the only workspace — it cannot be deleted.')
        if (!ctx.browser?.available()) return NEEDS_APP('Deleting a workspace needs the user\'s yes.')
        const ok = await confirm(toolUseId, { action: 'deleteWorkspace', args: { workspace: r.value.name, screens: String(r.value.screens.length) }, danger: true })
        if (!ok) return declined(`delete the workspace "${r.value.name}"`)
        const res = await deleteLayoutWorkspace(db, userId, r.value.id, layoutGuard)
        // The tab may have been ON the deleted workspace: put it somewhere real.
        const after = await tree()
        const home = after.tree.workspaces[0]
        const moved = home?.screens[0] ? await showScreen(toolUseId, home.id, home.screens[0].id, after.rev) : ''
        return { content: `${res.summary}${moved}` }
      }

      case 'manage_screen': {
        const op = enumArg(input, 'op', SCREEN_OPS)
        if (!op) throw new Error(`manage_screen needs op: ${SCREEN_OPS.join(', ')}.`)
        // Closing saves a capture of the screen to the library — built from browser
        // state — and duplicating needs new widget records: both are the tab's.
        if (op === 'close' || op === 'duplicate') return inBrowser(toolUseId, name, input)
        const { tree: t } = await tree()
        const r = resolveScreen({ screen: strArg(input, 'screen', 80) ?? t.activeScreenId, workspace: strArg(input, 'workspace', 80) }, t)
        if (!r.ok) throw new Error(r.error)
        const hit = r.value
        switch (op) {
          case 'rename': {
            const nm = strArg(input, 'name', 60)
            if (!nm) throw new Error('Say the new name.')
            return { content: (await renameLayoutScreen(db, userId, hit.screen.id, nm)).summary }
          }
          case 'move_to_workspace': {
            const to = strArg(input, 'toWorkspace', 80)
            if (!to) throw new Error('Say which workspace to move it to (toWorkspace).')
            const w = resolveWorkspace(to, t)
            if (!w.ok) throw new Error(w.error)
            return { content: (await moveLayoutScreen(db, userId, hit.screen.id, w.value.id)).summary }
          }
          case 'lock':
          case 'unlock':
            return { content: (await setLayoutScreenLock(db, userId, hit.screen.id, op === 'lock')).summary }
          case 'clear': {
            const count = hit.screen.widgets?.length ?? 0
            if (!count) return { content: `"${screenPath(hit)}" is already empty.` }
            if (!ctx.browser?.available()) return NEEDS_APP('Clearing a screen needs the user\'s yes.')
            const ok = await confirm(toolUseId, { action: 'clearScreen', args: { screen: screenPath(hit), count: String(count) }, danger: true })
            if (!ok) return declined(`clear "${screenPath(hit)}"`)
            return { content: (await clearLayoutScreen(db, userId, hit.screen.id, layoutGuard)).summary }
          }
          case 'tidy': {
            const style = enumArg(input, 'style', TIDY_STYLES)
            const { result } = await updateScreen(db, userId, hit.screen.id, (s) => tidyScreen(s, { force: true, ...(style ? { style } : {}) }))
            return { content: `Re-composed "${screenPath(hit)}": ${result.moved} box(es) moved, no gaps.` }
          }
          case 'zoom': {
            const z = Number(input.zoom)
            if (!Number.isFinite(z) || z <= 0) throw new Error('Give a zoom like 0.8 or 1.25 (1 = 100%).')
            return { content: (await setLayoutScreenZoom(db, userId, hit.screen.id, z)).summary }
          }
          case 'scroll':
            return { content: (await setLayoutScreenScroll(db, userId, hit.screen.id, parseCanvasScroll(input), layoutGuard)).summary }
        }
        return null
      }

      case 'arrange_canvas': {
        // Plan AND write inside one compare-and-set transaction, so the rects the plan
        // read are the rects it overwrites (the layout blob has ONE writer in a server run).
        const { tree: t } = await tree()
        const screenId = ctx.screen?.screenId ?? t.activeScreenId
        const { result } = await updateScreen(db, userId, screenId, (screen) => {
          if (screen.locked) throw new Error(`Screen "${screen.name}" is locked — unlock it first.`)
          const plan = planArrange(screenBoxes(screen), input)
          const written = plan.moves.length ? applyMoves(screen, plan.moves) : []
          if (written.length) screen.handArranged = true
          return { plan, written }
        })
        const { plan, written } = result
        if (!plan.moves.length) {
          const why = plan.warnings.length ? ` ${plan.warnings.join(' ')}` : ''
          return { content: `${plan.summary || 'Nothing moved.'}${why}`.trim(), isError: !plan.summary && plan.warnings.length > 0 }
        }
        return {
          content: [plan.summary, ...plan.warnings.slice(0, 4).map((w) => `Warning: ${w}`)].join('\n'),
          meta: { moved: written.length }
        }
      }

      case 'canvas_elements': {
        // Planned and written in one layout transaction (see applyLayoutBoardOps); the
        // open tab is asked only to SHOW the result, once it has adopted the new rev.
        const { tree: t } = await tree()
        let screenId = ctx.screen?.screenId ?? t.activeScreenId
        const named = strArg(input, 'screen', 80)
        if (named) {
          const r = resolveScreen({ screen: named, workspace: strArg(input, 'workspace', 80) }, t)
          if (!r.ok) throw new Error(r.error)
          screenId = r.value.screen.id
        }
        const res = await applyLayoutBoardOps(db, userId, screenId, input.ops, layoutGuard)
        const { plan } = res
        const refIds = new Map(plan.adds.flatMap((a, i) => (a.ref && res.ids[i] ? [[a.ref, res.ids[i]!] as const] : [])))
        let focused = ''
        if (plan.focus) {
          const f = plan.focus
          const ids = f.all ? ['all'] : [...f.ids, ...f.refs.map((r) => refIds.get(r)!).filter(Boolean), ...(f.added ? res.ids : [])]
          if (!ctx.browser?.available()) focused = 'The app is not open, so the view was not moved.'
          else {
            const r = await ctx.browser.ask(toolUseId, 'canvas_elements', { ops: [{ op: 'focus', ids: ids.length ? ids : ['all'] }] }, { afterRev: res.rev })
            focused = r.isError ? `The view was not moved: ${r.content}` : 'Zoomed the user\'s view to it.'
          }
        }
        if (plan.present) {
          const ids = [...plan.present.ids, ...plan.present.refs.map((r) => refIds.get(r)!).filter(Boolean)]
          if (!ctx.browser?.available()) focused = [focused, 'The app is not open, so nothing was presented.'].filter(Boolean).join(' ')
          else {
            const r = await ctx.browser.ask(toolUseId, 'canvas_elements', { ops: [{ op: 'present', ...(ids.length ? { ids } : {}) }] }, { afterRev: res.rev })
            focused = [focused, r.isError ? `Not presented: ${r.content}` : r.content].filter(Boolean).join(' ')
          }
        }
        const lines = [
          res.summary,
          refIds.size ? `Ids: ${[...refIds].slice(0, 40).map(([r, id]) => `${r}=${id}`).join(' ')}` : '',
          focused,
          ...plan.warnings.slice(0, 8).map((w) => `Warning: ${w}`),
          plan.list || !Array.isArray(input.ops) ? describeElements(res.elements, plan.list?.limit, plan.list?.offset) : ''
        ].filter(Boolean)
        return { content: lines.join('\n'), meta: { added: res.ids.length, updated: res.updated, removed: res.removed } }
      }

      case 'insert_canvas_element': {
        const element = parseCanvasElementInput(input)
        const { tree: t } = await tree()
        const r = resolveScreen({ screen: strArg(input, 'screen', 80) ?? t.activeScreenId, workspace: strArg(input, 'workspace', 80) }, t)
        if (!r.ok) throw new Error(r.error)
        const res = await insertLayoutCanvasElement(db, userId, r.value.screen.id, element, layoutGuard)
        return { content: res.summary, meta: { screenId: r.value.screen.id, element: res.element } }
      }

      case 'build_dashboard':
        return buildDashboard(toolUseId, input)

      case 'revert_last_change':
        return revertLastChange()
    }
    return null
  }

  /**
   * A new screen and every widget build QUEUED at once — returns in seconds. The tab
   * that sent the turn drives the queued jobs (useWidgetBuildJobs), the widgets:build
   * sweep finishes any it can't; every device paints them filling in.
   */
  async function buildDashboard(toolUseId: string, input: Record<string, unknown>): Promise<ToolResult> {
    const nm = strArg(input, 'name', 60)
    if (!nm) throw new Error('build_dashboard needs a screen name.')
    const specs = (Array.isArray(input.widgets) ? input.widgets : [])
      .map((w) => (w ?? {}) as Record<string, unknown>)
      .map((w) => ({
        prompt: strArg(w, 'prompt', 6000) ?? '',
        title: strArg(w, 'title', 80),
        size: enumArg(w, 'size', ['hero', 'wide', 'tall', 'card'] as const) as CopilotSizePreset | undefined
      }))
      .filter((w) => w.prompt)
      .slice(0, 8)
    if (!specs.length) throw new Error('build_dashboard needs widgets: [{ prompt }, …] (1-8).')
    const { tree: t } = await tree()
    let ws = t.workspaces.find((w) => w.id === ctx.screen?.workspaceId) ?? t.workspaces[0]
    const wsRef = strArg(input, 'workspace', 80)
    if (wsRef) {
      const r = resolveWorkspace(wsRef, t)
      if (!r.ok) throw new Error(r.error)
      ws = r.value
    }
    if (!ws) throw new Error('This account has no workspace yet — open the app once to create one.')
    const screen = await createScreen(db, userId, ws.id, nm)
    ctx.screen = { workspaceId: ws.id, screenId: screen.id }
    await rememberActiveScreen(db, userId, ctx.screen).catch(() => {})

    // Boxes first, one compare-and-set each (they share the per-user write queue).
    const boxes: Array<{ id: string, title: string, prompt: string, named: boolean }> = []
    const failed: string[] = []
    for (const s of specs) {
      try {
        const { widget } = await addWidgetToScreen(db, userId, screen.id, { size: s.size, title: s.title })
        boxes.push({ id: widget.id, title: widget.title, prompt: s.prompt, named: !!s.title })
      } catch (err) {
        failed.push(err instanceof Error ? err.message : String(err))
      }
    }
    try {
      await updateScreen(db, userId, screen.id, (s) => tidyScreen(s))
    } catch {
      /* layout is a finish, not a precondition */
    }
    // Then the builds, all queued together.
    const queued = await Promise.allSettled(boxes.map((b) =>
      queueServerWidgetTurn(db, db, userId, {
        widgetId: b.id,
        prompt: b.prompt,
        reasoningLevel: ctx.payload.reasoningLevel,
        webSearch: ctx.payload.webSearch,
        copilotRunId:ctx.runId,
        signal:ctx.signal
      })
    ))
    queued.forEach((q, i) => {
      if (q.status === 'rejected') failed.push(`${boxes[i]!.title}: ${q.reason instanceof Error ? q.reason.message : String(q.reason)}`)
    })
    // Names land while the builds run — never in front of them.
    for (const b of boxes) {
      if (b.named) continue
      void generateServerTitle(userId, b.prompt,ctx.signal)
        .then((auto) => {ctx.signal?.throwIfAborted();return auto ? renameWidgetOnScreen(db, userId, screen.id, b.id, auto) : undefined})
        .catch(() => {})
    }
    const moved = await showScreen(toolUseId, ws.id, screen.id, await currentRev())
    const started = boxes.filter((_, i) => queued[i]?.status === 'fulfilled')
    return {
      content: `Created the screen "${screen.name}" and started ${started.length} widget build(s) in parallel — they fill in as each finishes, and the user is told when they are ready:\n${started.map((b) => `- "${b.title}" (id ${b.id})`).join('\n')}${failed.length ? `\n${failed.length} could not start: ${failed.join('; ')}` : ''}${moved}`,
      isError: !started.length,
      meta: { screen: { id: screen.id, name: screen.name }, widgets: started.map((b) => ({ id: b.id, title: b.title })), failed }
    }
  }

  /** Restore the layout as it was before this conversation's previous layout-changing
   *  turn — only while nothing has changed since. */
  async function revertLastChange(): Promise<ToolResult> {
    const { data, error } = await db
      .from('copilot_runs')
      .select('id, layout_before, layout_after_rev, created_at')
      .eq('user_id', userId)
      .eq('conversation_id', ctx.conversationId)
      .neq('id', ctx.runId)
      .not('layout_before', 'is', null)
      .order('created_at', { ascending: false })
      .limit(1)
    if (error) throw new Error(/layout_before/.test(error.message) ? 'Undo is not available yet on this server.' : `Could not read the previous turn: ${error.message}`)
    const prev = data?.[0]
    if (!prev?.layout_before || prev.layout_after_rev == null) {
      return { content: 'There is no layout change from an earlier turn of this conversation to undo.' }
    }
    const before = prev.layout_before as unknown as LayoutBlob
    const { data: rows, error: writeErr } = await db
      .from('workspace_layouts')
      .update({ layout: before as unknown as Json, rev: Number(prev.layout_after_rev) + 1, origin: 'server:copilot-run', updated_at: new Date().toISOString() })
      .eq('user_id', userId)
      .eq('rev', Number(prev.layout_after_rev))
      .select('rev')
    if (writeErr) throw new Error(`Could not restore the layout: ${writeErr.message}`)
    if (!rows?.length) {
      return { content: 'The layout has changed since that turn (by hand or on another device), so undoing it would also throw away those changes. Nothing was restored — offer to put specific things back instead.' }
    }
    // One undo per turn: forget the snapshot so a second "undo" can't replay it.
    await db.from('copilot_runs').update({ layout_before: null, layout_after_rev: null }).eq('id', prev.id)
    return { content: 'Restored the layout as it was before the previous turn.' }
  }
}

/** The run's layout as it was at the start, to keep for "undo that" when the run changed
 *  it. Null when there is no layout yet. */
export async function layoutSnapshot(db: Db, userId: string): Promise<{ layout: LayoutBlob, rev: number } | null> {
  try {
    return await readLayout(db, userId)
  } catch {
    return null
  }
}

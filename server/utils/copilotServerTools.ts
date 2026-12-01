// The Copilot tool executor for a SERVER-side run — makeCopilotExecutor's twin for a
// turn that has no browser on the other end.
//
// The tool DEFINITIONS are the browser's (copilotClientTools — one canonical schema
// per name), so the model sees the same surface either way; what differs is where
// each call lands. Everything the account's replicated state can answer is answered
// from the cloud rows (screens and widget boxes from workspace_layouts; wires and
// connection metadata from user_docs — see copilotUserData.ts); credentials come
// from the vault for one call; widget builds go through the same durable
// widget_build_jobs runner the widgets:build sweep uses; and a trade waits on a
// human decision written to the run row by whichever device answers it.
//
// Tools that genuinely need the live browser — a venue adapter that only runs there,
// wire code generation — answer with a plain, honest error the model can route
// around ("not available in a background run"), never a silent no-op.
//
// Result convention mirrors copilotTools.ts: { content, isError?, meta? }, capped.

import type { SupabaseClient } from '@supabase/supabase-js'
import type { Database } from '~/types/database.types'
import type { ToolExecutor, ToolResult } from '~/copilot/copilotAgentLoop'
import type { CopilotToolProgress, CopilotEvent } from '~/copilot/copilotTypes'
import { WIDGET_SIZE_PRESETS, generateMediaInput, type CopilotConfirmRequest, type CopilotSizePreset } from '~/copilot/copilotTools'
import { DEFAULT_MODELS } from '~/ai/models'
import { zeroUsage } from '~/codegen/usage'
import { generateMedia, mediaRequest } from './openrouterMedia'
import { requirePlatformAiKey } from './platformAi'
import type { CopilotRunPayload } from '~/copilot/copilotRun'
import { KEYLESS_PROVIDER_IDS } from '~/connections/keylessProviders'
import { formatWidgetReadout } from '~/copilot/widgetReadout'
import { readWidgetDoc } from './widgetBuildJobs'
import { serverAccountSnapshot, serverMarketHistory, serverQueryDatabase } from './agentData'
import { closeCloudPosition, placeCloudOrder } from './venueAccount'
import {
  createScreen,
  listAllWidgets,
  listConnections,
  listLinks,
  openUserConnection,
  readScreen,
  readScreens,
  readWidgetState,
  readWorkspaceTree,
  rememberActiveScreen,
  updateScreen,
  writeUserDocs,
  type ActiveScreenPick,
  type ConnectionMetaDoc
} from './copilotUserData'
import type { BrowserCallBroker } from './copilotBrowserCalls'
import { runServerMessagesTool, supabaseMessagesDeps } from './copilotServerMessages'
import {
  addWidgetToScreen,
  adoptInFlightBuild,
  generateServerTitle,
  removeWidgetFromScreen,
  renameWidgetOnScreen,
  runServerWidgetTurn,
  tidyScreen
} from './copilotWidgetBuild'

type Db = SupabaseClient<Database>

const DB_VENUES = new Set(['postgres', 'clickhouse'])
const BROKER_VENUES = new Set(['oanda'])

function capJson(value: unknown, maxChars = 6000): string {
  let s: string
  try {
    s = JSON.stringify(value)
  } catch {
    s = String(value)
  }
  return s.length > maxChars ? `${s.slice(0, maxChars)}… (truncated)` : s
}

const BROWSER_ONLY =
  'This tool is not available in a background run — it needs the live connection in the app. Continue with the other tools, and mention that the user can ask again with the app open if this data matters.'

export interface CopilotServerExecutorContext {
  db: Db
  userId: string
  runId?: string
  signal?: AbortSignal
  payload: CopilotRunPayload
  /** The screen widget tools act on; switch_screen/create_screen move it. */
  screen: ActiveScreenPick | null
  /** Set when reading the canvas FAILED (as opposed to the account having none). */
  screenError?: string | null
  /**
   * Steps that were still running when the previous attempt of this run died. A
   * resumed model call usually re-issues the same tool, and for create_widget the
   * box (and its build job) already exist — adopt them instead of building twice.
   */
  inFlight: CopilotEvent[]
  onProgress: (toolUseId: string, patch: CopilotToolProgress) => void
  /** Park the run on a human decision (see copilotRunner.waitForConfirm). */
  waitForConfirm: (toolUseId: string, request: CopilotConfirmRequest) => Promise<boolean>
  /** The user's own client (the request's session, RLS scoped) — what the `messages`
   *  tool sends with. Unset once the request is gone (a run the sweep resumed). */
  userDb?: Db
  /** The executor serves a crew lane: its widget builds run without a planned team. */
  solo?: boolean
  /** The tab that sent the turn, for tools that need the live app (the app group and
   *  read_sheet / social_feed / vector_search / link_widgets). Unset for crew lanes,
   *  clients that can't answer browser calls, and before migration 0203 lands. */
  browser?: BrowserCallBroker
  /** The `app` group's server side (layout writes here, views in the tab). */
  appTools?: (name: string, input: Record<string, unknown>, toolUseId: string) => Promise<ToolResult | null>
}

/** Build the executor for one run. */
export function makeCopilotServerExecutor(ctx: CopilotServerExecutorContext): ToolExecutor {
  const { db, userId, payload } = ctx

  /** The account's connection for a venue family, honoring an explicit venueId. */
  async function pickConnection(explicit: string | undefined, family: Set<string>, what: string): Promise<ConnectionMetaDoc> {
    const all = await listConnections(db, userId)
    const candidates = all.filter((c) => (explicit ? c.venueId === explicit : family.has(c.venueId)))
    if (!candidates.length) {
      if (explicit && !family.has(explicit)) {
        throw new Error(`Background runs can use ${what} on: ${[...family].join(', ')} — not '${explicit}'.`)
      }
      throw new Error(`No connected venue for this. Ask the user to connect ${what} (${[...family].join(', ')}) in the Connections panel.`)
    }
    return candidates.find((c) => c.hasCredentials) ?? candidates[0]!
  }

  /** A failed canvas read must not be reported as an empty account. */
  function assertCanvasReadable() {
    if (ctx.screen || !ctx.screenError) return
    throw new Error(
      `The user's canvas could not be read (${ctx.screenError}). This is a Nexow server error, not an empty account: their screens and widgets still exist. Say so plainly, do not tell them to create a workspace or open the app, and suggest reporting it if it persists.`
    )
  }

  async function activeScreen() {
    assertCanvasReadable()
    if (!ctx.screen) throw new Error('No active screen — this account has no workspace yet. Open the app once to create one.')
    const screen = await readScreen(db, userId, ctx.screen.screenId)
    if (!screen) throw new Error('The active screen no longer exists — call list_screens and switch_screen first.')
    return screen
  }

  /** A mid-flight create_widget from the dead attempt with the same prompt. */
  function inFlightWidgetFor(prompt: string): string | null {
    for (const e of ctx.inFlight) {
      if (e.type !== 'tool' || e.name !== 'create_widget' || !e.build?.widgetId) continue
      if (String(e.input?.prompt ?? '').trim() === prompt) return e.build.widgetId
    }
    return null
  }

  return async function executeTool(name, input, toolUseId): Promise<ToolResult> {
    try {
      ctx.signal?.throwIfAborted()
      if (ctx.appTools) {
        const res = await ctx.appTools(name, input, toolUseId)
        if (res) return res
      }
      switch (name) {
        case 'list_connections': {
          const conns = await listConnections(db, userId)
          const lines = conns.map((c) => {
            const server = DB_VENUES.has(c.venueId)
              ? 'query_database'
              : BROKER_VENUES.has(c.venueId)
                ? 'account_snapshot, place_order, close_position'
                : KEYLESS_PROVIDER_IDS.includes(c.venueId)
                  ? 'market_history'
                  : 'browser-only in this run'
            return `- ${c.venueId} (${c.label})${c.hasCredentials ? '' : ' — no credentials stored'}: ${server}`
          })
          return {
            content: (conns.length
              ? `Connected venues:\n${lines.join('\n')}`
              : 'No venues are connected. Tell the user to open the Connections panel to add one.')
              + `\nKeyless market data (no connection needed) via market_history: ${KEYLESS_PROVIDER_IDS.join(', ')}.`,
            meta: { connected: conns.map((c) => ({ id: c.venueId, name: c.label, connected: true })) }
          }
        }

        case 'query_database': {
          const conn = await pickConnection(input.venueId as string | undefined, DB_VENUES, 'a database')
          return await serverQueryDatabase(await openUserConnection(db, userId, conn), input)
        }

        case 'market_history':
          return await serverMarketHistory(input)

        case 'account_snapshot': {
          const conn = await pickConnection(input.venueId as string | undefined, BROKER_VENUES, 'a broker')
          return await serverAccountSnapshot(await openUserConnection(db, userId, conn))
        }

        case 'read_sheet':
        case 'calendar':
        case 'mail':
        case 'whatsapp':
        case 'social_feed':
        case 'vector_search':
        case 'link_widgets':
          // The live connection is in the app: ask the tab that sent the turn.
          if (ctx.browser?.available()) return await ctx.browser.ask(toolUseId, name, input)
          return { content: BROWSER_ONLY, isError: true }

        case 'messages': {
          // Reached only without the app group (whose own `messages` runs in the tab).
          if (!payload.scope.messages) return { content: `Unknown tool: ${name}`, isError: true }
          if (!ctx.userDb) {
            return { content: 'Nexow messages need the app open: this turn continued in the background after the app disconnected. Tell the user to ask again.', isError: true }
          }
          return await runServerMessagesTool(supabaseMessagesDeps(ctx.userDb, userId, ctx.waitForConfirm), input, toolUseId)
        }

        case 'list_widgets': {
          const screen = await activeScreen()
          const pct = (v: number) => `${Math.round(v * 100)}%`
          const widgets = screen.widgets.map((w) => ({
            id: w.id,
            title: w.title,
            geom: w.groupId ? undefined : { fx: w.fx, fy: w.fy, fw: w.fw, fh: w.fh }
          }))
          const line = (w: (typeof widgets)[number]) =>
            w.geom
              ? `- ${w.id}: ${w.title} — at ${pct(w.geom.fx)},${pct(w.geom.fy)} size ${pct(w.geom.fw)}×${pct(w.geom.fh)}`
              : `- ${w.id}: ${w.title}`
          return {
            content: widgets.length
              ? `Widgets on the active screen "${screen.name}" (positions/sizes as % of canvas):\n${widgets.map(line).join('\n')}`
              : `No widgets on the active screen "${screen.name}" yet.`,
            meta: { widgets }
          }
        }

        case 'read_widget': {
          const widgetId = String(input.widgetId ?? '').trim()
          if (!widgetId) throw new Error('read_widget requires a widgetId (from list_widgets)')
          const [record, state, all] = await Promise.all([
            readWidgetDoc(db, userId, widgetId),
            readWidgetState(db, userId, widgetId),
            listAllWidgets(db, userId).catch(() => [])
          ])
          const box = all.find((x) => x.widget.id === widgetId)
          if (record === null) throw new Error(`Widget ${widgetId} was deleted.`)
          if (!record && !box) throw new Error(`No widget with id ${widgetId} — check the ids with list_widgets.`)
          const version = record?.versions.find((v) => v.id === record.activeVersionId) ?? record?.versions.at(-1) ?? null
          return {
            content: formatWidgetReadout({ widgetId, title: box?.widget.title, version, versionCount: record?.versions.length, state, offset: Number(input.offset ?? 0) }),
            meta: { widgetId, state, versionId: version?.id ?? null }
          }
        }

        case 'create_widget': {
          const prompt = String(input.prompt ?? '').trim()
          if (!prompt) throw new Error('create_widget requires a prompt')
          const title = typeof input.title === 'string' ? input.title.trim() || undefined : undefined
          const size = WIDGET_SIZE_PRESETS.includes(input.size as CopilotSizePreset) ? (input.size as CopilotSizePreset) : undefined
          assertCanvasReadable()
          if (!ctx.screen) throw new Error('No active screen to add a widget to — call list_screens / create_screen first.')

          // RESUME: the dead attempt already put this box on the canvas and started its
          // build. Adopt that build rather than creating a twin next to it.
          const adoptId = inFlightWidgetFor(prompt)
          if (adoptId) {
            ctx.onProgress(toolUseId, { build: { widgetId: adoptId, mode: 'create' } })
            const adopted = await adoptInFlightBuild(db, userId, adoptId,ctx.signal)
            return finishCreate(adopted)
          }

          const { widget } = await addWidgetToScreen(db, userId, ctx.screen.screenId, { size, title })
          ctx.onProgress(toolUseId, { build: { widgetId: widget.id, mode: 'create', title: widget.title } })
          const screenId = ctx.screen.screenId
          // Name and build concurrently — the name lands before this returns, the
          // code's first line never waits on it (the browser path's lesson).
          const namePromise = title
            ? Promise.resolve()
            : generateServerTitle(userId, prompt,ctx.signal)
                .then((auto) => {ctx.signal?.throwIfAborted();return auto ? renameWidgetOnScreen(db, userId, screenId, widget.id, auto) : undefined})
                .catch(() => {})
          let built
          try {
            ;[built] = await Promise.all([
              runServerWidgetTurn(db, userId, {
                widgetId: widget.id,
                prompt,
                reasoningLevel: payload.reasoningLevel,
                webSearch: payload.webSearch,
                solo: ctx.solo,
                copilotRunId:ctx.runId,
                signal:ctx.signal
              }),
              namePromise
            ])
          } catch (err) {
            // Nothing persisted at all: tear the empty shell down, as the browser does.
            await removeWidgetFromScreen(db, userId, screenId, widget.id).catch(() => {})
            throw new Error(`Widget generation failed: ${err instanceof Error ? err.message : String(err)}`)
          }
          return finishCreate(built)

          async function finishCreate(created: Awaited<ReturnType<typeof runServerWidgetTurn>>): Promise<ToolResult> {
            if (created.question) {
              const options = (created.options ?? []).filter((o) => o.trim())
              if (options.length) ctx.onProgress(toolUseId, { ask: { question: created.question, options } })
              return {
                content: `Added the widget "${created.title}" (id ${created.id}) on the active screen, but it needs more detail before it can build. It asked: ${created.question}${
                  options.length
                    ? `\nThe user is being shown these answers as buttons: ${options.map((o) => `"${o}"`).join(', ')} — relay the question in one short line and do NOT list the options again.`
                    : ''
                }`,
                meta: created
              }
            }
            let tidy = { moved: 0, skipped: false }
            try {
              const screen = await activeScreen()
              // Dry run on the copy just read; only a screen that would actually move
              // is rewritten (under CAS, re-tidied from the fresh blob).
              if (tidyScreen(structuredClone(screen)).moved) {
                tidy = (await updateScreen(db, userId, screen.id, (s) => tidyScreen(s))).result
              } else {
                tidy = tidyScreen(screen)
              }
            } catch {
              /* layout is a finish, not a precondition */
            }
            const note = tidy.skipped
              ? ' The screen was left exactly as the user arranged it (they moved boxes here by hand) — offer to re-compose it if the new widget looks out of place.'
              : tidy.moved
                ? ` The screen was re-composed (${tidy.moved} box(es) moved) so it fills the canvas with no gaps.`
                : ''
            return {
              content: `Created the widget "${created.title}" (id ${created.id}) on the active screen.${note}`,
              meta: { ...created, layout: tidy }
            }
          }
        }

        case 'arrange_widgets': {
          const raw = Array.isArray(input.layout) ? input.layout : []
          const items = raw
            .map((r) => {
              const o = r as Record<string, unknown>
              const frac = (v: unknown) => {
                const n = Number(v)
                if (!Number.isFinite(n)) return NaN
                return n > 1 ? n / 100 : n
              }
              return { id: String(o.widgetId ?? ''), fx: frac(o.x), fy: frac(o.y), fw: frac(o.w), fh: frac(o.h) }
            })
            .filter((it) => it.id && [it.fx, it.fy, it.fw, it.fh].every(Number.isFinite))
          if (!items.length) throw new Error('arrange_widgets requires a layout array of { widgetId, x, y, w, h }')
          const current = await activeScreen()
          const clamp = (v: number, lo: number, hi: number) => Math.min(Math.max(v, lo), hi)
          const { result: moved } = await updateScreen(db, userId, current.id, (screen) => {
            if (screen.locked) throw new Error(`Screen "${screen.name}" is locked.`)
            let moved = 0
            for (const it of items) {
              const w = screen.widgets.find((x) => x.id === it.id && !x.groupId)
              if (!w) continue
              w.fw = clamp(it.fw, 0.05, 1)
              w.fh = clamp(it.fh, 0.05, 1)
              w.fx = clamp(it.fx, 0, 1 - w.fw)
              w.fy = clamp(it.fy, 0, 1 - w.fh)
              moved++
            }
            if (!moved) throw new Error('No widgets matched — check the ids with list_widgets (group members cannot be arranged).')
            // Re-tile from the intent just written; an explicit arrange composes a
            // hand-arranged screen too.
            tidyScreen(screen, { force: true })
            return moved
          })
          return { content: `Arranged ${moved} widget(s) — the screen was tiled edge to edge from that intent, so there are no gaps or overlaps.`, meta: { moved } }
        }

        case 'refine_widget': {
          const widgetId = String(input.widgetId ?? '').trim()
          const prompt = String(input.prompt ?? '').trim()
          if (!widgetId || !prompt) throw new Error('refine_widget requires widgetId and prompt')
          const all = await listAllWidgets(db, userId)
          const target = all.find((x) => x.widget.id === widgetId)
          if (!target) throw new Error(`No widget with id ${widgetId} — check the ids with list_widgets.`)
          ctx.onProgress(toolUseId, { build: { widgetId, mode: 'refine', title: target.widget.title } })
          const refined = await runServerWidgetTurn(db, userId, {
            widgetId,
            prompt,
            reasoningLevel: payload.reasoningLevel,
            webSearch: payload.webSearch,
            solo: ctx.solo,
            copilotRunId:ctx.runId,
            signal:ctx.signal
          })
          if (refined.question) {
            const options = (refined.options ?? []).filter((o) => o.trim())
            if (options.length) ctx.onProgress(toolUseId, { ask: { question: refined.question, options } })
            return { content: `The widget "${refined.title}" (id ${refined.id}) was not changed yet — the generator asked: ${refined.question}`, meta: refined }
          }
          return { content: `Updated the widget "${refined.title}" (id ${refined.id}) — the new version is live.`, meta: refined }
        }

        case 'list_links': {
          const links = (await listLinks(db, userId)).map((l) => ({
            id: l.id,
            title: l.title,
            sourceWidgetId: l.sourceWidgetId,
            targetWidgetId: l.targetWidgetId,
            bidirectional: l.bidirectional,
            enabled: l.enabled,
            hasCode: !!l.activeVersionId && !!l.versions?.find((v) => v.id === l.activeVersionId)?.code
          }))
          return {
            content: links.length
              ? `Inter-widget wires:\n${links.map((l) => `- ${l.id}: "${l.title}" ${l.sourceWidgetId} ${l.bidirectional ? '<->' : '->'} ${l.targetWidgetId}${l.enabled ? '' : ' (disabled)'}${l.hasCode ? '' : ' (NO CODE — routes nothing)'}`).join('\n')}`
              : 'No wires exist yet.',
            meta: { links }
          }
        }

        case 'list_screens': {
          const tree = await readWorkspaceTree(db, userId)
          const screens = await readScreens(db, userId)
          const wsId = ctx.screen?.workspaceId ?? tree?.workspaces[0]?.id
          const ws = tree?.workspaces.find((w) => w.id === wsId) ?? tree?.workspaces[0]
          const list = (ws?.dashboardIds ?? [])
            .map((id) => screens.get(id))
            .filter((d): d is NonNullable<typeof d> => !!d)
            .map((d) => ({ id: d.id, name: d.name, active: d.id === ctx.screen?.screenId, widgetCount: d.widgets.length }))
          return {
            content: list.length
              ? `Screens in this workspace:\n${list.map((s) => `- ${s.id}: "${s.name}" (${s.widgetCount} widget${s.widgetCount === 1 ? '' : 's'})${s.active ? ' — ACTIVE' : ''}`).join('\n')}`
              : 'This workspace has no screens yet.',
            meta: { screens: list }
          }
        }

        case 'create_screen': {
          const tree = await readWorkspaceTree(db, userId)
          const wsId = ctx.screen?.workspaceId ?? tree?.workspaces[0]?.id
          if (!wsId) throw new Error('This account has no workspace yet — open the app once to create one.')
          const count = tree?.workspaces.find((w) => w.id === wsId)?.dashboardIds.length ?? 0
          const name = typeof input.name === 'string' && input.name.trim() ? input.name.trim() : `Screen ${count + 1}`
          const screen = await createScreen(db, userId, wsId, name)
          ctx.screen = { workspaceId: wsId, screenId: screen.id }
          await rememberActiveScreen(db, userId, ctx.screen).catch(() => {})
          return { content: `Created screen "${screen.name}" (id ${screen.id}) and switched to it. New widgets land here.`, meta: { id: screen.id, name: screen.name } }
        }

        case 'switch_screen': {
          const target = String(input.screen ?? '').trim()
          if (!target) throw new Error('switch_screen requires a screen id or name')
          const tree = await readWorkspaceTree(db, userId)
          const screens = await readScreens(db, userId)
          const needle = target.toLowerCase()
          let found: { workspaceId: string, screen: NonNullable<ReturnType<typeof screens.get>> } | null = null
          for (const ws of tree?.workspaces ?? []) {
            for (const id of ws.dashboardIds) {
              const d = screens.get(id)
              if (d && (d.id === target || d.name.trim().toLowerCase() === needle)) {
                found = { workspaceId: ws.id, screen: d }
                break
              }
            }
            if (found) break
          }
          if (!found) {
            const names = [...screens.values()].map((d) => `"${d.name}"`).join(', ')
            throw new Error(`No screen "${target}". Screens: ${names}.`)
          }
          ctx.screen = { workspaceId: found.workspaceId, screenId: found.screen.id }
          await rememberActiveScreen(db, userId, ctx.screen).catch(() => {})
          return { content: `Switched to screen "${found.screen.name}" (id ${found.screen.id}). New widgets land here.`, meta: { id: found.screen.id, name: found.screen.name } }
        }

        case 'generate_media': {
          const req = generateMediaInput(input)
          const model = req.model ?? payload.mediaModels?.[req.kind] ?? DEFAULT_MODELS[req.kind]
          const media = await generateMedia(userId, mediaRequest({ ...req, model }), requirePlatformAiKey(), ctx.signal)
          const usageId = crypto.randomUUID()
          await writeUserDocs(db, userId, [{
            collection: 'usage',
            docId: usageId,
            data: { id: usageId, time: Date.now(), kind: 'media', mode: 'platform', model, label: req.prompt.slice(0, 200), usage: zeroUsage(), credits: media.credits }
          }]).catch((err) => console.warn('[copilot] media usage doc write failed', err))
          return { content: `Generated (${model}, ${media.credits} credits): ${media.url}`, meta: { url: media.url, model, credits: media.credits } }
        }
        case 'place_order': {
          if (!payload.scope.trading) return { content: 'Trading tools are not enabled for this conversation.', isError: true }
          const conn = await pickConnection(input.venueId as string | undefined, BROKER_VENUES, 'a broker')
          const symbol = String(input.symbol ?? '').trim()
          const side = input.side === 'sell' ? 'sell' : 'buy'
          const magnitude = Math.abs(Number(input.units ?? 0))
          if (!symbol || !magnitude) throw new Error('place_order requires symbol and units')
          if (input.type === 'limit') throw new Error('Background runs place market orders only — a resting limit order needs the app open.')
          const ok = await ctx.waitForConfirm(toolUseId, { kind: 'order', venue: conn.venueId, account: input.account as string | undefined, symbol, side, units: magnitude, type: 'market' })
          if (!ok) return { content: 'Order not placed — the user declined the confirmation.', meta: { declined: true } }
          const result = await placeCloudOrder(await openUserConnection(db, userId, conn), { symbol, units: side === 'sell' ? -magnitude : magnitude })
          return { content: `Order ${result.status}: ${result.units} ${result.instrument}${result.price != null ? ` @ ${result.price}` : ''}${result.reason ? ` (${result.reason})` : ''}.`, meta: { result } }
        }

        case 'close_position': {
          if (!payload.scope.trading) return { content: 'Trading tools are not enabled for this conversation.', isError: true }
          const conn = await pickConnection(input.venueId as string | undefined, BROKER_VENUES, 'a broker')
          const symbol = String(input.symbol ?? '').trim()
          if (!symbol) throw new Error('close_position requires a symbol')
          const side = input.side === 'long' || input.side === 'short' ? input.side : undefined
          const ok = await ctx.waitForConfirm(toolUseId, { kind: 'closePosition', venue: conn.venueId, account: input.account as string | undefined, symbol, side })
          if (!ok) return { content: 'Position not closed — the user declined the confirmation.', meta: { declined: true } }
          const result = await closeCloudPosition(await openUserConnection(db, userId, conn), { symbol, side })
          return { content: `Close ${result.status}: ${result.units} ${result.instrument}${result.reason ? ` (${result.reason})` : ''}.`, meta: { result } }
        }

        default:
          return { content: `Unknown tool: ${name}`, isError: true }
      }
    } catch (e) {
      return { content: `Error: ${e instanceof Error ? e.message : String(e)}`, isError: true }
    }
  }
}

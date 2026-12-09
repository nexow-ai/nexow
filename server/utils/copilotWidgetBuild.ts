// Widget builds driven by a SERVER-side Copilot run (create_widget / refine_widget
// with no browser attached).
//
// The browser's create_widget adds a box to the screen, names it, then runs one
// widget-CHAT turn — which in platform mode is a widget_build_jobs row plus the
// generate route's stream. This module does the same three things from the server:
// the box lands in the replicated screen doc, the title comes from the same
// auto-naming model, and the build IS a widget_build_jobs row executed right here
// through executeBuildJob — the exact runner the widgets:build sweep uses for a
// rescued turn. So the version, the chat thread, the spend event and the
// cross-device "building…" state all come out identical to a build the browser
// started, and if this worker dies mid-build the widgets:build sweep finishes the
// job on its own lease.

import type Anthropic from '@anthropic-ai/sdk'
import type { SupabaseClient } from '@supabase/supabase-js'
import type { Database, Json } from '~/types/database.types'
import type { WidgetChatMessage } from '~/widgets/db'
import { buildChatTurnParts, type GenProvider } from '~/codegen/widgetPrompt'
import { replyWithOptions } from '~/codegen/widgetChatHelpers'
import type { ChatTurn } from '~/codegen/widgetToolLoop'

import { TITLE_MODEL, TITLE_REQUEST_OPTIONS, TITLE_SYSTEM_PROMPT, resolveWidgetTitle } from '~/codegen/titleContract'
import { usageFromMessage, zeroUsage } from '~/codegen/usage'
import { versionFiles } from '~/widgets/files'
import { nextSlotGeometry, presetSlotGeometry, type SizePreset } from '~/utils/dashboard/layout'
import { autoLayout, type LayoutBox, type LayoutStyle } from '~/utils/dashboard/autoLayout'
import type { CopilotReasoningLevel } from '~/copilot/copilotContract'
import { listServerDocs } from './connectionDocs'
import { BUILD_LEASE_MS, executeBuildJob, readWidgetDoc, type WidgetBuildPayload } from './widgetBuildJobs'
import { recordUserTurn } from '../widgetBuild/persist'
import { pgSafe } from '~/sync/pgSafe'
import { estimateTokens, openCreditGateForUser } from './billing/credits'
import { createWidgetHead, listAllWidgets, listConnections, readScreen, updateScreen, type ConnectionMetaDoc, type Dashboard, type Widget } from './copilotUserData'
import { copilotBuildParentCancelled } from './copilotBuildCancellation'
import { markJobCancelled } from '../widgetBuild/jobs'
import { platformAiKey, platformClient } from './platformAi'
import { resolveNexowModel } from '~/ai/models'

type Db = SupabaseClient<Database>

/** The canvas a server has to assume. A build never sees a viewport, so slots are
 *  computed against a common laptop canvas; every open device re-tiles for its own. */
const SERVER_BOUNDS = { w: 1440, h: 860 }

/** How long a follow-up poll waits for a build another worker is finishing. */
const ADOPT_POLL_MS = 3_000
const ADOPT_MAX_WAIT_MS = 6 * 60_000

export interface ServerBuildOutcome {
  id: string
  title: string
  /** Set when the widget agent asked instead of building. */
  question?: string
  options?: string[]
  versionId?: string | null
}

function anthropicKey(): string {
  const apiKey = platformAiKey()
  if (!apiKey) throw new Error('AI platform key not configured (set NUXT_OPENROUTER_API_KEY)')
  return apiKey
}

/** Auto-name a widget from its prompt — the /api/widgets/title service, server-side. */
export async function generateServerTitle(userId: string, prompt: string, signal?:AbortSignal): Promise<string> {
  signal?.throwIfAborted()
  const gate = await openCreditGateForUser(userId, {
    model: TITLE_MODEL,
    maxTokens: 32,
    inputCap: estimateTokens(prompt.length + TITLE_SYSTEM_PROMPT.length),
    rounds: 1,
    kind: 'title',
    route: 'task:copilot:run'
  })
  const client = platformClient(anthropicKey())
  try {
    const message = await client.messages.create({
      model: TITLE_MODEL,
      max_tokens: gate.cappedMaxTokens,
      ...TITLE_REQUEST_OPTIONS,
      system: TITLE_SYSTEM_PROMPT,
      messages: [{ role: 'user', content: prompt.slice(0, 4000) }]
    },{signal})
    await gate.finish({ usage: usageFromMessage(message) ?? zeroUsage(), label: prompt.slice(0, 200) })
    const text = message.content
      .filter((b): b is Anthropic.TextBlock => b.type === 'text')
      .map((b) => b.text)
      .join('')
    return resolveWidgetTitle(text, prompt)
  } catch (err) {
    await gate.finish({ usage: zeroUsage() })
    throw err
  }
}

/** Provider cards for the widget prompt, from the account's connection docs. */
export function genProvidersFrom(connections: ConnectionMetaDoc[]): GenProvider[] {
  const seen = new Set<string>()
  const out: GenProvider[] = []
  for (const c of connections) {
    if (seen.has(c.venueId)) continue
    seen.add(c.venueId)
    out.push({ id: c.venueId, name: c.label || c.venueId, connected: true, credentialed: c.hasCredentials })
  }
  return out
}

/** The venue-doc index for the connected venues: `<venue>/<file>` paths grouped by venue. */
export async function serverDocIndex(venueIds: string[]): Promise<{ id: string, name: string, paths: string[] }[]> {
  const wanted = new Set(venueIds)
  let paths: string[] = []
  try {
    paths = await listServerDocs()
  } catch {
    return []
  }
  const byVenue = new Map<string, string[]>()
  for (const p of paths) {
    const venue = p.split('/')[0] ?? ''
    if (!venue || !wanted.has(venue)) continue
    const list = byVenue.get(venue) ?? []
    list.push(p)
    byVenue.set(venue, list)
  }
  return [...byVenue.entries()].map(([id, ps]) => ({ id, name: id, paths: ps }))
}

function defaultWidgetTitle(d: Dashboard): string {
  let max = 0
  for (const w of d.widgets) {
    const m = /^Widget (\d+)$/.exec(w.title.trim())
    if (m) max = Math.max(max, Number(m[1]))
  }
  return `Widget ${max + 1}`
}

function occupancy(d: Dashboard) {
  return [
    ...d.widgets.filter((w) => !w.groupId).map((w) => ({ fx: w.fx, fy: w.fy, fw: w.fw, fh: w.fh })),
    ...(d.groups ?? []).map((g) => ({ fx: g.fx, fy: g.fy, fw: g.fw, fh: g.fh }))
  ]
}

/**
 * Re-tile a screen edge to edge (useDashboards.applyAutoLayout for a server).
 * Mutates `d`; returns how many boxes moved. Refuses a hand-arranged screen unless
 * forced — the same rule the browser's tidyLayout follows.
 */
export function tidyScreen(d: Dashboard, opts: { force?: boolean, style?: LayoutStyle } = {}): { moved: number, skipped: boolean } {
  if (d.locked) return { moved: 0, skipped: false }
  if (d.handArranged && !opts.force) return { moved: 0, skipped: true }
  const free = d.widgets.filter((w) => !w.groupId)
  const groups = d.groups ?? []
  const board = d.boardElements ?? []
  const boxes: LayoutBox[] = [
    ...free.map((w) => ({ id: w.id, fx: w.fx, fy: w.fy, fw: w.fw, fh: w.fh, locked: w.locked || w.tiled, hidden: w.hidden })),
    ...groups.map((g) => ({ id: g.id, fx: g.fx, fy: g.fy, fw: g.fw, fh: g.fh, locked: g.locked })),
    ...board.map((e) => ({ id: e.id, fx: e.fx, fy: e.fy, fw: e.fw, fh: e.fh, locked: e.locked }))
  ]
  if (!boxes.length) return { moved: 0, skipped: false }
  const placed = autoLayout(boxes, SERVER_BOUNDS, opts.style ?? 'auto')
  const byId = new Map<string, { fx: number, fy: number, fw: number, fh: number }>()
  for (const w of free) byId.set(w.id, w)
  for (const g of groups) byId.set(g.id, g)
  for (const e of board) byId.set(e.id, e)
  let moved = 0
  for (const p of placed) {
    const t = byId.get(p.id)
    if (!t) continue
    if (Math.abs(t.fx - p.fx) < 1e-4 && Math.abs(t.fy - p.fy) < 1e-4 && Math.abs(t.fw - p.fw) < 1e-4 && Math.abs(t.fh - p.fh) < 1e-4) continue
    t.fx = p.fx
    t.fy = p.fy
    t.fw = p.fw
    t.fh = p.fh
    moved++
  }
  if (moved) d.handArranged = false
  return { moved, skipped: false }
}

/** Add an empty widget box to a screen doc (useDashboards.addWidget for a server). */
export async function addWidgetToScreen(
  db: Db,
  userId: string,
  screenId: string,
  opts: { size?: SizePreset, title?: string }
): Promise<{ screen: Dashboard, widget: Widget }> {
  const id = crypto.randomUUID()
  const { screen, result: widget } = await updateScreen(db, userId, screenId, (screen) => {
    if (screen.locked) throw new Error(`Screen "${screen.name}" is locked — unlock it or switch to another screen.`)
    const geom = opts.size
      ? presetSlotGeometry(occupancy(screen), SERVER_BOUNDS, opts.size)
      : nextSlotGeometry(occupancy(screen), SERVER_BOUNDS)
    const widget: Widget = { id, title: opts.title?.trim() || defaultWidgetTitle(screen), ...geom }
    screen.widgets = [...screen.widgets.filter((w) => w.id !== id), widget]
    // Compose the screen around the new box now, so the widget is WRITTEN at the size it
    // keeps — the same "boxes glide apart while the code streams in" the browser does.
    tidyScreen(screen)
    return widget
  })
  await createWidgetHead(db, userId, widget.id)
  return { screen, widget }
}

export async function renameWidgetOnScreen(db: Db, userId: string, screenId: string, widgetId: string, title: string): Promise<void> {
  if (!(await readScreen(db, userId, screenId))?.widgets.some((x) => x.id === widgetId)) return
  await updateScreen(db, userId, screenId, (screen) => {
    const w = screen.widgets.find((x) => x.id === widgetId)
    if (w) w.title = title
  })
}

export async function removeWidgetFromScreen(db: Db, userId: string, screenId: string, widgetId: string): Promise<void> {
  if (!(await readScreen(db, userId, screenId))?.widgets.some((x) => x.id === widgetId)) return
  await updateScreen(db, userId, screenId, (screen) => {
    screen.widgets = screen.widgets.filter((w) => w.id !== widgetId)
  })
}

function asPriorTurn(m: WidgetChatMessage): ChatTurn {
  return (m as { summary?: unknown }).summary
    ? { role: 'user', content: `<conversation_summary>\n${m.content}\n</conversation_summary>` }
    : { role: m.role, content: replyWithOptions(m) }
}

export interface ServerWidgetTurnInput {
  widgetId: string
  prompt: string
  model?: string
  reasoningLevel: CopilotReasoningLevel
  webSearch: boolean
  /** A crew lane's build: runs without the builder's planned team (WidgetBuildPayload.solo). */
  solo?: boolean
  copilotRunId?: string
  signal?: AbortSignal
  /** Fires the moment the job row exists so the run's checkpoint can record it. */
  onJob?: (jobId: string) => void
}

/**
 * Run ONE widget-chat turn for `widgetId` on the server and return what it produced.
 * Mirrors useWidgetChat.send's request assembly (stable context block first, prior
 * turns, the current turn built by buildChatTurnParts) then hands the job to
 * executeBuildJob — the rescue runner — so the persisted result has the exact shape
 * a browser build writes.
 */
export async function runServerWidgetTurn(db: Db, userId: string, input: ServerWidgetTurnInput): Promise<ServerBuildOutcome> {
  input.signal?.throwIfAborted()
  const { payload, turnId } = await serverTurnPayload(db, userId, input)
  input.signal?.throwIfAborted()
  if(await copilotBuildParentCancelled(db,userId,input.copilotRunId)) throw new Error('Copilot operation cancelled')

  // The job row FIRST, 'running' on our own lease: every open device shows the box
  // "building…" through useWidgetBuildJobs, and if this worker dies the widgets:build
  // sweep finishes the turn — nothing about the build depends on this run surviving.
  const { data: job, error } = await db
    .from('widget_build_jobs')
    .insert({
      user_id: userId,
      widget_id: input.widgetId,
      status: 'running',
      payload: pgSafe(payload) as unknown as Json,
      turn_id: turnId,
      lease_until: new Date(Date.now() + BUILD_LEASE_MS).toISOString()
    })
    .select('*')
    .single()
  if (error || !job) throw new Error(`could not record the widget build: ${error?.message ?? 'no row'}`)
  input.onJob?.(job.id)
  await recordUserTurn(db, { userId, widgetId: input.widgetId, text: input.prompt.trim(), turnId, ...(input.copilotRunId ? { via: 'copilot' as const } : {}) })
  if(await copilotBuildParentCancelled(db,userId,input.copilotRunId)) {
    await markJobCancelled(db,job.id)
    throw new Error('Copilot operation cancelled')
  }
  const outcome = await executeBuildJob(db, job,{signal:input.signal})
  // A big build hands over to further slices (the widgets:build sweep, or the user's tab)
  // and finishes on its own — the same answer adoptInFlightBuild gives past its wait.
  if (outcome.status === 'continued') {
    throw new Error('The widget is still building in the background (a large build, continuing in parts) — it will appear when done.')
  }
  if (outcome.status === 'stopped') throw new Error(`Widget build stopped: ${outcome.reason}`)
  return await readBuildOutcome(db, userId, input.widgetId, turnId)
}

/**
 * Record ONE widget-chat turn as a QUEUED build job and return at once.
 *
 * For a caller that cannot hold a request open for minutes (the MCP endpoint answers
 * within one Worker request). The row is the same one runServerWidgetTurn writes,
 * only 'queued' instead of running here: the widgets:build sweep — or any open tab of
 * the account, through useWidgetBuildJobs — claims it and runs it through
 * executeBuildJob, credit gate included. `db` reads the account's docs (the caller's
 * own client is fine); `jobDb` writes the job row, which only the service role may.
 */
export async function queueServerWidgetTurn(
  db: Db,
  jobDb: Db,
  userId: string,
  input: Omit<ServerWidgetTurnInput, 'onJob'>
): Promise<{ jobId: string, turnId: string }> {
  input.signal?.throwIfAborted()
  const { payload, turnId } = await serverTurnPayload(db, userId, input)
  input.signal?.throwIfAborted()
  if(await copilotBuildParentCancelled(jobDb,userId,input.copilotRunId)) throw new Error('Copilot operation cancelled')
  const { data, error } = await jobDb
    .from('widget_build_jobs')
    .insert({
      user_id: userId,
      widget_id: input.widgetId,
      status: 'queued',
      payload: pgSafe(payload) as unknown as Json,
      turn_id: turnId
    })
    .select('id')
    .single()
  if (error || !data) throw new Error(`could not queue the widget build: ${error?.message ?? 'no row'}`)
  await recordUserTurn(db, { userId, widgetId: input.widgetId, text: input.prompt.trim(), turnId, ...(input.copilotRunId ? { via: 'copilot' as const } : {}) })
  if(await copilotBuildParentCancelled(jobDb,userId,input.copilotRunId)) {
    await markJobCancelled(jobDb,data.id)
    throw new Error('Copilot operation cancelled')
  }
  return { jobId: data.id, turnId }
}

/** The build payload of one widget-chat turn, assembled as useWidgetChat.send does. */
async function serverTurnPayload(
  db: Db,
  userId: string,
  input: Omit<ServerWidgetTurnInput, 'onJob'>
): Promise<{ payload: WidgetBuildPayload, turnId: string }> {
  const text = input.prompt.trim()
  if (!text) throw new Error('A widget prompt is required')
  const record = await readWidgetDoc(db, userId, input.widgetId)
  if (record === null) throw new Error('This widget was deleted')

  const connections = await listConnections(db, userId)
  const providers = genProvidersFrom(connections)
  const docIndex = await serverDocIndex(providers.map((p) => p.id))
  const active = record ? (record.versions.find((v) => v.id === record.activeVersionId) ?? record.versions.at(-1) ?? null) : null
  const files = active ? versionFiles(active) : undefined
  const hasCode = !!files?.some((f) => f.code.trim())

  const { stable, volatile } = buildChatTurnParts({
    text,
    previousFiles: hasCode ? files : undefined,
    providers,
    docIndex
  })
  const priorTurns: ChatTurn[] = (record?.chat ?? []).filter((m) => m.content?.trim()).map(asPriorTurn)
  const messages: ChatTurn[] = [
    { role: 'user', content: [{ type: 'text', text: stable, cache_control: { type: 'ephemeral' } }] },
    ...priorTurns,
    { role: 'user', content: volatile }
  ]
  const turnId = crypto.randomUUID()
  const payload: WidgetBuildPayload = {
    messages,
    docIndex,
    fast: input.reasoningLevel === 'fast',
    deep: input.reasoningLevel === 'deep',
    webSearch: input.webSearch,
    model: resolveNexowModel(input.model),
    label: text.slice(0, 200),
    userText: text,
    turnId,
    ...(input.copilotRunId ? {copilotRunId:input.copilotRunId} : {}),
    ...(input.solo ? { solo: true } : {})
  }
  return { payload, turnId }
}

/** What a finished (or asked-back) turn left in the widget's thread. */
async function readBuildOutcome(db: Db, userId: string, widgetId: string, turnId: string | null): Promise<ServerBuildOutcome> {
  const record = await readWidgetDoc(db, userId, widgetId)
  if (!record) throw new Error('the widget record vanished during the build')
  const chat = record.chat ?? []
  const reply = turnId
    ? [...chat].reverse().find((m) => m.role === 'assistant' && m.turnId === turnId)
    : [...chat].reverse().find((m) => m.role === 'assistant')
  const title = await widgetTitle(db, userId, widgetId)
  if (reply?.builtVersion && reply.versionId) return { id: widgetId, title, versionId: reply.versionId }
  if (reply?.content?.trim()) {
    return { id: widgetId, title, question: reply.content.trim(), options: reply.options?.filter((o) => o.trim()) }
  }
  throw new Error('the widget build produced nothing')
}

async function widgetTitle(db: Db, userId: string, widgetId: string): Promise<string> {
  const all = await listAllWidgets(db, userId).catch(() => [])
  return all.find((x) => x.widget.id === widgetId)?.widget.title ?? 'Widget'
}

/**
 * A resumed run found a create_widget that was mid-flight when the previous attempt
 * died: the box exists and its build job is (or was) running. Wait for that job to
 * settle and hand back its result instead of building a second widget.
 */
export async function adoptInFlightBuild(db: Db, userId: string, widgetId: string,signal?:AbortSignal): Promise<ServerBuildOutcome> {
  const deadline = Date.now() + ADOPT_MAX_WAIT_MS
  for (;;) {
    signal?.throwIfAborted()
    const { data } = await db
      .from('widget_build_jobs')
      .select('id, status, turn_id, error')
      .eq('user_id', userId)
      .eq('widget_id', widgetId)
      .order('created_at', { ascending: false })
      .limit(1)
    const job = data?.[0]
    signal?.throwIfAborted()
    if (!job) throw new Error('No build found for that widget')
    if (job.status === 'done') return await readBuildOutcome(db, userId, widgetId, job.turn_id)
    if (job.status === 'error' || job.status === 'cancelled') {
      throw new Error(job.error ? `Widget build failed: ${job.error}` : 'Widget build failed')
    }
    if (Date.now() > deadline) throw new Error('The widget is still building in the background — it will appear when done.')
    await new Promise((r) => setTimeout(r, ADOPT_POLL_MS))
  }
}

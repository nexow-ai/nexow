// Client wrapper around widget codegen. Routes through the shared transport
// (useAnthropicStream), which talks either to the Nitro proxy (platform mode) or
// straight to Anthropic with the user's own key (private mode).

import { registerLaneStops, widgetLaneScope } from '~/crew/crewStops'
import type { WidgetApiSpec } from '~/widgets/apiSpec'
import type { Ref } from 'vue'
import {
  WIDGET_CONTRACT_PROMPT,
  WIDGET_CHAT_SYSTEM,
  buildSimpleWebEmbedCode,
  buildGenerationPrompt,
  buildRepairPrompt,
  buildVerifierLint,
  lintWidgetCode,
  simpleWebEmbedRequest,
  type GenProvider
} from '~/codegen/widgetPrompt'
import { CHAT_MAX_ROUNDS, widgetGenerationTools, widgetMessagesApi, widgetPrewarmRequest, widgetRequestBase, WIDGET_CHAT_TOOLS, WEB_SEARCH_TOOL, type ChatTurn, type LoopCheckpoint } from '~/codegen/widgetToolLoop'
import {
  formatProbeFailure,
  formatProbeResult,
  probeHostLabel,
  probeRequestFrom,
  type ProbeHttpResponse,
  unprobedHttpUrls,
  unprobedTreeWarning,
  writeWidgetToolResult
} from '~/codegen/probe'
import { CODEGEN_MAX_TOKENS, buildTurnEffort, turnModel } from '~/codegen/config'
import { isGreenfieldTree } from '~/codegen/turnPlanner'
import type { TeamMode } from '~/codegen/teamMode'
import { toolInputLabel, venueFromDocPath } from '~/codegen/activity'
import { BuildContinuesError } from '~/codegen/credits'
import { addUsage, usageFromMessage, type TokenUsage } from '~/codegen/usage'
import type { WidgetChatAction } from '~/widgets/db'
import { createTurnRecorder, settledSeed, type ToolCallContext, type ToolExecution, type WidgetTurnEvent } from '~/codegen/turnEvents'
import { continueNote } from '~/codegen/resumeNote'
import { clearLocalBuildResume, saveLocalBuildResume, type LocalBuildResume } from '~/widgets/buildResume'
import { loadDoc } from '~/connections/connectionDocs'
import { loadPublicApiDirectory } from '~/connections/publicApiDirectory'
import { formatApiSearchResults, searchPublicApis } from '~/codegen/publicApiSearch'
import { streamCompletion, generateTitle, generateNameAndIcon } from '~/composables/codegen/useAnthropicStream'
import { AI_STREAM_BUILD_STALL_MS } from '~/codegen/streamWatchdog'
import { createBrowserAnthropic, useApiKey } from '~/composables/codegen/useApiKey'
import { useBuilderProvider } from '~/composables/codegen/useBuilderProvider'
import { settleAiMode } from '~/composables/codegen/useAiProviderPrompt'
import {
  useWidgetGeneration,
  beginWidgetAbort,
  endWidgetAbort,
  abortWidgetGeneration
} from '~/composables/codegen/useWidgetGeneration'

/** Doc bodies fed back to the model are capped so one reference can't blow the
 *  context; the brief already covers the overview, this is the precise detail. */
const MAX_DOC_CHARS = 16000
/** How long a BYOK (in-browser) build may keep starting subagents. No worker clock applies
 *  in the tab; this only stops a runaway from spawning agents forever. */
const BYOK_AGENT_WINDOW_MS = 60 * 60_000

export interface GenerateInput {
  prompt: string
  previousCode?: string
  history?: { prompt: string }[]
  providers?: GenProvider[]
  /** Deep reference docs the model may pull via get_venue_doc, per venue. */
  docIndex?: { id: string; name: string; paths: string[] }[]
}

export interface GenerateResult {
  code: string
  /** Total tokens the generation spent (all turns + repair pass), or null when
   *  no transport path reported usage. */
  usage: TokenUsage | null
}

/** Client-side executor for get_venue_doc: reads the requested reference from the
 *  client docs glob (private mode — nothing leaves the browser). Only paths in the
 *  injected index are served; anything else is reported back so the model retries. */
function makeDocExecutor(docIndex?: GenerateInput['docIndex']) {
  const allowed = new Set((docIndex ?? []).flatMap((d) => d.paths))
  return async (name: string, input: Record<string, unknown>): Promise<string> => {
    if (name === 'probe_url') return executeProbe(input)
    if (name === 'search_public_apis') return executeApiSearch(input)
    if (name !== 'get_venue_doc') return `Unknown tool: ${name}`
    const path = String(input?.path ?? '')
    if (!allowed.has(path)) {
      return `Document '${path}' is not available. Choose one of: ${[...allowed].join(', ') || '(none)'}`
    }
    const text = await loadDoc(path)
    if (text == null) return `Document '${path}' not found.`
    return text.length > MAX_DOC_CHARS ? `${text.slice(0, MAX_DOC_CHARS)}\n…(truncated)` : text
  }
}

/** Client-side executor for search_public_apis: the directory JSON is already lazy
 *  and memoized in the browser (loadPublicApiDirectory), so private mode answers this
 *  entirely locally — nothing about what the user is building leaves the device. */
async function executeApiSearch(input: Record<string, unknown>): Promise<string> {
  const query = String(input?.query ?? '')
  const { apis } = await loadPublicApiDirectory()
  return formatApiSearchResults(query, searchPublicApis(apis, query))
}

/** Client-side executor for probe_url (private/BYOK mode): verify a public endpoint
 *  through the SAME server proxy the widget's ctx.data.http() will use at runtime.
 *  The proxy attaches no credentials and enforces its own SSRF rules, so this is
 *  safe to run for model-chosen URLs; our own refusals (blocked host, timeout)
 *  arrive as thrown $fetch errors and are reported back as a probe verdict. */
async function executeProbe(input: Record<string, unknown>): Promise<string> {
  try {
    const res = await $fetch<ProbeHttpResponse>('/api/connections/http', {
      method: 'POST',
      body: probeRequestFrom(input)
    })
    return formatProbeResult(res)
  } catch (err) {
    return formatProbeFailure(err)
  }
}

// sanitizeCode moved to ~/codegen/sanitize (Nuxt-free) so the widgets:build sweep
// can strip model artifacts identically; re-exported here for existing importers.
export { sanitizeCode } from '~/codegen/sanitize'
import { ENTRY_PATH, entryCode, scannableCode, versionFiles, type WidgetFile } from '~/widgets/files'
import { createRepoDraft, isRepoTool } from '~/codegen/repoDraft'
import { sanitizeCode } from '~/codegen/sanitize'
import { widgetCollabId } from '~/sync/collabRouting'
import { answerBrowserTool, runWidgetConsole } from '~/composables/widgets/useWidgetConsole'

/**
 * Announce a browser-run (BYOK) build so the account's OTHER devices can see it.
 *
 * Durability and cross-device awareness were built entirely into the server proxy, which a
 * private-mode turn never reaches — so `useWidgetBuildState()` stayed empty everywhere and a
 * peer showed a FALSE "interrupted — Retry" card while the build was healthily running
 * (tapping it started a second, separately-paid turn). This marker is presence only: the
 * server has no key to re-run the turn, so the sweep never claims it and only reaps it if
 * the browser goes away (see migration 0064).
 *
 * Best-effort throughout — losing visibility must never break the build the user is watching.
 */
async function announceByokBuild(widgetId: string, turnId: string): Promise<void> {
  try {
    const supabase = useSupabaseClient<import('~/types/database.types').Database>()
    await supabase.rpc('start_byok_widget_build', { p_widget_id: widgetId, p_turn_id: turnId })
  } catch {
    /* presence is a nicety; the local build proceeds regardless */
  }
}

/** Settle a BYOK marker once the turn finishes here (ack) or is cancelled. */
async function settleByokBuild(turnId: string, cancelled: boolean): Promise<void> {
  try {
    const supabase = useSupabaseClient<import('~/types/database.types').Database>()
    await supabase.rpc(cancelled ? 'cancel_widget_build' : 'ack_widget_build', { p_turn_id: turnId })
  } catch {
    /* an unsettled marker expires on its lease and is reaped */
  }
}

/** When Stop's cancel is sent a second time — after the stream's disconnect handler has
 *  had its say (see cancelPlatformBuild). */
export const CANCEL_FOLLOW_UP_MS = 2500

/**
 * Mark a platform build turn cancelled ON PURPOSE (Stop), so neither the route's disconnect
 * handler nor a slice hand-over carries it on.
 *
 * Sent twice. The disconnect that the local abort causes reaches the server as its own
 * event, racing this one: if the cancel lands second, the turn has already been handed over
 * (parked for its next slice, or requeued) — and a parked row is fair game for the next
 * claim. The second send finds that row still 'queued'/'running' and ends it, so Stop never
 * depends on winning a race it cannot see. Idempotent: a cancelled or settled row is left
 * as it is.
 *
 * Straight to the RPC from the browser (it is security definer and scoped to auth.uid(), the
 * same call a BYOK Stop makes) rather than through /api/widgets/cancel: the route is one more
 * hop — a cold compile in dev, a cookie session to decode — for the request that has to
 * arrive first. The route stays as the fallback for when the browser client cannot make it.
 */
async function cancelPlatformBuild(turnId: string): Promise<void> {
  // Taken now, synchronously: after the first await there is no Nuxt context to look it up.
  let supabase: ReturnType<typeof useSupabaseClient<import('~/types/database.types').Database>> | null = null
  try {
    supabase = useSupabaseClient<import('~/types/database.types').Database>()
  } catch {
    supabase = null
  }
  const once = async (): Promise<void> => {
    if (supabase) {
      try {
        const { error } = await supabase.rpc('cancel_widget_build', { p_turn_id: turnId })
        if (!error) return
      } catch {
        /* fall through to the route */
      }
    }
    try {
      await $fetch<unknown>('/api/widgets/cancel', { method: 'POST', body: { turnId } })
    } catch {
      // Best-effort. Worst case the turn finishes on the server, and persistBuildResult's
      // turn-id idempotency stops it duplicating anything.
    }
  }
  await once()
  await new Promise((resolve) => setTimeout(resolve, CANCEL_FOLLOW_UP_MS))
  await once()
}

export function useWidgetAI(widgetId: string) {
  const { model, mode, apiKey } = useApiKey()
  // Streaming state is shared (keyed by widget id) so it survives the prompt
  // panel unmounting when the user toggles to the running-widget view mid-run.
  const { generating, streamedCode, streamPath, error, phase, thinking, docReads, searches, probes, agents, startedAt, events, outputChars } = useWidgetGeneration(widgetId)

  /** Mark done the entry this onToolEnd matches. Tool calls run CONCURRENTLY inside
   *  a round (and the verifier probes alongside the model's own), so "the most
   *  recent unfinished" no longer pairs a start with its end — match by label
   *  first, then fall back to the oldest unfinished entry. */
  function markDone<T extends { done: boolean }>(list: Ref<T[]>, matches: (item: T) => boolean): void {
    const arr = list.value.slice()
    let i = arr.findIndex((item) => !item.done && matches(item))
    if (i < 0) i = arr.findIndex((item) => !item.done)
    if (i < 0) return
    arr[i] = { ...arr[i]!, done: true }
    list.value = arr
  }

  /** Upsert an agent's lane (one row per agent id, latest state wins). */
  function applyAgent(ev: { id: string; state: 'working' | 'done' | 'failed'; count?: number; issues?: number; role?: string; title?: string; tokens?: number; ms?: number; summary?: string }): void {
    const arr = agents.value.slice()
    const i = arr.findIndex((a) => a.id === ev.id)
    const prev = i >= 0 ? arr[i]! : undefined
    const lane = { ...prev, id: ev.id, state: ev.state, count: ev.count ?? prev?.count, issues: ev.issues ?? prev?.issues, role: ev.role ?? prev?.role, title: ev.title ?? prev?.title, tokens: ev.tokens ?? prev?.tokens, ms: ev.ms ?? prev?.ms, summary: ev.summary ?? prev?.summary }
    if (i >= 0) arr[i] = lane
    else arr.push(lane)
    agents.value = arr
  }

  // One generation turn over the shared transport (same path for the initial pass
  // and the repair pass; works in both platform and private/BYOK mode). The activity
  // callbacks feed the live "what it's doing" feed (thinking / reading docs / writing).
  function streamOnce(
    input: GenerateInput,
    signal: AbortSignal | undefined,
    onUsage: (u: TokenUsage) => void
  ): Promise<string> {
    // Doc retrieval is exposed only when there are docs to retrieve; probe_url is
    // ALWAYS exposed so even a no-docs generation can verify its endpoints. In
    // private mode the executor runs in-browser; in platform mode the server runs
    // the loop and ignores the executor (it executes tools server-side).
    const hasDocs = !!input.docIndex?.some((d) => d.paths.length)
    return streamCompletion({
      model: model.value,
      maxTokens: CODEGEN_MAX_TOKENS,
      thinking: true,
      system: WIDGET_CONTRACT_PROMPT,
      userContent: buildGenerationPrompt(input),
      endpoint: '/api/widgets/generate',
      // The build route runs to WIDGET_BUILD_TIMEOUT_MS, so the browser's silence
      // deadline has to outlast it — otherwise the guard meant to catch dead
      // connections starts aborting healthy long builds instead.
      stallMs: AI_STREAM_BUILD_STALL_MS,
      // widgetId files the spend under this widget in its Stats tab.
      body: { ...input, widgetId },
      tools: widgetGenerationTools(hasDocs),
      executeTool: makeDocExecutor(input.docIndex),
      signal,
      onText: (full) => { streamedCode.value = full },
      onThinking: (delta) => { thinking.value += delta },
      onPhase: (p) => { phase.value = p },
      onToolStart: ({ name, input: toolInput }) => {
        phase.value = 'reading-docs'
        // Platform mode replays tool activity with the label in `path` whatever the
        // tool was (see useAnthropicStream); BYOK passes the real input through.
        const label = toolInputLabel(toolInput)
        if (name === 'probe_url') {
          probes.value = [...probes.value, { host: probeHostLabel(label), done: false }]
        } else {
          // search_public_apis lands here too: one-shot has no persisted action list,
          // so the directory query rides the doc-read lane rather than nothing at all.
          docReads.value = [...docReads.value, { path: label, done: false }]
        }
      },
      onToolEnd: ({ name, input: toolInput }) => {
        const label = toolInputLabel(toolInput)
        if (name === 'probe_url') {
          const host = probeHostLabel(label)
          markDone(probes, (p) => p.host === host)
          return
        }
        markDone(docReads, (d) => d.path === label)
      },
      onUsage
    })
  }

  /** Generate widget code; streams into `streamedCode` and resolves with the final
   *  source plus the total token spend. After the first pass, a static check
   *  (lintWidgetCode) verifies the code targets real providers; if not, ONE repair
   *  turn corrects it. A clean widget — the common case — skips the repair, so it
   *  costs nothing extra. The repair pass's tokens count toward the same total:
   *  they were spent producing this version. */
  async function generate(input: GenerateInput): Promise<GenerateResult> {
    const simpleEmbed = simpleWebEmbedRequest(input.prompt)
    if (simpleEmbed && (!input.previousCode || simpleEmbed.force)) {
      const code = buildSimpleWebEmbedCode(simpleEmbed)
      generating.value = false
      streamedCode.value = code
      error.value = null
      phase.value = 'done'
      return { code, usage: null }
    }

    const controller = beginWidgetAbort(widgetId)
    generating.value = true
    streamedCode.value = ''
    streamPath.value = ''
    error.value = null
    // Reset the activity feed for this run so stale thinking/doc chips don't linger.
    phase.value = 'thinking'
    thinking.value = ''
    docReads.value = []
    probes.value = []
    agents.value = []
    let usage: TokenUsage | null = null
    const trackUsage = (u: TokenUsage) => { usage = usage ? addUsage(usage, u) : u }
    try {
      let code = sanitizeCode(await streamOnce(input, controller.signal, trackUsage))
      streamedCode.value = code

      const issues = lintWidgetCode(code, input.providers)
      if (issues.length) {
        phase.value = 'repairing'
        try {
          const repaired = sanitizeCode(
            await streamOnce(
              { ...input, previousCode: code, prompt: buildRepairPrompt(input.prompt, issues) },
              controller.signal,
              trackUsage
            )
          )
          // Accept the repair only if it actually reduced the problems; otherwise
          // the first attempt is no worse, so keep it.
          if (repaired && lintWidgetCode(repaired, input.providers).length < issues.length) code = repaired
        } catch (err) {
          // Repair pass failed (e.g. network) — the first attempt is still usable,
          // but don't swallow the reason entirely.
          console.warn('[nexow] widget repair pass failed; keeping the first attempt', err)
        }
        streamedCode.value = code
      }
      phase.value = 'done'
      return { code, usage }
    } catch (e) {
      // A user/removal cancel isn't an error: leave error null so the caller
      // (useWidgetVersions) just no-ops and no version is written.
      if (controller.signal.aborted) throw e
      error.value = e instanceof Error ? e.message : String(e)
      phase.value = 'error'
      throw e
    } finally {
      generating.value = false
      endWidgetAbort(widgetId, controller)
    }
  }

  /** One conversational turn of the widget creator. Streams the assistant's prose
   *  reply (onText) and, if the model called write_widget, returns the captured
   *  module source. Reuses the shared activity feed (thinking / reading docs) so the
   *  chat bubble shows what the model is doing. Works in both modes: private runs the
   *  tool loop in-browser (executeTool captures the code); platform runs it on the
   *  server and streams the code back as a `widget` activity record (onWidgetCode).
   *  A build turn returns `code`; a pure question/answer turn returns code: null. */
  async function chat(input: {
    /** Prior turns as plain text + the current user turn already built with context
     *  (a content-block list when the user attached images / PDFs / notes). */
    apiMessages: ChatTurn[]
    docIndex?: GenerateInput['docIndex']
    /** The same capability-card list the turn's context was built from — lets the
     *  BYOK verifier lint provider ids against real venues. Platform mode ignores
     *  it (the server lints without a provider list). */
    providers?: GenProvider[]
    /** The raw user message of this turn — platform mode sends it with the widget id
     *  so the server can record a durable build job (a disconnect mid-build then
     *  finishes in the background instead of losing the turn). */
    userText?: string
    /** This turn's idempotency key. Sent to the server so the turn can be cancelled by
     *  key (the client never learns the job id) and so a rescue can recognize a turn it
     *  has already persisted instead of appending a duplicate version and charging twice. */
    turnId?: string
    onText?: (full: string) => void
    /** Persist a spec the model declared with write_api_spec. Passing it is what
     *  ARMS the tool — see ~/codegen/apiSpecTool for why it is opt-in. */
    onApiSpec?: (spec: WidgetApiSpec) => void
    /** The widget's current file tree. BYOK seeds its file-tool draft from this, and
     *  platform mode sends it as `previousFiles` on the body so the route seeds the same
     *  draft server-side. Both must start from the same tree or the two modes would edit
     *  different widgets — and a route seeded from nothing made every edit_file fail and
     *  silently dropped the helper files of an already multi-file widget. */
    previousFiles?: WidgetFile[]
    /** Composer toggles (see useWidgetChatPrefs). */
    fast?: boolean
    deepThink?: boolean
    webSearch?: boolean
    /** Fast mode: 'fast' runs the turn on FAST_CODEGEN_MODEL at fast output speed. */
    speed?: 'fast'
    /** The Turbo button: 'solo' = one agent, 'turbo' = a parallel team (see ~/codegen/teamMode). */
    team?: TeamMode
    /** Plan mode: the model plans (todo list + approach) and writes no files this turn. */
    plan?: boolean
    /** Files the user @-mentioned — inlined in full for the model by the server. */
    mentionedFiles?: string[]
    /** BYOK only: CONTINUE a turn that failed or was stopped, from the work it saved on this
     *  device (see ~/widgets/buildResume) — its loop, files, timeline and reasoning. `turnId`
     *  of the saved turn; `apiMessages` must be the request it was sent as. */
    resume?: LocalBuildResume
  }): Promise<{ text: string; code: string | null; files: WidgetFile[] | null; usage: TokenUsage | null; thinking: string; actions: WidgetChatAction[]; events: WidgetTurnEvent[] }> {
    const controller = beginWidgetAbort(widgetId)
    // The board's Stop for an agent of THIS widget's team, while the loop runs in this tab.
    const laneStops = registerLaneStops(widgetLaneScope(widgetId))
    generating.value = true
    streamedCode.value = ''
    streamPath.value = ''
    error.value = null
    // Fresh activity feed for this turn (stale thinking/doc/search chips must not linger).
    phase.value = 'thinking'
    thinking.value = ''
    docReads.value = []
    searches.value = []
    probes.value = []
    agents.value = []
    startedAt.value = Date.now()
    // A continued turn starts from the timeline and reasoning it saved: the rows of the
    // attempt that failed stay on screen (error included), and the new ones follow them.
    events.value = input.resume ? settledSeed(input.resume.events) : []
    if (input.resume?.thinking) thinking.value = input.resume.thinking
    outputChars.value = 0
    // The turn's timeline, built in place on the shared reactive array so the transcript
    // paints the pending message live; copied onto the message when the turn settles.
    const recorder = createTurnRecorder({ getEvents: () => events.value })
    if (input.resume) recorder.slice(input.resume.events.filter((e) => e.type === 'slice').length + 2, 'retry')
    // The platform transport reports the CURRENT round's cumulative prose; the recorder
    // wants deltas. A full that no longer extends the last one is a new block.
    let lastFull = ''

    // The durable record of what the agent DID this turn — persisted on the chat
    // message so the transcript survives reloads + cloud sync (not just the live feed).
    const actions: WidgetChatAction[] = []
    /** Mark the most recent still-open action of a kind as done (+ merge patch). */
    const finishAction = (kind: WidgetChatAction['kind'], patch?: Partial<WidgetChatAction>) => {
      for (let i = actions.length - 1; i >= 0; i--) {
        if (actions[i]!.kind === kind && !actions[i]!.done) { actions[i] = { ...actions[i]!, done: true, ...patch }; break }
      }
    }
    const recordWrite = () => {
      // One 'writing' action per build turn (idempotent across private/platform paths).
      if (!actions.some((a) => a.kind === 'writing')) actions.push({ kind: 'writing', done: true })
    }

    // A continued turn already wrote files: they are this turn's tree until it writes more,
    // so a retry that only has to say "done" still commits the work it continued.
    let capturedFiles: WidgetFile[] | null = input.resume?.files?.length ? input.resume.files : null
    let capturedCode: string | null = capturedFiles ? entryCode({ files: capturedFiles }) : null
    const docExec = makeDocExecutor(input.docIndex)
    // Probe bookkeeping (mirrors the server executors): write_widget flags any
    // ctx.data.http() endpoint the code ships unverified, once per turn.
    const probedUrls: string[] = []
    let probeWarned = false
    // The tree this BYOK turn edits — same draft, same result strings as both server
    // executors, so what the model sees never depends on who holds the key.
    const draft = createRepoDraft(input.resume?.files?.length ? input.resume.files : input.previousFiles?.length ? input.previousFiles : versionFiles(null))
    // Private-mode executor: reads docs in-browser and applies the file tools locally.
    // A draft that reports what its last write did (the loop's transcript meta) — feature
    // detected, so an older draft module still works with bare strings.
    type MetaDraft = { lastChange?: unknown; lastOk?: boolean }
    const withMeta = (content: string): string | ToolExecution => {
      const d = draft as unknown as MetaDraft
      if (!('lastChange' in d)) return content
      const change = d.lastChange as (Record<string, unknown> & { op?: string }) | null | undefined
      const meta = change
        ? Object.fromEntries(['lines', 'bytes', 'line', 'replacements', 'added', 'removed'].filter((k) => typeof change[k] === 'number').map((k) => [k, change[k]]))
        : undefined
      return { content, ok: d.lastOk !== false, ...(meta && Object.keys(meta).length ? { meta } : {}) }
    }
    const executeTool = async (name: string, toolInput: Record<string, unknown>, ctx?: ToolCallContext): Promise<string | ToolExecution> => {
      if (isRepoTool(name)) {
        const before = draft.revision
        const result = (draft.apply as (n: string, i: Record<string, unknown>, scope?: string) => string)(name, toolInput, ctx?.agent)
        if (draft.revision !== before) {
          capturedFiles = draft.snapshot()
          capturedCode = entryCode({ files: capturedFiles })
          streamedCode.value = capturedCode
          streamPath.value = ''
          recordWrite()
          phase.value = 'writing'
        }
        // Only a WRITE earns the nudge (mirrors the server executors).
        if (draft.revision === before) return withMeta(result)
        const unprobed = unprobedHttpUrls(scannableCode({ files: draft.snapshot() }), probedUrls)
        const warn = unprobedTreeWarning(unprobed, probeWarned)
        if (!warn) return withMeta(result)
        probeWarned = true
        return withMeta(`${result}\n\n${warn}`)
      }
      if (name === 'write_widget') {
        const code = String((toolInput as { code?: unknown })?.code ?? '')
        if (code.trim()) {
          // Deprecated alias: the whole module IS the entry file.
          const before = draft.revision
          const refusal = draft.apply('write_file', { path: ENTRY_PATH, content: code })
          // A refused write (size caps) changes nothing; see the generate route.
          if (draft.revision === before) return refusal
          capturedFiles = draft.snapshot()
          capturedCode = entryCode({ files: capturedFiles })
          streamedCode.value = capturedCode
          streamPath.value = ''
          recordWrite()
        }
        phase.value = 'writing'
        const unprobed = unprobedHttpUrls(code, probedUrls)
        const result = writeWidgetToolResult(unprobed, probeWarned)
        if (unprobed.length) probeWarned = true
        return result
      }
      if (name === 'run_js') {
        // BYOK: the loop runs in this tab, so the console is right here.
        const { text, outcome } = await runWidgetConsole(widgetId, toolInput)
        if (outcome.plot) recorder.plot(outcome.plot)
        return { content: text, ok: outcome.ok }
      }
      if (name === 'probe_url') probedUrls.push(String((toolInput as { url?: unknown })?.url ?? ''))
      return docExec(name, toolInput)
    }

    let usage: TokenUsage | null = null
    const trackUsage = (u: TokenUsage) => { usage = usage ? addUsage(usage, u) : u }

    // BYOK/private mode talks to Anthropic straight from the browser, so no server route
    // ever sees this turn and no build job is created. Announce it ourselves: without a job
    // row, `useWidgetBuildState()` stays empty on every device, so a peer not only fails to
    // see the build — it synthesizes a FALSE "interrupted — Retry" card (the stored thread
    // ends on a user message with nothing to explain it), and tapping Retry starts a second
    // separately-paid turn. The marker is presence only; the sweep never claims it.
    //
    // SETTLE THE MODE FIRST. Read before settleAiMode(), `mode` can still hold its signed-out
    // default ('private') on a fresh session; the turn then announced a BYOK marker for a
    // build that actually ran on the platform — and that marker took the turn's unique
    // (user_id, turn_id) slot, so the route could not create the durable job: no checkpoints,
    // no slices, back to one request with a hard limit.
    await settleAiMode()
    const byokTurn = mode.value === 'private' && !!input.turnId
    if (byokTurn && input.turnId) {
      void announceByokBuild(widgetId, input.turnId)
    }
    // BYOK SAVED WORK (see ~/widgets/buildResume): the loop runs in this tab, so this tab keeps
    // what a platform job keeps on its row — after every completed round, and at a failure —
    // and Retry continues from it. Platform turns are saved server-side instead.
    let lastLoop: LoopCheckpoint | null = input.resume?.loop ?? null
    const saveWork = (failure?: string) => {
      if (!byokTurn || !input.turnId || !lastLoop) return
      void saveLocalBuildResume({
        widgetId,
        turnId: input.turnId,
        apiMessages: input.apiMessages,
        loop: lastLoop,
        files: capturedFiles,
        events: events.value,
        thinking: thinking.value,
        ...(failure ? { failure } : {}),
        at: Date.now()
      })
    }

    // Fast mode swaps the model as well as the speed (it runs on one model only).
    const run = turnModel(model.value, input.speed)
    try {
      const text = await streamCompletion({
        model: run.model,
        speed: run.speed,
        team: input.team,
        maxTokens: CODEGEN_MAX_TOKENS,
        // Fast toggle skips extended thinking; deep toggle raises output effort.
        thinking: !input.fast,
        effort: buildTurnEffort({ fast: input.fast, deep: input.deepThink }),
        serverTools: input.webSearch ? [WEB_SEARCH_TOOL] : undefined,
        system: WIDGET_CHAT_SYSTEM,
        userContent: '',
        planner: input.userText && !input.plan
          ? { userText: input.userText, files: input.previousFiles ?? [], greenfield: isGreenfieldTree(input.previousFiles ?? []), billingModel: run.billingModel }
          : undefined,
        onAck: (delta) => { recorder.ack(delta) },
        onPlan: (plan) => { recorder.plan(plan) },
        onTiming: (timings) => { console.debug('[nexow] build timing', timings) },
        history: input.apiMessages,
        endpoint: '/api/widgets/generate',
        stallMs: AI_STREAM_BUILD_STALL_MS,
        body: {
          messages: input.apiMessages,
          docIndex: input.docIndex,
          fast: input.fast,
          deep: input.deepThink,
          webSearch: input.webSearch,
          speed: run.speed,
          ...(input.team ? { team: input.team } : {}),
          // Plan mode + @-mentioned files (the server inlines those in full).
          ...(input.plan ? { plan: true } : {}),
          ...(input.mentionedFiles?.length ? { mentionedFiles: input.mentionedFiles } : {}),
          // Durable-build job fields (platform mode): bind the turn to this widget so
          // a disconnect requeues it for the server-side sweep instead of losing it.
          widgetId,
          turnId: input.turnId,
          // The tree the server's file tools edit. Absent → the route would seed an
          // EMPTY index.js and every edit_file on the real code would fail.
          previousFiles: input.previousFiles?.length ? input.previousFiles : undefined,
          // A turn sent on someone else's LIVE SHARED SCREEN bills the session
          // owner, within the budget they set. Advisory only: the route re-derives
          // who pays, whether this sender may write at all, and whether the budget
          // is spent — a client that lied here would simply be refused.
          collabSessionId: widgetCollabId(widgetId) ?? undefined,
          label: input.userText?.slice(0, 200),
          userText: input.userText?.slice(0, 8000)
        },
        tools: WIDGET_CHAT_TOOLS,
        executeTool,
        signal: controller.signal,
        plan: input.plan,
        // The browser loop's own deadline for spawning subagents. A BYOK build runs in this
        // tab with no worker clock to slice around, so the only bound is generous; the
        // rounds cap matches the platform builder's.
        deadlineAt: Date.now() + BYOK_AGENT_WINDOW_MS,
        laneStopSignal: (laneId) => laneStops.signalFor(laneId),
        maxRounds: CHAT_MAX_ROUNDS,
        // BYOK: checkpoint each round on this device; a continued turn starts from its save,
        // told what happened. (Platform mode ignores this — the server checkpoints.)
        slice: byokTurn
          ? {
              ...(input.resume ? { resume: { ...input.resume.loop, note: continueNote('retry', input.resume.files, input.resume.failure) } } : {}),
              onCheckpoint: (loop) => { lastLoop = loop; saveWork() }
            }
          : undefined,
        // A subagent's own log → its task card (never the builder's prose / reasoning).
        onAgentLog: (ev) => { recorder.agentLog(ev) },
        onText: (full) => {
          if (full.startsWith(lastFull)) {
            const delta = full.slice(lastFull.length)
            if (delta) {
              recorder.text(delta)
              outputChars.value += delta.length
            }
          } else {
            recorder.textBoundary()
            recorder.text(full)
            outputChars.value += full.length
          }
          lastFull = full
          input.onText?.(full)
        },
        onTurnBoundary: () => {
          lastFull = ''
          recorder.textBoundary()
        },
        onThinking: (delta) => {
          thinking.value += delta
          recorder.thinking(delta)
        },
        onTodo: (items) => { recorder.todo(items) },
        onPlot: (spec) => { recorder.plot(spec) },
        // Platform: the server-side loop parked a run_js for this tab (see replTool.ts).
        onBrowserTool: (ask) => { void answerBrowserTool(widgetId, ask, { onPlot: (spec) => recorder.plot(spec) }) },
        onRoundUsage: (u, info) => { recorder.usage(u, info) },
        onPhase: (p) => { phase.value = p },
        onToolStart: (ev) => {
          recorder.toolStart(ev)
          const { name, input: toolInput, agent } = ev
          if (name === 'get_venue_doc') {
            phase.value = 'reading-docs'
            const path = String((toolInput as { path?: unknown })?.path ?? '')
            docReads.value = [...docReads.value, { path, done: false }]
            // "Recognized a connector": record which venue reference the agent pulled.
            actions.push({ kind: 'connector', detail: venueFromDocPath(path).toUpperCase() || path, done: false })
          } else if (name === 'probe_url') {
            // The verifier's probes run CONCURRENTLY with the model's prose round —
            // don't yank the phase back to reading-docs for them.
            if (!agent) phase.value = 'reading-docs'
            // BYOK delivers the real input ({ url }); platform replays the label in `path`.
            const url = String((toolInput as { url?: unknown; path?: unknown })?.url ?? (toolInput as { path?: unknown })?.path ?? '')
            const host = probeHostLabel(url)
            probes.value = [...probes.value, { host, done: false, ...(agent ? { agent } : {}) }]
            // "Verified a data source": record which endpoint the agent tested.
            actions.push({ kind: 'probe', detail: host, done: false })
          } else if (name === 'search_public_apis') {
            // A directory lookup is retrieval, same as a doc read — but it has no
            // path, so it gets its own action rather than an empty docReads chip.
            phase.value = 'reading-docs'
            actions.push({ kind: 'api-search', detail: toolInputLabel(toolInput), done: false })
          } else if (name === 'write_widget') {
            phase.value = 'writing'
            streamedCode.value = ''
          }
        },
        onToolEnd: (ev) => {
          recorder.toolEnd(ev)
          const { name, input: toolInput } = ev
          const label = toolInputLabel(toolInput)
          if (name === 'probe_url') {
            const host = probeHostLabel(label)
            markDone(probes, (p) => p.host === host)
            finishAction('probe')
            return
          }
          if (name === 'search_public_apis') {
            finishAction('api-search')
            return
          }
          if (name !== 'get_venue_doc') return
          markDone(docReads, (d) => d.path === label)
          finishAction('connector')
        },
        // Concurrent agent lanes (the verifier, subagents) for the task cards.
        onAgent: (ev) => {
          // The legacy lane chips know no 'stopped'; the transcript board does.
          applyAgent({ ...ev, state: ev.state === 'stopped' ? 'failed' : ev.state })
          recorder.agent({
            id: ev.id,
            state: ev.state,
            role: ev.role,
            title: ev.title,
            count: ev.count,
            issues: ev.issues,
            tokens: ev.tokens,
            ms: ev.ms,
            summary: ev.summary,
            files: ev.files,
            phase: ev.phase,
            rounds: ev.rounds,
            team: ev.team,
            at: ev.at,
            usage: ev.usage,
            model: ev.model,
            firstByteMs: ev.firstByteMs
          })
        },
        onApiSpec: input.onApiSpec,
        // The verifier: lints the written module (provider-aware in BYOK mode) and
        // probes its unverified endpoints while the model writes its prose, then
        // spends one automatic in-turn repair round on anything it found.
        verify: {
          lint: buildVerifierLint(input.providers),
          snapshot: () => (capturedFiles ? { code: capturedCode ?? '', files: capturedFiles } : null)
        },
        onSearchStart: ({ toolUseId, query, agent }) => {
          recorder.searchStart({ id: toolUseId, query, agent })
          phase.value = 'reading-docs'
          searches.value = [...searches.value, { query: query ?? '', done: false }]
          actions.push({ kind: 'web-search', detail: query, done: false })
        },
        onSearchResult: ({ toolUseId, results, error: searchError, agent }) => {
          recorder.searchEnd({ id: toolUseId, results, error: searchError, agent })
          const arr = searches.value.slice()
          for (let i = arr.length - 1; i >= 0; i--) {
            if (!arr[i]!.done) { arr[i] = { ...arr[i]!, done: true }; break }
          }
          searches.value = arr
          // Keep the query as `detail`; attach the results (empty on a search error).
          finishAction('web-search', { results: searchError ? [] : results })
        },
        // Platform mode: the server ran write_widget and streamed the code back.
        onWidgetCode: (code, files) => {
          if (code.trim()) {
            capturedCode = code
            // Only set when the widget actually has a tree; a single-file build leaves
            // this null and commits exactly as it did before repos.
            capturedFiles = files?.length ? files : null
            streamedCode.value = code
            streamPath.value = ''
            recordWrite()
            phase.value = 'writing'
          }
        },
        onWidgetCodeDelta: (code, path) => {
          if (code) {
            const file = path ?? ''
            // Each delta is the file so far: count its growth toward the status line's
            // token estimate. A shorter snapshot is a new write starting over.
            const before = file === streamPath.value ? streamedCode.value.length : 0
            outputChars.value += Math.max(0, code.length - (code.length < before ? 0 : before))
            streamedCode.value = code
            streamPath.value = file
            recorder.writeStream(file)
            phase.value = 'writing'
          }
        },
        onUsage: trackUsage
      })
      phase.value = 'done'
      // Finished: nothing left to continue.
      if (byokTurn) void clearLocalBuildResume(widgetId)
      const settled = recorder.settle()
      // The legacy chip list is derived from the timeline; a build the server reported
      // only as a `widget` record (no tool rows) still earns its 'writing' chip.
      const derived = recorder.actions()
      if (capturedCode && !derived.some((a) => a.kind === 'writing')) derived.push({ kind: 'writing', done: true })
      return { text, code: capturedCode, files: capturedFiles, usage, thinking: thinking.value, actions: derived.length ? derived : actions, events: settled }
    } catch (e) {
      if (controller.signal.aborted) {
        // Keep what the timeline has: the stopped turn is shown as it ended — and saved, so
        // Retry continues it.
        events.value = recorder.settle({ stopped: true })
        saveWork('it was stopped')
        throw e
      }
      // A long build handed over to a server-side slice: no error, nothing settled here —
      // the caller follows the job, whose timeline continues these very rows.
      if (e instanceof BuildContinuesError) {
        events.value = recorder.settle()
        phase.value = 'idle'
        throw e
      }
      events.value = recorder.settle()
      error.value = e instanceof Error ? e.message : String(e)
      phase.value = 'error'
      // Everything this attempt did, files written mid-step included, for Retry to continue.
      saveWork(error.value)
      throw e
    } finally {
      generating.value = false
      laneStops.release()
      endWidgetAbort(widgetId, controller)
      // Clear the BYOK presence marker. A marker left 'running' would keep every device
      // showing "building…" and keep send()'s one-turn-at-a-time lock engaged, locking the
      // user out of their own widget until the lease expired. Cancelled turns are settled by
      // abort() instead, so this only handles the completed/failed cases.
      if (byokTurn && input.turnId && !controller.signal.aborted) {
        void settleByokBuild(input.turnId, false)
      }
    }
  }

  /**
   * Cancel the in-flight generation for this widget (Stop button).
   *
   * `turnId` MUST be passed for a platform-mode chat turn. Aborting the fetch cancels the
   * response body, which fires the server route's stream-cancel handler — and that handler
   * cannot distinguish Stop from a tab close or a dead network, so it used to requeue the
   * turn: the sweep re-ran it, re-charged the credit gate, and resurrected a turn the client
   * had already retracted from the thread. Telling the server FIRST that this was deliberate
   * is what makes Stop actually stop. Fire-and-forget and ordered before the abort so the
   * request leaves before the connection is torn down — and sent again once the disconnect
   * has landed, since the two race (see cancelPlatformBuild).
   */
  function abort(turnId?: string): void {
    if (turnId) {
      // BYOK has no server-side run to stop, so it clears its own presence marker; platform
      // mode marks the turn cancelled, which also stops the sweep re-running it.
      if (mode.value === 'private') void settleByokBuild(turnId, true)
      else void cancelPlatformBuild(turnId)
    }
    abortWidgetGeneration(widgetId)
  }

  /**
   * Write the prompt cache for the turn the user is still typing — the system, the tools
   * and `stable` (the turn's leading context block, exactly as chat() will send it) —
   * so the turn itself starts warm. Measured on a ~60k-token prefix: first token 7.1 s
   * cold, ~1 s warm. The toggles must be the ones the turn will run with: thinking,
   * effort and the tool list are all part of the cached prefix. Returns the usage
   * spent (a cache write; no output), or null when nothing was sent.
   */
  async function prewarm(input: { stable: string; fast?: boolean; deepThink?: boolean; webSearch?: boolean; speed?: 'fast' }): Promise<TokenUsage | null> {
    await settleAiMode()
    const run = turnModel(model.value, input.speed)
    if (mode.value === 'private') {
      // A prewarm only writes ANTHROPIC's prompt cache — another builder provider has
      // nothing to warm (useBuilderProvider).
      if (!apiKey.value || !useBuilderProvider().isClaude.value) return null
      const client = await createBrowserAnthropic(apiKey.value)
      const base = widgetRequestBase({
        model: run.model,
        speed: run.speed,
        thinking: !input.fast,
        effort: buildTurnEffort({ fast: input.fast, deep: input.deepThink }),
        system: WIDGET_CHAT_SYSTEM,
        tools: WIDGET_CHAT_TOOLS,
        serverTools: input.webSearch ? [WEB_SEARCH_TOOL] : undefined,
        // chat() arms write_api_spec in the browser loop (useWidgetChat passes onApiSpec).
        apiSpec: true
      })
      return usageFromMessage(await widgetMessagesApi(client, base).create(widgetPrewarmRequest(base, input.stable) as never) as { usage?: unknown })
    }
    const res = await $fetch<{ usage?: TokenUsage }>('/api/widgets/prewarm', {
      method: 'POST',
      body: { stable: input.stable, model: model.value, fast: input.fast, deep: input.deepThink, webSearch: input.webSearch, speed: run.speed, widgetId }
    })
    return res.usage ?? null
  }

  return {
    generating,
    streamedCode,
    error,
    generate,
    chat,
    // Bound to this widget so a title's spend is filed under it (Stats tab).
    generateTitle: (prompt: string) => generateTitle(prompt, { widgetId }),
    generateNameAndIcon: (prompt: string) => generateNameAndIcon(prompt, { widgetId }),
    abort,
    prewarm
  }
}

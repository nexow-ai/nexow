// AI codegen proxy. Keeps the Anthropic key server-side and streams the generated
// widget module source back to the browser as plain text.
//
// Generation runs through the shared widget tool loop (the same one private/BYOK
// mode runs in the browser), so the model can pull deep venue references on demand
// via get_venue_doc — read here from the Nitro server-asset docs tree. Intermediate
// tool-call turns are separated from the final code by a turn-reset marker the
// client transport strips.

import Anthropic from '@anthropic-ai/sdk'
import { WIDGET_CONTRACT_PROMPT, WIDGET_CHAT_SYSTEM, buildGenerationPrompt, type GenProvider } from '../../../app/codegen/widgetPrompt'
import {
  runWidgetToolLoop,
  WIDGET_DOC_TOOLS,
  WIDGET_CHAT_TOOLS,
  WEB_SEARCH_TOOL,
  type ChatTurn
} from '../../../app/codegen/widgetToolLoop'
import { DEFAULT_CODEGEN_MODEL, isCodegenModel } from '../../../app/codegen/config'
import { CODEGEN_MAX_TOKENS } from '../../../app/codegen/config'
import { addUsage, encodeUsageTrailer, totalTokens, zeroUsage } from '../../../app/codegen/usage'
import { encodeActivity, type ActivityEvent } from '../../../app/codegen/activity'
import { loadServerDoc } from '../../utils/connectionDocs'
import {
  CODEGEN_TIMEOUT_MS,
  chatInputChars,
  validateWidgetGenerateBody,
  validateWidgetChatBody
} from '../../utils/requestGuards'
import { readEventEnv } from '../../utils/runtimeEnv'
import { aiErrorFrame } from '../../utils/aiProviderError'
import { openCreditGate, estimateTokens } from '../../utils/billing/credits'
import { serviceRoleClient } from '../../utils/supabaseService'
import { createBuildJob, jobWasCancelled, markJobError, requeueJob, requeueTimeoutOnce } from '../../utils/widgetBuildJobs'

interface GenerateBody {
  prompt?: string
  previousCode?: string
  history?: { prompt: string }[]
  providers?: GenProvider[]
  docIndex?: { id: string; name: string; paths: string[] }[]
  model?: string
  /** The turn's idempotency key (chat mode). Lets the client cancel this turn by name and
   *  lets a server-side rescue recognize a turn it already persisted. */
  turnId?: string
  /** Chat mode: the full conversation (prior turns as plain text + the current user
   *  turn already built with its context — a content-block list when that turn
   *  carries attachments). When present the route runs the chat loop
   *  (WIDGET_CHAT_SYSTEM + write_widget) instead of one-shot generation. */
  messages?: ChatTurn[]
  /** Short human label for the credit-ledger event (the raw user message). */
  label?: string
  /** Fast-response toggle: skip extended thinking for a quicker/cheaper reply. */
  fast?: boolean
  /** Deep-think toggle: raise the output effort so the model reasons harder. */
  deep?: boolean
  /** Web-search toggle: expose Anthropic's web_search server tool (chat mode). */
  webSearch?: boolean
  /** The widget this chat turn builds — enables the durable background-build job
   *  (a disconnect requeues the turn for the widgets:build sweep instead of losing
   *  it). Absent on one-shot generation and on older clients. */
  widgetId?: string
  /** The raw user message of this turn, uncapped (version prompt / detached chat
   *  turn); `label` stays the capped ledger copy. */
  userText?: string
}

// Mirror of the client cap (useWidgetAI) so a doc reads the same length whichever
// side runs the loop.
const MAX_DOC_CHARS = 16000
const TURN_RESET = '\f'

export default defineEventHandler(async (event) => {
  const config = useRuntimeConfig(event)
  const apiKey = config.anthropicApiKey || readEventEnv(event, 'NUXT_ANTHROPIC_API_KEY') || process.env.ANTHROPIC_API_KEY
  if (!apiKey) {
    throw createError({
      statusCode: 500,
      statusMessage: 'Anthropic API key not configured (set NUXT_ANTHROPIC_API_KEY)'
    })
  }

  const body = await readBody<GenerateBody>(event)
  // Chat mode carries the conversation in `messages`; one-shot mode a single `prompt`.
  const isChat = Array.isArray(body?.messages) && body.messages.length > 0
  const prompt = (body?.prompt ?? '').trim()
  if (!isChat && !prompt) {
    throw createError({ statusCode: 400, statusMessage: 'Missing prompt' })
  }

  // Per-field size caps: reject a single oversized field that slipped under the
  // middleware's total byte cap before it inflates the (key-spending) Opus call.
  const violation = isChat ? validateWidgetChatBody(body) : validateWidgetGenerateBody(body)
  if (violation) {
    throw createError({ statusCode: violation.statusCode, statusMessage: violation.message })
  }

  // Honor the user's model choice (platform mode forwards it); fall back to the
  // default and reject anything not in our allow-list so the body can't pin an
  // arbitrary/expensive model.
  const model = body?.model && isCodegenModel(body.model) ? body.model : DEFAULT_CODEGEN_MODEL

  const client = new Anthropic({ apiKey })
  // One-shot mode builds a single user message; chat mode seeds the loop with the
  // conversation the client sent (`messages`) and uses the conversation-mode system.
  const system = isChat ? WIDGET_CHAT_SYSTEM : WIDGET_CONTRACT_PROMPT
  const userContent = isChat
    ? ''
    : buildGenerationPrompt({
        prompt,
        previousCode: body?.previousCode,
        history: body?.history,
        providers: body?.providers,
        docIndex: body?.docIndex
      })
  // Attachments make this more than a sum of string lengths — see chatInputChars.
  const inputChars = isChat ? chatInputChars(body.messages) : userContent.length
  // Short label for the credit-ledger event (chat sends the raw user message).
  const label = isChat ? ((body.label ?? '').trim().slice(0, 200) || 'widget chat') : prompt

  // Only the doc paths the client advertised are readable, and only from the
  // bundled docs tree (storage can't escape its mount) — so a tool call can't be
  // steered at arbitrary server files.
  const allowed = new Set((body?.docIndex ?? []).flatMap((d) => d.paths ?? []))
  const hasDocs = allowed.size > 0
  // Chat always exposes write_widget, and a build turn may follow doc reads with a
  // confirmation turn, so it can run a few more rounds than one-shot generation.
  const maxRounds = isChat ? 6 : hasDocs ? 4 : 1

  // Reserve credits before spending the operator's key. The tool loop can take up to
  // maxRounds turns (re-sending the growing context each round), so size the input
  // reserve from the payload we send and count that many rounds. Caps the output
  // budget to what the user can afford; two-phase settle at the end (see finally).
  const gate = await openCreditGate(event, {
    model,
    maxTokens: CODEGEN_MAX_TOKENS,
    inputCap: estimateTokens(inputChars + system.length),
    rounds: maxRounds,
    kind: 'widget',
    route: '/api/widgets/generate'
  })

  // Durable-build bookkeeping: a chat turn bound to a widget is recorded as a job
  // BEFORE streaming. Attached completion just marks it done (the client commits the
  // result as always); a disconnect REQUEUES it for the widgets:build sweep, which
  // re-runs the turn detached and persists the outcome server-side — so closing the
  // app mid-build no longer loses the widget. Best-effort: a jobs outage degrades to
  // the old (connection-bound) behavior, never blocks the generation.
  const widgetId =
    isChat && typeof body.widgetId === 'string' && body.widgetId.length > 0 && body.widgetId.length <= 128
      ? body.widgetId
      : null
  // serviceRoleClient() THROWS when the server key is missing/rotated. It used to run
  // unguarded here — after openCreditGate had already reserved credits — so a
  // misconfigured key turned every widget chat build into a 500 with a dangling credit
  // hold, which is the opposite of the "best-effort, never blocks the generation" contract
  // this bookkeeping is supposed to honour (and which createBuildJob itself honours for
  // insert failures). Degrade to the old connection-bound behaviour instead.
  let jobDb: ReturnType<typeof serviceRoleClient> | null = null
  if (widgetId) {
    try {
      jobDb = serviceRoleClient()
    } catch (err) {
      console.error('[widget-build] no service-role client — durable builds disabled for this request', err)
      jobDb = null
    }
  }
  // The turn's idempotency key: the client generates it so it can cancel BY TURN (it never
  // learns the job id) and so a rescue can recognize a turn it already persisted.
  const turnId = typeof body.turnId === 'string' && body.turnId.length > 0 && body.turnId.length <= 200
    ? body.turnId
    : null
  let jobId: string | null = null
  if (jobDb && widgetId) {
    jobId = await createBuildJob(jobDb, {
      userId: gate.userId,
      widgetId,
      turnId,
      payload: {
        messages: body.messages ?? [],
        docIndex: body.docIndex,
        fast: body.fast,
        deep: body.deep,
        webSearch: body.webSearch,
        model,
        label,
        turnId,
        userText: typeof body.userText === 'string' ? body.userText.slice(0, 8000) : undefined
      }
    })
  }

  // The chat's write_widget tool streams its module source back to the browser as a
  // `widget` activity record (see codegen/activity.ts); wired once the stream opens.
  let emitWidgetCode: (code: string) => void = () => {}

  const executeTool = async (name: string, input: Record<string, unknown>): Promise<string> => {
    if (name === 'write_widget') {
      const code = String((input as { code?: unknown })?.code ?? '')
      if (code.trim()) emitWidgetCode(code)
      return 'Widget saved. It is now rendering in the panel. Now tell the user briefly what you built or changed.'
    }
    if (name !== 'get_venue_doc') return `Unknown tool: ${name}`
    const path = String(input?.path ?? '')
    if (!allowed.has(path)) return `Document '${path}' is not available.`
    const text = await loadServerDoc(path)
    if (text == null) return `Document '${path}' not found.`
    return text.length > MAX_DOC_CHARS ? `${text.slice(0, MAX_DOC_CHARS)}\n…(truncated)` : text
  }

  setHeader(event, 'content-type', 'text/plain; charset=utf-8')
  setHeader(event, 'cache-control', 'no-cache, no-transform')

  // Abort the Anthropic call when the consumer goes away (ReadableStream.cancel,
  // fired on browser disconnect) or after an overall timeout, so an abandoned or
  // stalled generation can't keep burning tokens with no reader.
  const ac = new AbortController()
  let cancelled = false
  const timeout = setTimeout(() => ac.abort(), CODEGEN_TIMEOUT_MS)

  // Accumulated across the whole tool loop (all turns) — settled once at the end.
  // Hoisted so the cancel() disconnect path can settle the partial spend too.
  let usage = zeroUsage()
  let outChars = 0

  const encoder = new TextEncoder()
  return new ReadableStream({
    async start(controller) {
      // Terminal frames. Once this stream is open the route has already answered 200,
      // so a failure can no longer be reported as an HTTP status — erroring the stream
      // sends a truncated (often zero-byte) 200 that the browser reads as a perfectly
      // successful EMPTY answer. That is exactly how a rate-limited or overloaded
      // upstream turned into a blank chat bubble with no error and no Retry. So the
      // outcome rides IN BAND: `error` for a failure, `done` for a clean finish.
      const emitFrame = (ev: ActivityEvent) => {
        try {
          controller.enqueue(encoder.encode(encodeActivity(ev)))
          return true
        } catch {
          // The consumer is already gone — nothing to tell.
          return false
        }
      }
      // write_widget's module source rides back as a `widget` activity record; the
      // client turns it into a new version. Available only now that the stream is open.
      emitWidgetCode = (code) => controller.enqueue(encoder.encode(encodeActivity({ t: 'widget', code })))
      try {
        // Stream live token-by-token. One-shot: with no docs a single turn; with docs
        // the loop may take silent tool turns first, then stream the final code. Chat:
        // the model reads docs / calls write_widget, then confirms in natural language.
        // A turn-reset marker separates turns as a safety net.
        await runWidgetToolLoop({
          client: client as never,
          model,
          maxTokens: gate.cappedMaxTokens,
          // Fast toggle skips extended thinking; deep toggle raises output effort.
          thinking: !body.fast,
          effort: body.deep ? 'high' : undefined,
          // Web search is chat-only and gated behind the composer toggle.
          serverTools: isChat && body.webSearch ? [WEB_SEARCH_TOOL] : undefined,
          system,
          userContent,
          history: isChat ? body.messages : undefined,
          tools: isChat ? WIDGET_CHAT_TOOLS : hasDocs ? WIDGET_DOC_TOOLS : [],
          maxRounds,
          executeTool,
          signal: ac.signal,
          onTurnBoundary: () => controller.enqueue(encoder.encode(TURN_RESET)),
          onDelta: (delta) => { outChars += delta.length; controller.enqueue(encoder.encode(delta)) },
          // Interleave structured activity records so the browser can render a live
          // "what it's doing" feed (thinking / reading docs / writing). The client
          // strips these before the code text is parsed (see codegen/activity.ts).
          onThinking: (delta) => controller.enqueue(encoder.encode(encodeActivity({ t: 'thinking', d: delta }))),
          onPhase: (p) => controller.enqueue(encoder.encode(encodeActivity({ t: 'phase', phase: p }))),
          onToolStart: ({ name, input }) =>
            controller.enqueue(encoder.encode(encodeActivity({ t: 'tool', name, input: String((input as { path?: unknown })?.path ?? '') }))),
          onToolEnd: ({ name, input }) =>
            controller.enqueue(encoder.encode(encodeActivity({ t: 'tool', name, input: String((input as { path?: unknown })?.path ?? ''), done: true }))),
          onSearchStart: ({ query }) => controller.enqueue(encoder.encode(encodeActivity({ t: 'search', query }))),
          onSearchResult: ({ results, error }) => controller.enqueue(encoder.encode(encodeActivity({ t: 'search', done: true, results, error }))),
          onWidgetCodeDelta: (code) => controller.enqueue(encoder.encode(encodeActivity({ t: 'widget-delta', code }))),
          onUsage: (u) => { usage = addUsage(usage, u) }
        })
        // Settle the real usage BEFORE closing the stream so the Worker stays alive
        // through the ledger write (post-close async work can be dropped on Workers).
        await gate.finish({ usage, outChars, label })
        // Attached completion. The job is deliberately NOT marked 'done' here: at this
        // moment the only copy of the result is still in the browser (the client commits
        // the version + chat turn afterwards, behind its outbox debounce). Marking 'done'
        // now opened a window in which a finished build existed nowhere durable AND the
        // sweep would never rescue it, because the sweep only scans queued / expired-running.
        //
        // Instead the lease is left to run. Either the client acks (it calls
        // /api/widgets/ack once the version is committed → 'done'), or the lease expires and
        // the sweep re-runs the turn — which is now safe, because persistBuildResult
        // recognizes an already-recorded turn by its turnId and appends nothing.
        // "Done" therefore means "somebody durably has this", not "the bytes left the Worker".
        // Total spend (all turns) rides at the end of the stream behind the usage
        // marker — the client transport strips it and records the accounting event.
        if (totalTokens(usage) > 0) controller.enqueue(encoder.encode(encodeUsageTrailer(usage)))
        // Clean end-of-stream marker. Its absence is what lets the client tell a
        // finished turn from a connection that died before the model said anything.
        emitFrame({ t: 'done' })
        controller.close()
      } catch (err) {
        // On a client-disconnect cancel the stream is already torn down (cancel()
        // settles); only settle + surface here for a timeout / upstream failure.
        if (!cancelled) {
          await gate.finish({ usage, outChars, label })
          if (jobDb && jobId) {
            // OUR OWN TIMEOUT is not the same failure as a dead connection, and treating it as
            // one was expensive: the sweep re-ran the entire turn up to MAX_ATTEMPTS times,
            // each opening a fresh credit gate and spending a full turn's tokens, with nothing
            // from the timed-out attempt reused. A prompt that simply does not fit in
            // CODEGEN_TIMEOUT_MS therefore cost up to 4x and took minutes to reach a terminal
            // error — and re-running it was never going to make it fit.
            //
            // So: hand a timeout to the sweep ONCE (a genuinely stalled upstream can succeed on
            // a second try), then stop and say what actually happened. A dead connection still
            // requeues normally — that is the cancel() path, not this one.
            if (ac.signal.aborted) await requeueTimeoutOnce(jobDb, jobId)
            else await markJobError(jobDb, jobId, err instanceof Error ? err.message : String(err))
          }
          // Say what went wrong ON THE WIRE, then close cleanly. controller.error()
          // here reported nothing at all: the status was long since sent as 200 and
          // the browser only saw the body stop, which it could not distinguish from a
          // successful empty reply.
          const frame = aiErrorFrame(err, '/api/widgets/generate')
          if (emitFrame({ t: 'error', ...frame })) controller.close()
          else controller.error(err instanceof Error ? err : new Error(String(err)))
        }
      } finally {
        clearTimeout(timeout)
      }
    },
    cancel() {
      cancelled = true
      clearTimeout(timeout)
      ac.abort()
      // The consumer went away. This handler is shared by THREE different events — the
      // user pressing Stop, the tab closing, and the network dying — and the stream cannot
      // tell them apart. Requeueing unconditionally meant a Stop re-ran the turn detached,
      // re-charged the gate, and resurrected a turn the client had already retracted from
      // the thread. So: settle whatever was spent (finish is idempotent and never throws),
      // then requeue ONLY if the user did not cancel on purpose.
      //
      // requeueJob also filters on cancelled_at, so a Stop landing between this read and
      // the update still wins; the read just avoids the pointless round trip.
      // waitUntil keeps the Worker alive for the writes.
      const p = gate.finish({ usage, outChars, label }).then(async () => {
        if (!jobDb || !jobId) return
        if (await jobWasCancelled(jobDb, jobId)) return
        await requeueJob(jobDb, jobId)
      })
      event.waitUntil?.(p)
    }
  })
})

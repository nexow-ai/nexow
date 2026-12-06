// One Copilot turn, end to end: bind it to its conversation, run it (a durable server
// run in platform mode, the browser loop otherwise), and settle it whatever happens.
// Part of useCopilot; send() wraps it with the total-by-contract guarantee.

import type { Ref, ComputedRef } from 'vue'
import { beginLayoutCheckpoint, endLayoutCheckpoint } from '~/composables/copilot/useCopilotAppDeps'
import { originId } from '~/sync/outbox'
import { parseModelRef } from '~/ai/models'
import { createPlatformAnthropic } from '~/copilot/copilotPlatformClient'
import { cachedSystem } from '~/codegen/config'
import { addUsage, usageForAnswerDisplay, zeroUsage, type TokenUsage } from '~/codegen/usage'
import { AiStreamInterruptedError, AiUnavailableError, AuthRequiredError, InsufficientCreditsError, isProviderOutOfFunds } from '~/codegen/credits'
import { recordUsage } from '~/composables/account/useUsage'
import { notify } from '~/utils/notify'
import { buildCopilotSystemPrompt, COPILOT_MAX_ROUNDS, COPILOT_PHONE_MAX_ROUNDS, COPILOT_MAX_TOKENS, copilotTuningFor, buildCrewLanePrompt, CREW_LANE_MAX_TOKENS, CREW_MODEL, CREW_TUNING, isCopilotModel, withSpokenTurn } from '~/copilot/copilotContract'
import { COPILOT_COMPACT_AUTO } from '~/copilot/copilotContext'
import { runCopilotAgentLoop, type AnthropicLike, type ToolExecutor } from '~/copilot/copilotAgentLoop'
import { COPILOT_SERVER_TOOLS, copilotClientTools, copilotCrewTool, crewLaneClientTools, makeCopilotExecutor, RUN_AGENTS_TOOL } from '~/copilot/copilotTools'
import { runCopilotCrew } from '~/copilot/copilotCrew'
import { registerLaneStops } from '~/crew/crewStops'
import { assistantText, copilotUid, type CopilotEvent, type CopilotMessage, type CopilotPart, type CopilotAttachment } from '~/copilot/copilotTypes'
import { runningIds, markRunning, markStopped, type CopilotSession } from '~/copilot/copilotSessions'
import { isCloudMode } from '~/sync/mode'
import { createCopilotEventRecorder, crewUsageOf } from '~/copilot/copilotEvents'
import type { CopilotRunErrorCode } from '~/copilot/copilotRun'
import { cancelCopilotRun, startCopilotRun, type CopilotRunRequest } from '~/copilot/copilotRunClient'
import { useCopilotRuns, type MirroredCopilotRun } from '~/composables/copilot/useCopilotRuns'
import type { useCopilotBrowserCalls } from '~/composables/copilot/useCopilotBrowserCalls'
import type { useAiModel, useAiDefaults } from '~/composables/ai/useAiModel'
import type { useCredits } from '~/composables/account/useCredits'
import type { useCopilotPrefs } from '~/composables/copilot/useCopilotPrefs'
import type { useCopilotToolDeps } from '~/composables/copilot/useCopilotToolDeps'
import type { useBuilderProvider } from '~/composables/codegen/useBuilderProvider'
import type { useDashboards } from '~/composables/widgets/useDashboards'
import type { AiMode } from '~/composables/codegen/useApiKey'
import type { CompactOutcome } from './copilotCompaction'
import type { CopilotSendOptions } from '~/composables/copilot/useCopilot'

export interface TurnContext {
  t: (key: string, named?: Record<string, unknown>) => string
  toolDeps: ReturnType<typeof useCopilotToolDeps>
  browserCalls: ReturnType<typeof useCopilotBrowserCalls>
  mode: ComputedRef<AiMode>
  model: ReturnType<typeof useAiModel>['model']
  builder: ReturnType<typeof useBuilderProvider>
  credits: ReturnType<typeof useCredits>
  copilotPrefs: ReturnType<typeof useCopilotPrefs>['prefs']
  activeId: Ref<string | null>
  pending: Ref<CopilotAttachment[]>
  dashboards: ReturnType<typeof useDashboards>
  aiDefaults: ReturnType<typeof useAiDefaults>
  recomputeContext: () => void
  schedulePersist: (session: CopilotSession) => void
  persistSession: (session: CopilotSession) => Promise<void>
  requestConversationTitle: (session: CopilotSession, prompt: string) => void
  releaseStaleLock: (id: string) => boolean
  needsAuthGate: () => boolean
  buildHistory: (upto: CopilotMessage[]) => Array<{ role: 'user' | 'assistant', content: unknown }>
  sessionContextRatio: (s: CopilotSession) => number
  sessionFor: (id: string) => Promise<CopilotSession>
  activeSession: () => CopilotSession
  clearPending: () => void
  appStateContext: (session?: CopilotSession, userMsgId?: string) => string | undefined
  adoptSettledTurn: (s: CopilotSession, run?: MirroredCopilotRun) => Promise<boolean>
  compactSession: (session: CopilotSession, opts?: { auto?: boolean }) => Promise<CompactOutcome>
}

export function createTurnRunner(x: TurnContext) {
  const { t, toolDeps, browserCalls, mode, model, builder, credits, copilotPrefs, activeId, pending, dashboards, aiDefaults, recomputeContext, schedulePersist, persistSession, requestConversationTitle, releaseStaleLock, needsAuthGate, buildHistory, sessionContextRatio, sessionFor, activeSession, clearPending, appStateContext, adoptSettledTurn, compactSession } = x

  /** Live mutation helpers over the last assistant message's timeline — the shared
   *  recorder (also what the server run engine records with), bound to the live
   *  reactive `events` array so delta painting stays an in-place string append. */
  function makeEventSink(session: CopilotSession, assistantMsgId: string) {
    return createCopilotEventRecorder(() => session.messages.value.find((m) => m.id === assistantMsgId)?.events)
  }

  function setAssistantStatus(session: CopilotSession, id: string, s: CopilotMessage['status']) {
    const m = session.messages.value.find((mm) => mm.id === id)
    if (m) m.status = s
  }

  function authGateMessage(): CopilotMessage {
    return {
      id: copilotUid(),
      role: 'assistant',
      events: [{ id: copilotUid(), type: 'auth_gate' }],
      status: 'error',
      createdAt: Date.now()
    }
  }

  async function runSend(text: string, onBind: (b: { session: CopilotSession, assistantId: string }) => void, opts: CopilotSendOptions = {}): Promise<boolean> {
    const body = text.trim()
    const takePending = opts.takePending !== false
    if (!body && (!takePending || pending.value.length === 0)) return false
    // The TARGET conversation: the one on screen, or the one the caller named (Kwami's
    // own thread). Busy blocks a second turn into the SAME conversation while one is
    // running. To run another in parallel the user opens a New chat first.
    //
    // A REFUSAL, not a no-op. The composer has already dissolved the text and cleared
    // itself by the time send() runs, so returning silently is the user watching their
    // message vanish into nothing at all — no bubble, no error, no way to tell whether
    // it was sent. Say so, and report it so the text can go back where they typed it.
    const targetId = opts.conversationId ?? activeId.value
    if (targetId && runningIds.has(targetId) && !releaseStaleLock(targetId)) {
      if (!opts.conversationId) {
        notify({ level: 'info', title: t('copilot.busyTitle'), description: t('copilot.busyBody'), record: false, force: true })
      }
      return false
    }

    // Bind this run to its conversation NOW, up front. Everything below writes into
    // `session` (captured), so if the user starts a new chat or opens another thread
    // mid-run, this one keeps streaming into its own transcript. A named conversation
    // that isn't loaded is read from storage first — sending into an empty session
    // would ship the model a history of nothing.
    const session = opts.conversationId ? await sessionFor(opts.conversationId) : activeSession()
    const stopEpoch = session.stopEpoch ?? 0
    // Nearly full: fold the old turns away BEFORE this question is appended, so the
    // summary card lands above it in the timeline rather than between the user and the
    // answer. Single-shot and tolerated — a compaction that fails or is declined just
    // means this turn goes out on the full history, which still works.
    if (sessionContextRatio(session) >= COPILOT_COMPACT_AUTO) {
      const outcome = await compactSession(session, { auto: true }).catch((): CompactOutcome => 'failed')
      // Stop pressed during the fold cancels the SEND too, not just the fold — the
      // compaction is the first thing the turn did, and there is no bubble yet, so
      // carrying on would run the turn the user just cancelled. Refusing here hands
      // their text back to the composer (see send()).
      if (outcome === 'aborted') return false
    }
    if ((session.stopEpoch ?? 0) !== stopEpoch) return false
    markRunning(session.id)

    const parts: CopilotPart[] = [
      ...(takePending ? pending.value.map((attachment): CopilotPart => ({ type: 'attachment', attachment })) : []),
      ...(body ? [{ type: 'text', text: body } as CopilotPart] : [])
    ]
    const userMsg: CopilotMessage = {
      id: copilotUid(),
      role: 'user',
      parts,
      createdAt: Date.now(),
      ...(opts.via ? { via: opts.via } : {})
    }
    // True only on the conversation's very first user turn — checked BEFORE userMsg is
    // appended below, so it can only ever be true once per session's lifetime (every
    // later send sees its own prior user message and skips this).
    const isFirstTurn = !!body && !session.messages.value.some((m) => m.role === 'user')

    // Stamp a matching quick-reply on the most recent unanswered ask so the pick
    // stays checked in the timeline after this turn.
    if (body) {
      outer: for (let mi = session.messages.value.length - 1; mi >= 0; mi--) {
        const msg = session.messages.value[mi]!
        if (msg.role !== 'assistant' || !msg.events?.length) continue
        for (let ei = msg.events.length - 1; ei >= 0; ei--) {
          const ev = msg.events[ei]!
          if (ev.type !== 'tool' || !ev.ask?.options?.length || ev.ask.selected) continue
          if (ev.ask.options.includes(body)) {
            ev.ask = { ...ev.ask, selected: body }
          }
          break outer
        }
      }
    }

    if (needsAuthGate()) {
      markStopped(session.id)
      session.messages.value = [...session.messages.value, userMsg, authGateMessage()]
      session.status.value = 'error'
      clearPending()
      // Accepted: the message IS on screen, above a gate that says what it needs.
      return true
    }

    const assistantMsg: CopilotMessage = { id: copilotUid(), role: 'assistant', events: [], status: 'running', createdAt: Date.now() }
    session.messages.value = [...session.messages.value, userMsg, assistantMsg]
    // Both halves the outer guarantee needs now exist: which conversation this turn
    // owns, and which bubble in it. Reported HERE — the FIRST line after the spinner
    // is on screen — so every statement from this point on is covered. The gap between
    // painting a spinner and reaching the run's own try is exactly where a freeze hides.
    onBind({ session, assistantId: assistantMsg.id })
    if (takePending) clearPending()
    session.status.value = 'streaming'
    // A spoken turn may run on a quicker model and dial than the picker's (Kwami's
    // "quick replies"). Only Claude takes a Claude id: private mode on another provider
    // keeps the picker's model. Read HERE, after the bubble is bound — the first prefs
    // read is inside the window send()'s rescue covers.
    const turnModel = opts.model && isCopilotModel(opts.model) && (mode.value !== 'private' || builder.isClaude.value) ? opts.model : model.value
    const turnReasoning = opts.reasoningLevel ?? copilotPrefs.value.reasoningLevel
    session.reasoningLevel = turnReasoning
    // Where the user is, as of this turn — only when the model can act on the app.
    // Rides on the user turn (not the cached system prompt; see appStateSummary), so it
    // is stamped onto the message before the history is built and the turn persisted.
    // Read HERE (after the bubble is bound) for the same reason as the prefs above.
    const appEnabled = copilotPrefs.value.appEnabled !== false
    const context = appEnabled ? appStateContext(session, userMsg.id) : undefined
    if (context) {
      userMsg.context = context
      const live = session.messages.value.find((m) => m.id === userMsg.id)
      if (live) live.context = context
    }
    // Persist the user turn immediately so the conversation is in History from the
    // first message — even if it's still building when the user walks away from it.
    void persistSession(session)
    // Name the chat from its opening message — fire-and-forget, in parallel with the
    // turn itself (see requestConversationTitle) rather than blocking it.
    if (isFirstTurn) requestConversationTitle(session, body)

    const controller = new AbortController()
    session.controller = controller
    session.remoteRunId = null
    markRunning(session.id)
    let usage = zeroUsage()
    // Flipped by the first onUsage callback — see the measurement note there.
    let firstRound = true
    // Wall-clock for the WHOLE turn (every round of the tool loop) — what the user
    // actually waits, shown next to the tokens it spent.
    const startedAt = Date.now()
    // Platform mode executes the turn as a durable SERVER run (see ~/copilot/copilotRun.ts):
    // the loop, its tools and the settled answer all live server-side, this tab only
    // streams the steps. `detached` is set when this tab's stream ended before the turn
    // did — the turn is still running; the run mirror takes over painting it.
    //
    // CLOUD STORAGE ONLY. A server run sees the account through its user_docs rows —
    // screens, widgets, wires — and persists the settled turn there too. In privacy
    // mode (storage 'local') those rows do not exist: the run answered "no active
    // screen" for a canvas full of widgets, and would have written the conversation
    // to the cloud the user opted out of. Those turns run the browser loop instead,
    // whose tools read the local stores (platform credits still relay through
    // /api/copilot/stream).
    const serverRun = mode.value === 'platform' && isCloudMode()
    // Whether a copilot_runs row exists for this turn. Only then does the server write
    // the turn's usage event; a server run that never started falls back to the
    // browser loop, and that turn's usage is recorded here like any browser turn.
    let ranOnServer = false
    let detached = false
    await toolDeps.ensureConnectionsLoaded().catch(() => {})

    /** Append an event to THIS turn's message (the timeline the UI paints). */
    const pushEvent = (event: CopilotEvent) =>
      session.messages.value.find((m) => m.id === assistantMsg.id)?.events?.push(event)
    /** Mark the turn failed with one explanatory line. */
    const failTurn = (message: string) => {
      pushEvent({ id: copilotUid(), type: 'error', message })
      setAssistantStatus(session, assistantMsg.id, 'error')
      session.status.value = 'error'
    }

    try {
      // INSIDE the try on purpose. Both used to run after `status = 'streaming'` and
      // before it, so a throw from either (buildHistory walks every prior turn's
      // content, including attachments) escaped send() with the session pinned to
      // 'streaming' and the assistant message pinned to 'running' — a Copilot frozen
      // mid-thought with nothing on screen to explain it and no way back but a reload.
      const history = buildHistory(session.messages.value.filter((m) => m.id !== assistantMsg.id))
      const { onEvent, onProgress, onCrew } = makeEventSink(session, assistantMsg.id)
      // ROUND ONE ONLY is the context measurement: its input is exactly system +
      // history, the conversation as it stood when the user hit send. Later rounds
      // carry the turn's own tool traffic, which is discarded when the turn ends
      // (buildHistory keeps only the answer text), so counting them would report a
      // prompt size that never existed.
      const onUsage = (u: TokenUsage, first = firstRound) => {
        if (first && firstRound) {
          firstRound = false
          const idx = session.messages.value.findIndex((m) => m.id === assistantMsg.id)
          session.contextTokens.value = u.inputTokens + u.cacheReadTokens + u.cacheWriteTokens
          session.contextAt.value = idx >= 0 ? idx : session.messages.value.length
          recomputeContext()
        }
        usage = addUsage(usage, u)
      }
      const scope = {
        connectors: copilotPrefs.value.connectorsEnabled,
        widgets: copilotPrefs.value.widgetsEnabled,
        trading: copilotPrefs.value.tradingEnabled,
        app: appEnabled
      }

      const runLocalLoop = async () => {
        // Browser-owned loop: an own-key model talks to its provider directly (Claude,
        // DeepSeek, Grok, OpenRouter); a Nexow model relays each round through
        // /api/copilot/stream. Used for private mode and as a fallback when the durable
        // run cannot even start.
        // A crew needs a direct connection to the model: the platform relay
        // (/api/copilot/stream) is one credit-gated POST per round, and eight lanes
        // would run into the codegen rate limit. The user's own key talks direct.
        const direct = mode.value === 'private'
        const client = direct ? await builder.createPrivateClient() : createPlatformAnthropic()
        const connectionsSummary = toolDeps.connectionsSummary()
        // The widget list lives in the turn's <app_state> block when the app group is
        // on — in the cached system prompt it re-wrote the cache on every screen switch.
        const widgetsSummary = context ? '' : toolDeps.widgetsSummary()
        const system = withSpokenTurn(cachedSystem(buildCopilotSystemPrompt({
          connectionsSummary,
          widgetsSummary,
          tradingEnabled: copilotPrefs.value.connectorsEnabled && copilotPrefs.value.tradingEnabled,
          crew: direct,
          app: appEnabled
        })), opts.spoken)
        const tuning = copilotTuningFor(turnModel, turnReasoning)
        const baseTools = makeCopilotExecutor(toolDeps.buildDeps({ app: appEnabled, signal: controller.signal, conversationId: session.id }), { onProgress })
        // "Undo that" after this turn restores the layout as it was before it.
        beginLayoutCheckpoint(session.id)
        // Claude lanes run on the crew model; another provider's lanes run on the model
        // the user picked there (a Claude id would mean nothing to it).
        const claudeLanes = mode.value !== 'private' || builder.isClaude.value
        const executeTool: ToolExecutor = async (name, input, toolUseId) => {
          if (name !== RUN_AGENTS_TOOL) return baseTools(name, input, toolUseId)
          const stops = registerLaneStops(toolUseId)
          try {
            return await runCopilotCrew({
              toolUseId,
              input,
              client: client as unknown as AnthropicLike,
              model: claudeLanes ? CREW_MODEL : turnModel,
              tuning: claudeLanes ? CREW_TUNING : tuning,
              system: cachedSystem(buildCrewLanePrompt({ connectionsSummary, widgetsSummary })),
              serverTools: copilotPrefs.value.webSearch ? COPILOT_SERVER_TOOLS : [],
              clientTools: crewLaneClientTools(scope),
              makeExecutor: (_laneId, laneProgress) => makeCopilotExecutor(toolDeps.buildDeps(), { onProgress: laneProgress }),
              onOp: (op) => onCrew(toolUseId, op),
              signal: controller.signal,
              laneSignal: (laneId) => stops.signalFor(laneId),
              maxTokens: CREW_LANE_MAX_TOKENS
            })
          } finally {
            stops.release()
          }
        }
        try {
          await runCopilotAgentLoop({
            client: client as unknown as AnthropicLike,
            model: turnModel,
            maxTokens: COPILOT_MAX_TOKENS,
            thinking: tuning.thinking,
            outputConfig: tuning.outputConfig,
            system,
            messages: history,
            serverTools: copilotPrefs.value.webSearch ? COPILOT_SERVER_TOOLS : [],
            clientTools: direct ? [...copilotClientTools(scope), copilotCrewTool()] : copilotClientTools(scope),
            executeTool,
            onEvent,
            onUsage: (u) => onUsage(u),
            maxRounds: COPILOT_MAX_ROUNDS,
            phoneMaxRounds: COPILOT_PHONE_MAX_ROUNDS,
            signal: controller.signal
          })
        } finally {
          endLayoutCheckpoint(session.id)
        }
      }

      if (serverRun) {
        // The server owns this turn from here. What goes up is everything it needs to
        // run with no browser: the Anthropic-shaped history, the user turn as it sits
        // in the doc (so a settle can recreate it), the dial, and which screen the user
        // is looking at (where create_widget lands). Images ride in the history only —
        // the doc copy is stripped, exactly as the cloud sanitizer strips it.
        const active = dashboards.activeDashboard.value
        const request: CopilotRunRequest = {
          conversationId: session.id,
          turnId: assistantMsg.id,
          model: turnModel,
          reasoningLevel: turnReasoning,
          webSearch: copilotPrefs.value.webSearch,
          scope,
          history,
          userText: body,
          userMessage: stripHeavyAttachments(userMsg),
          activeScreenId: active?.id,
          workspaceId: dashboards.activeWorkspaceId.value,
          ...(opts.spoken ? { spoken: opts.spoken } : {}),
          // generate_media without a model runs the user's defaults (Nexow ones only).
          mediaModels: {
            image: parseModelRef(aiDefaults.image.value).model,
            video: parseModelRef(aiDefaults.video.value).model
          },
          // This tab can answer the app tools' browser calls; the server offers the
          // app group only when a client says so (an older tab never could).
          ...(appEnabled ? { browserTools: true, originTab: originId(), ...(context ? { context } : {}) } : {})
        }
        try {
          let streamRunId = ''
          const end = await startCopilotRun(request, {
            onRun: (runId) => {
              ranOnServer = true
              if (controller.signal.aborted) { void cancelCopilotRun(runId); return }
              streamRunId = runId
              session.remoteRunId = runId
              const turn = session.messages.value.find((m) => m.id === assistantMsg.id)
              if (turn) turn.runId = runId
            },
            onFrame: (frame) => {
              if (frame.type === 'event') onEvent(frame.ev)
              else if (frame.type === 'progress') {
                onProgress(frame.toolUseId, frame.patch)
                // The server asks this tab to carry something out (an app tool, the
                // user's yes) — or stopped waiting for it.
                if (frame.patch.browserCall) browserCalls.handle(frame.patch.browserCall, frame.toolUseId)
                else if (frame.patch.browserCall === null && streamRunId) browserCalls.cleared(streamRunId, frame.toolUseId)
              }
              else if (frame.type === 'crew') onCrew(frame.toolUseId, frame.op)
              else if (frame.type === 'usage') onUsage(frame.usage, frame.first)
            }
          }, { signal: controller.signal })

          if (end.kind === 'detached') {
            // The connection ended, the turn did not: it is checkpointed on the server
            // and either finishes there within the grace or is resumed by the sweep. Keep
            // the bubble running and hand it to the mirror — a user who closes a laptop
            // lid mid-answer must find the answer, not an "interrupted" card.
            detached = true
            useCopilotRuns().refreshNow()
            return true
          }
          if (end.kind === 'already-ran') {
            // A retried POST for a turn the server already finished: the answer is in
            // the doc.
            detached = true
            void adoptSettledTurn(session)
            return true
          }
          if (end.kind === 'error') {
            if (end.frame.code === 'insufficient_credits') failTurn(t('copilot.needCreditsInline'))
            else failTurn(runErrorMessage(end.frame.code, end.frame.message))
            return true
          }
          usage = end.usage.usage
        } catch (err) {
          if (
            err instanceof InsufficientCreditsError
            || err instanceof AuthRequiredError
            || err instanceof AiUnavailableError
          ) throw err
          // The durable run never started (no service-role client, insert failed,
          // platform codegen off). Falling back keeps Copilot usable instead of
          // painting that as "the AI service is temporarily unavailable".
          console.warn('[nexow] copilot durable run failed to start — falling back', err)
          await runLocalLoop()
        }
      } else {
        await runLocalLoop()
      }
      // The loop finished — but "finished" is not the same as "answered". A turn that
      // emitted no event at all produced nothing to read, and marking it done painted a
      // blank COPILOT block the user could neither understand nor retry. That happens
      // when the stream dies before the first token; the transport raises it in platform
      // mode, and this covers the BYOK path (and any future silent early return).
      const produced = session.messages.value.find((m) => m.id === assistantMsg.id)?.events?.length ?? 0
      if (!produced) {
        failTurn(t('copilot.streamInterruptedInline'))
      } else {
        setAssistantStatus(session, assistantMsg.id, 'done')
        session.status.value = 'ready'
      }
    } catch (err) {
      if (controller.signal.aborted) {
        pushEvent({ id: copilotUid(), type: 'interrupted' })
        if (session.remoteRunId) {
          // Keep the durable run locked and mirrored until the server acknowledges a
          // terminal state. An in-flight external mutation may still finish.
          detached = true
        } else {
          setAssistantStatus(session, assistantMsg.id, 'done')
          session.status.value = 'ready'
        }
      } else if (err instanceof InsufficientCreditsError) {
        // Platform mode, out of credits: point to the top-up / upgrade path.
        failTurn(t('copilot.needCreditsInline'))
      } else if (err instanceof AuthRequiredError) {
        pushEvent({ id: copilotUid(), type: 'auth_gate' })
        setAssistantStatus(session, assistantMsg.id, 'error')
        session.status.value = 'error'
      } else if (isProviderOutOfFunds(err)) {
        // BYOK mode: the key is the USER's, so their own Anthropic account is empty.
        // Here the provider is right — just say it in words, not as a raw 400 blob.
        failTurn(t('copilot.ownKeyOutOfCreditsInline'))
      } else if (err instanceof AiUnavailableError) {
        // The PROVIDER is down / out of funds / rate-limiting — not the user's problem
        // and not their credits (nothing was charged). Say so plainly instead of
        // relaying "your credit balance is too low", which means the operator's account.
        failTurn(t(err.rateLimited ? 'copilot.aiRateLimitedInline' : 'copilot.aiUnavailableInline'))
      } else if (err instanceof AiStreamInterruptedError) {
        // The stream ended before the answer did. Nothing was charged and there is
        // nothing to fix — say that instead of leaking 'ai_stream_interrupted'.
        failTurn(t('copilot.streamInterruptedInline'))
      } else {
        failTurn(t('copilot.error', { msg: err instanceof Error ? err.message : String(err) }))
      }
    } finally {
      session.controller = null
      // A detached turn keeps its lock: it is still running, on the server, and the
      // mirror (not this finally) settles it. Everything below is about a turn that
      // ended here.
      if (!detached) {
        session.remoteRunId = null
        markStopped(session.id)
      }
      // Platform mode just settled credits server-side — sync the displayed balance.
      if (mode.value === 'platform') credits.refresh()
      // Stamp the turn's cost onto the message here, not on the success path: a turn
      // that errored or was stopped mid-flight still spent the tokens it spent.
      const turn = detached ? undefined : session.messages.value.find((m) => m.id === assistantMsg.id)
      if (turn) {
        turn.durationMs = Date.now() - startedAt
        const stamped = usageForAnswerDisplay(
          usage.inputTokens + usage.outputTokens > 0 ? usage : null,
          assistantText(turn)
        )
        if (stamped) turn.usage = stamped
        // Last-resort settle. Every branch above already resolves the turn, but a throw
        // from anywhere unforeseen (or a future edit) must not be able to leave it
        // 'running': that is a spinner that never stops, a composer that stays locked
        // behind isStreaming, and no error anywhere to say why. Keyed on the turn still
        // being running right now, so it cannot clobber a real done/error status.
        if (turn.status === 'running') {
          failTurn(t('copilot.streamInterruptedInline'))
        }
      }
      if (!detached && usage.inputTokens + usage.outputTokens > 0) {
        session.usage.value = addUsage(session.usage.value, usage)
        // A server run wrote its own usage event (Account → Usage) when it settled;
        // recording it here too would count the turn twice.
        if (!ranOnServer) void recordUsage({ kind: 'copilot', mode: mode.value, model: turnModel, label: body || t('copilot.untitled'), usage })
      }
      // The crew's lanes ran on their own model; on a browser turn they are recorded
      // as their own usage row (a server run writes that row itself).
      const crewUsage = !detached && !ranOnServer ? crewUsageOf(turn?.events) : undefined
      if (crewUsage && crewUsage.inputTokens + crewUsage.outputTokens > 0) {
        const laneModel = mode.value !== 'private' || builder.isClaude.value ? CREW_MODEL : model.value
        void recordUsage({ kind: 'copilot', mode: mode.value, model: laneModel, label: `${body || t('copilot.untitled')} · crew`, usage: crewUsage })
      }
      if (!detached) schedulePersist(session)
    }
    return true
  }

  /** What a server-run failure code says to the user (the server's own wording is
   *  the fallback for codes this build does not know). */
  function runErrorMessage(code: CopilotRunErrorCode | string, message?: string): string {
    switch (code) {
      case 'insufficient_credits': return t('copilot.needCreditsInline')
      case 'ai_unavailable': return t('copilot.aiUnavailableInline')
      case 'ai_rate_limited': return t('copilot.aiRateLimitedInline')
      case 'timeout': return t('copilot.runTimeoutInline')
      case 'interrupted': return t('copilot.streamInterruptedInline')
      default: return t('copilot.error', { msg: message || code })
    }
  }

  /** The user turn as the server should store it: attachments without their inline
   *  data (the cloud sanitizer's rule — the model already has them in the history). */
  function stripHeavyAttachments(m: CopilotMessage): CopilotMessage {
    const copy = JSON.parse(JSON.stringify(m)) as CopilotMessage
    for (const part of copy.parts ?? []) {
      if (part.type === 'attachment' && part.attachment.url.length > 2048) part.attachment.url = ''
    }
    return copy
  }

  return runSend
}

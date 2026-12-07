// One widget chat turn: append it, stream the reply, and commit a build as a new version,
// handing over to a server-side build when the turn outlives its stream. Part of
// useWidgetChat; send() wraps it with the one-at-a-time guarantee and the queue drain.

import { notify } from '~/utils/notify'
import { sanitizeCode } from '~/composables/codegen/useWidgetAI'
import { attachmentBlocks, saveAttachmentsToWidget, toChatAttachment } from '~/composables/widgets/useWidgetChatAttachments'
import { aiFailureDetail, AiStreamInterruptedError, AiUnavailableError, AuthRequiredError, BuildContinuesError, CodegenOutputTruncatedError, InsufficientCreditsError } from '~/codegen/credits'
import { totalTokens, usageForAnswerDisplay } from '~/codegen/usage'
import { buildChatTurnParts, parseAssistantOptions, lintWidgetCode } from '~/codegen/widgetPrompt'
import { CONTEXT_COMPACT_AUTO, estimateContextTokens } from '~/codegen/aiContext'
import { turnModel } from '~/codegen/config'
import { setWidgetApiSpec, type WidgetChatMessage } from '~/widgets/db'
import { ENTRY_PATH, entryCode } from '~/widgets/files'
import { sanitizeTree } from '~/codegen/sanitize'
import { hasLocalBuildResume, type LocalBuildResume } from '~/widgets/buildResume'
import { widgetCollabId } from '~/sync/collabRouting'
import { claimCollabBuild, releaseCollabBuild } from '~/sync/collabClaim'
import type { TeamMode } from '~/codegen/teamMode'
import type { useWidgetChatAttachments } from '~/composables/widgets/useWidgetChatAttachments'
import type { useWidgetChatPrefs } from '~/composables/widgets/useWidgetChatPrefs'
import type { useWidgetAI } from '~/composables/codegen/useWidgetAI'
import type { useWidgetBuildState } from '~/composables/widgets/useWidgetBuildJobs'
import type { useWidgetVersions } from '~/composables/widgets/useWidgetVersions'
import type { useApiKey } from '~/composables/codegen/useApiKey'
import type { composerState } from '~/widgets/chatComposerState'
import type { useWidgetGeneration } from '~/composables/codegen/useWidgetGeneration'
import type { CompactOutcome, createChatCompaction } from './chatCompaction'
import type { createChatTurnContext } from './chatTurnContext'
import { uid, authorStamp, translate } from './chatHelpers'

const CUT_OFF_FALLBACK = 'The connection to the build was cut off before it finished, so nothing it had written was saved as a version. Retry to continue from where it stopped.'

/** What a turn may be sent with, beyond its text. */
export interface SendOptions {
  auto?: boolean
  /** Sent by the Copilot on the user's behalf (stamped on the user turn). */
  via?: 'copilot'
  plan?: boolean
  mentionedFiles?: string[]
  resume?: LocalBuildResume
  /** The turn is the user's queue sent as ONE parallel turn: how many requests it holds. */
  batch?: number
  /** Overrides the Turbo button for this turn (a parallel queue always runs as a team). */
  team?: TeamMode
  /** The turn reached the thread (its user message is on screen). A send that resolves
   *  without calling this was refused before it began. */
  onStarted?: () => void
}

export interface ChatTurnContext {
  widgetId: () => string
  chatMessages: ReturnType<typeof useWidgetGeneration>['chatMessages']
  generating: ReturnType<typeof useWidgetGeneration>['generating']
  activeTurnId: ReturnType<typeof useWidgetGeneration>['activeTurnId']
  thinking: ReturnType<typeof useWidgetGeneration>['thinking']
  liveEvents: ReturnType<typeof useWidgetGeneration>['events']
  ai: ReturnType<typeof useWidgetAI>
  versions: ReturnType<typeof useWidgetVersions>
  prefs: ReturnType<typeof useWidgetChatPrefs>['prefs']
  builds: ReturnType<typeof useWidgetBuildState>
  aiModel: ReturnType<typeof useApiKey>['model']
  aiMode: ReturnType<typeof useApiKey>['mode']
  attachments: ReturnType<typeof useWidgetChatAttachments>
  mode: ReturnType<typeof composerState>['mode']
  ackTurn: (turnId: string, versionId?: string) => Promise<void>
  followContinuedBuild: (jobId: string, asstId: string, startedAt: number) => void
  livePartialText: () => string
  patch: (id: string, changes: Partial<WidgetChatMessage>) => void
  persist: (opts?: { replace?: boolean }) => void
  recentIssues: (activeVersionId: string | null) => Promise<string[]>
  refreshBuildMirrorBeforeErrorCard: () => Promise<void>
  asPriorTurn: ReturnType<typeof createChatCompaction>['asPriorTurn']
  threadContextRatio: ReturnType<typeof createChatCompaction>['threadContextRatio']
  compactThread: ReturnType<typeof createChatCompaction>['compactThread']
  turnContext: ReturnType<typeof createChatTurnContext>['turnContext']
  publishBuiltApi: ReturnType<typeof createChatTurnContext>['publishBuiltApi']
}

export function createChatTurnRunner(x: ChatTurnContext) {
  const { widgetId, chatMessages, generating, activeTurnId, thinking, liveEvents, ai, versions, prefs, builds, aiModel, aiMode, attachments, mode, ackTurn, followContinuedBuild, livePartialText, patch, persist, recentIssues, refreshBuildMirrorBeforeErrorCard, asPriorTurn, threadContextRatio, compactThread, turnContext, publishBuiltApi } = x

  /** Send one user message: append the turn, stream the assistant reply, and — if the
   *  model built the widget — persist it as a new version. Resolves to whether a new
   *  version was written (so the host can react, e.g. auto-title on the first build). */
  async function runTurn(text: string, opts?: SendOptions): Promise<{ builtVersion: boolean } | null> {
    const t = text.trim()
    // One turn at a time — including a detached background build for this widget.
    if (!t || generating.value || builds.value[widgetId()]) return null
    // A COMPILED copy cannot be iterated on: there is no build history for the agent to
    // work from and no source its author agreed to hand over. Refused before the request
    // is billed, not after — a turn that can never commit its result must not be paid for.
    //
    // The refresh is tolerated, not required. It reads storage, so on a flaky phone it
    // can reject — and rejecting HERE, before a single message is on screen, meant the
    // user tapped Send and absolutely nothing happened: no bubble, no error, no spinner,
    // just a composer that had eaten their text. The read-only gate below then runs on
    // whatever the panel already has, which is the record it is currently rendering.
    try {
      await versions.refresh()
    } catch (err) {
      console.warn('[nexow] widget chat could not refresh versions — sending against the loaded record', err)
    }
    // SAY SO. This refusal is permanent for this widget (a compiled copy never becomes
    // editable), and returning silently made the composer look broken: the text vanished,
    // no bubble appeared, and nothing on screen explained why. The caller restores the
    // draft; this says what happened.
    if (versions.readOnly.value) {
      notify({
        level: 'warn',
        source: 'widgets',
        title: translate('widget.chat.readOnlyTitle', 'This widget cannot be edited'),
        description: translate(
          'widget.chat.readOnlyBody',
          'It is a compiled copy — duplicate it to build on top of it.'
        )
      })
      return null
    }

    // ONE BUILD AT A TIME PER WIDGET, ACROSS COLLABORATORS.
    //
    // Two concurrent builds both append a version (harmless — versions are
    // append-only) but both then set `activeVersionId` on the widget head, which
    // is last-writer-wins on a single field. One person's build silently loses
    // its active pointer AFTER both of them spent credits. So a shared screen
    // takes a short, expiring claim first; the loser's message still lands as a
    // chat turn (it is part of the conversation either way) but launches no
    // build, and is told who is working.
    // NEARLY FULL: fold the old turns away BEFORE this question is appended, so the
    // summary card lands above it in the transcript rather than between the user and the
    // answer. Single-shot and tolerated — a fold that fails or is declined just means
    // this turn goes out on the full history, which still works.
    if (threadContextRatio() >= CONTEXT_COMPACT_AUTO) {
      const outcome = await compactThread({ auto: true }).catch((): CompactOutcome => 'failed')
      // Stop pressed during the fold cancels the SEND too: there is no bubble yet, so
      // carrying on would run the very turn the user just cancelled. The caller restores
      // the draft on a null return, exactly as for the other refusals above.
      if (outcome === 'aborted') return null
    }

    const collabSession = widgetCollabId(widgetId())
    if (collabSession) {
      const claim = await claimCollabBuild(collabSession, widgetId())
      if (!claim.won) {
        notify({
          level: 'info',
          source: 'widgets',
          title: translate('collab.canvas.turnBusy', 'Someone else is building this widget.')
        })
        return null
      }
    }

    // The files staged on the composer ride THIS turn. They stay staged until the
    // turn settles cleanly, so a failed/interrupted build can be retried with the
    // same screenshot instead of silently losing it (the bytes only live here).
    const staged = attachments.staged.value.slice()
    // This turn's IDEMPOTENCY KEY. Stamped on both messages and sent to the server so:
    //  * Stop can cancel the turn by key (the client never learns the job id), instead of
    //    the server guessing from a stream cancel that it shares with tab-close;
    //  * a server-side rescue can recognize a turn it already persisted, instead of
    //    appending a duplicate version and a duplicate reply and charging twice.
    const turnId = uid()
    // WHO and WHEN, stamped at send time and never rewritten. A thread stops being
    // single-author the moment the widget is published and someone else iterates on it,
    // and a transcript that cannot say who spoke credits the whole conversation to
    // whoever forked it last. Absent when signed out / in privacy mode — honest, because
    // there is no account to attribute the turn to.
    const author = authorStamp()
    const sentAt = Date.now()
    const userMsg = {
      id: uid(),
      role: 'user' as const,
      content: t,
      at: sentAt,
      ...(author ? { author } : {}),
      turnId,
      // An app-sent turn (runtime auto-repair) is flagged so the transcript renders
      // it as a system chip, never as something the user typed.
      ...(opts?.auto ? { auto: true } : {}),
      ...(opts?.via ? { via: opts.via } : {}),
      ...(staged.length ? { attachments: staged.map(toChatAttachment) } : {})
    }
    // If this reply matches a quick-reply on the last unanswered ask, stamp the
    // pick onto that assistant turn so the choice stays checked in the transcript.
    const prior = chatMessages.value
    let stamped: typeof prior = prior
    for (let i = prior.length - 1; i >= 0; i--) {
      const m = prior[i]!
      if (m.role !== 'assistant' || !m.options?.length || m.selectedOption) continue
      if (m.options.includes(t)) {
        stamped = prior.map((msg, idx) => (idx === i ? { ...msg, selectedOption: t } : msg))
      }
      break
    }
    const asstId = uid()
    chatMessages.value = [
      ...stamped,
      userMsg,
      // pendingSince stamps when this turn took ownership of the thread, so hydrate()
      // can tell a live turn from a bubble abandoned by a crashed/unmounted one.
      // The assistant turn carries the same author: it records whose session (and whose
      // spend) produced this build, which is what a remixed thread needs in order to show
      // who was driving each stretch of the conversation.
      {
        id: asstId,
        role: 'assistant',
        content: '',
        at: sentAt,
        ...(author ? { author } : {}),
        turnId,
        pending: true,
        pendingSince: Date.now()
      }
    ]
    // The live turn, so stop() can tell the server this Stop was deliberate. Shared
    // state, so it survives this panel unmounting mid-build (see WidgetGeneration).
    activeTurnId.value = turnId
    opts?.onStarted?.()
    // Persist the user turn NOW (persist drops the pending placeholder): if the
    // tab/device dies mid-build, the conversation survives the reload — hydrate()
    // then offers an "interrupted, retry" card instead of a blank widget.
    persist()

    // Wall-clock for THIS turn: what the user actually waits, so the cost of turning
    // reasoning on is visible next to the tokens it spent.
    const startedAt = Date.now()
    // The prose streamed so far — what is on screen when the user reaches for Stop.
    // A local string, not a per-chunk patch of the messages array (which re-rendered the
    // whole thread per token); the transcript paints the live turn from the timeline.
    let partialText = ''
    // Whether the request actually left. The catch below reads a settled-but-error-free
    // AI layer as "the user pressed Stop" and retracts the turn — true only once a turn
    // is in flight. Before that the same state means the turn died while being ASSEMBLED,
    // and retracting the user's message for it would delete what they typed.
    let started = false
    /**
     * What a turn that FAILED keeps: the timeline it streamed (prose, reasoning, every tool
     * row and agent log — the AI layer settles it on the way out) and its reasoning. Error
     * cards used to be painted over all of it with `content: ''`, so a build that worked for
     * an hour and then hit an upstream error showed nothing but the error. Only once the turn
     * STARTED: before that, the live state still holds the previous turn. `resumable`: a
     * platform turn's work is also saved on its job, and Retry continues it.
     */
    const kept = (): Partial<WidgetChatMessage> => {
      if (!started) return {}
      const events = liveEvents?.value?.length ? liveEvents.value.slice() : undefined
      return {
        ...(events ? { events } : {}),
        ...(thinking.value.trim() ? { thinking: thinking.value } : {}),
        ...(aiMode.value === 'platform' || hasLocalBuildResume(turnId) ? { resumable: true } : {})
      }
    }

    // EVERYTHING from here to the end of the turn is inside the try, because everything
    // here can throw and the `pending: true` placeholder appended above is already on
    // screen. A throw that escapes send() strands it forever: the composer looks idle
    // (`sending` is false), and hydrate() then refuses to touch the thread for the rest
    // of the session ("a real local pending turn owns the thread"), so no ping, remote
    // update or background build can ever repair the panel — only a reload. The context
    // block below had already been pulled in for exactly this reason; buildChatTurn,
    // recentIssues and attachmentBlocks were still outside it.
    try {
      // Build the model context exactly like one-shot generation: capability cards for
      // every venue + authoritative briefs and reference-doc index for the venues this
      // message (and the current code) plausibly targets. Only the CURRENT user turn
      // carries this heavy context; earlier turns replay as plain text.
      //
      // This whole block used to run OUTSIDE the try below, so a failure here escaped
      // send() and left the `pending: true` placeholder appended above stranded
      // forever: the composer looked idle (`sending` is false), and hydrate() then
      // refused to touch the thread for the rest of the session ("a real local pending
      // turn owns the thread"), so no ping or remote update could repair the panel.
      // connectedVenueBriefs reaches a lazy import.meta.glob chunk, which rejects when
      // offline or after a redeploy (stale chunk hash) — i.e. this is routine.
      // Context is an OPTIMIZATION, never a precondition: degrade to none and build.
      //
      // On top of the automatic match, the venues the user PINNED from the composer's
      // connections picker are always included — that pick is an explicit instruction,
      // and it is the only way a keyless venue (no stored credential, so invisible to
      // the connected-venue scan) can contribute its docs at all.
      // Attached files a widget can HOLD (images, video, PDF, Word, Excel) join its own
      // files FIRST, so the base the turn reads below already has their pointers: the
      // build can show them (ctx.embed.file) and its commit keeps them. A file that can't
      // be stored still reaches the model as before.
      let turnFiles = staged
      if (staged.some((a) => a.file && !a.assetPath)) {
        const { saved, failed } = await saveAttachmentsToWidget(widgetId(), staged)
        turnFiles = saved
        if (saved.some((a) => a.assetPath)) {
          const byId = new Map(saved.map((a) => [a.id, a]))
          chatMessages.value = chatMessages.value.map((m) => (m.id === userMsg.id && m.attachments
            ? { ...m, attachments: m.attachments.map((x) => (byId.get(x.id)?.assetPath ? { ...x, assetPath: byId.get(x.id)!.assetPath } : x)) }
            : m))
          // Re-staged with their paths, so a retry of this turn doesn't save them again.
          attachments.restage(saved)
        }
        if (failed.length) {
          notify({ level: 'warn', source: 'widgets', title: translate('files.chat.notSaved', 'Some files could not be kept in the widget — the AI still sees them.') })
        }
      }
      const { pinned, currentCode, currentFiles, providersWithBriefs, docIndex } = await turnContext(t)

      // Prior turns (plain text) + the current user turn (built with context). Skip the
      // still-streaming placeholder and the current user turn (it becomes `latest`).
      const priorTurns = chatMessages.value
        .filter((m) => m.id !== userMsg.id && m.id !== asstId && !m.pending && m.content)
        .map((m) => asPriorTurn(m))
      // SELF-REPAIR CONTEXT. What went wrong with the code currently running: the lint
      // findings from the last build plus any runtime errors the sandbox reported. Both were
      // previously dead ends — lint issues were computed and discarded, and console/runtime
      // errors went only to the Logs tab, which nothing ever read back. So a broken widget
      // stayed broken unless the user noticed the red chip, opened the tab, and RETYPED the
      // error into chat from memory. Handing it to the model is the difference between an
      // agent that can fix its own output and one that cannot see it.
      // Plan mode is an intent for THIS turn: explicit from a queued prompt, else the
      // composer's current mode. The prompt carries its instruction and the loop refuses
      // the write tools, so both must read the same flag.
      const plan = opts?.plan ?? (opts?.auto ? false : mode.value === 'plan')
      const { stable, volatile } = buildChatTurnParts({
        text: t,
        previousCode: currentCode,
        previousFiles: currentFiles,
        providers: providersWithBriefs,
        docIndex,
        pinned,
        knownIssues: await recentIssues(versions.activeVersion.value?.id ?? null),
        // Built here for both transports: the route only builds the turn itself for a
        // `turn` body (mobile), and a BYOK turn never reaches it.
        plan,
        mentionedFiles: opts?.mentionedFiles,
        batch: opts?.batch
      })
      // Attachments turn the current turn into a content-block list (media first, then
      // the built text). Earlier turns replay as plain text — their bytes are gone by
      // design, and the model already answered with them in view.
      const blocks = attachmentBlocks(turnFiles)
      const latest = {
        role: 'user' as const,
        content: blocks.length ? [...blocks, { type: 'text', text: volatile }] : volatile
      }
      // THE STABLE CONTEXT LEADS THE CONVERSATION, AND ITS POSITION IS THE WHOLE POINT.
      //
      // `stable` — capability cards, venue briefs, the reference-doc index — is ~112KB of
      // a ~131KB turn and is byte-identical from one turn to the next, so it is the one
      // part worth caching. It used to be concatenated onto the front of the CURRENT
      // user turn, which put it behind every prior turn in the prefix. Prompt caching is
      // a prefix match, so each new turn pushed it to a different offset and its entry
      // could never be read back: measured against the live API, that shape re-WROTE the
      // whole block every turn and read none of it — worse than not caching at all,
      // because a write bills at 1.25x input to produce an entry nothing will ever hit.
      //
      // Hoisting it to a fixed leading message pins the prefix. Everything that varies —
      // prior turns, staged media, the current code, the request — lands after the
      // breakpoint, so turn 2 onward reads the block at ~0.1x instead of rewriting it.
      // Measured end to end: 17,674 -> 2,909 effective input units per turn.
      const built = [
        { role: 'user' as const, content: [{ type: 'text', text: stable, cache_control: { type: 'ephemeral' } }] },
        ...priorTurns,
        latest
      ]
      // A CONTINUED BYOK turn (Retry on saved work, see ~/widgets/buildResume) is sent as the
      // exact request it was the first time: its saved rounds continue THAT conversation.
      const apiMessages = (opts?.resume?.apiMessages as typeof built | undefined) ?? built

      // THE MEASUREMENT. `apiMessages` is the request, so its size is not an estimate of
      // the context — it is the context, known exactly here and nowhere else. Stamped on
      // the assistant turn below so the meter survives a reload: the leading block is
      // assembled from async venue briefs and cannot be rebuilt just to redraw a badge.
      const promptTokens = estimateContextTokens(apiMessages)

      // Stop pressed while the context was assembling: there is no request to abort yet,
      // so stop() only released the turn id. Don't send it: retract the empty turn as a
      // Stop on an empty reply would (the caller hands the prompt back to the composer).
      if (activeTurnId.value !== turnId) {
        chatMessages.value = chatMessages.value.filter((m) => m.id !== asstId && m.id !== userMsg.id)
        persist({ replace: true })
        return null
      }

      started = true
      let specSaved: Promise<void> | null = null
      // TURBO = A TEAM. Read once per turn: off runs ONE agent step by step, on lets the
      // builder run up to 20 agents at once (~/codegen/teamMode). An app-sent repair is a
      // small fix and always runs solo; a parallel queue always runs as a team.
      const team: TeamMode = opts?.team ?? (opts?.auto ? 'solo' : prefs.value.team ? 'turbo' : 'solo')
      const { billingModel } = turnModel(aiModel.value)
      const { text: reply, code, files, usage, thinking, actions, events } = await ai.chat({
        apiMessages,
        previousFiles: currentFiles,
        docIndex,
        // The BYOK verifier lints against the same capability cards this turn's
        // context was built from (platform mode lints server-side, provider-less).
        providers: providersWithBriefs,
        // Platform mode records a durable build job under this widget: a disconnect
        // mid-build requeues the turn server-side instead of losing it.
        userText: t,
        turnId,
        // The dial maps onto the AI layer's two flags: fast skips extended thinking,
        // deep raises the output effort, balanced is thinking at the model's default.
        fast: prefs.value.reasoningLevel === 'fast',
        deepThink: prefs.value.reasoningLevel === 'deep',
        webSearch: prefs.value.webSearch,
        team,
        // The loop's write refusal and the job record; the prompt half is built above.
        plan,
        mentionedFiles: opts?.mentionedFiles,
        ...(opts?.resume ? { resume: opts.resume } : {}),
        // No per-chunk `content` patch: the transcript renders the pending message from
        // the live timeline (useWidgetGeneration.events); replacing the whole messages
        // array per token was the costliest thing on the page during a build.
        onText: (full) => { partialText = full },
        // The model declared the widget's HTTP API: saved, and published once the turn has
        // committed (publishBuiltApi), holding what reads through the owner's connections.
        onApiSpec: (spec) => { specSaved = setWidgetApiSpec(widgetId(), spec) }
      })
      // NOTHING came back — no prose, no code. That is not an answer, it is a turn that
      // never happened, and settling it as a normal one is what made the builder "just
      // break": a blank assistant bubble with a duration under it, no error, no Retry,
      // and a composer that looked perfectly idle. The platform transport now raises
      // this itself, but private/BYOK mode streams straight from the SDK where a dropped
      // connection can still resolve an empty turn, so the check belongs here too. The
      // staged attachments deliberately stay staged (see `staged` above) so Retry
      // resends the same screenshot.
      if (!code && !reply.trim()) {
        patch(asstId, { content: '', pending: false, error: true, retryable: true, emptyReply: true, ...kept(), ...(events?.length ? { events } : {}) })
        persist()
        return null
      }
      // The model has seen the staged files — release them so the next turn starts
      // clean. A failed turn deliberately skips this (see `staged` above).
      if (staged.length) attachments.clear()
      const { content, options } = parseAssistantOptions(reply)
      // Store the recorded actions + reasoning on the message so the transcript of
      // what the agent DID (recognized connectors, web searches) survives — not just
      // the live feed. Empty arrays/strings are dropped to keep the record lean.
      patch(asstId, {
        content: content || reply,
        options,
        pending: false,
        actions: actions.length ? actions : undefined,
        thinking: thinking.trim() || undefined,
        events: events?.length ? events : undefined,
        usage: usageForAnswerDisplay(usage && totalTokens(usage) > 0 ? usage : null, content || reply),
        durationMs: Date.now() - startedAt,
        promptTokens
      })

      if (code) {
        // A tree is committed as `files`, and commitFields takes the entry from THERE —
        // so the sanitizer has to run over the tree, or a cleaned `code` string changed
        // nothing that was stored. Lint sees the very tree that is committed: the red
        // chip and the stored code can never disagree, and the cross-file import check
        // (the one that catches a missing lib/x.js) finally has the files to look at.
        const tree = files?.length ? sanitizeTree(files) : null
        const clean = tree ? entryCode({ files: tree }) : sanitizeCode(code)
        // Surface a soft warning if the build references an unknown provider or won't
        // parse; the version is still saved (the user can ask for a fix in the next
        // turn) — chat doesn't run the one-shot repair pass.
        // Always lint a TREE — a single-file build is a one-entry tree — so the cross-file
        // import check runs even before a helper module exists. An entry that imports
        // './lib/x.js' one turn before that file is written is exactly the state the
        // "there is no lib/x.js in this widget" report comes from.
        const issues = lintWidgetCode(clean, providersWithBriefs, tree ?? [{ path: ENTRY_PATH, code: clean }])
        // `auto` rides into the version mark so a version built by an auto-repair
        // turn can never trigger another one (autoRepair.ts refuses the chain).
        await versions.commitGeneratedCode({ prompt: t, code: clean, files: tree, usage, deployBackend: true, auto: opts?.auto, model: billingModel })
        // The just-committed version is now active — link the message to it (short id
        // + timestamp + click-to-render) and stamp the build time onto the message so
        // it survives even if that version is later pruned from history.
        const built = versions.activeVersion.value
        patch(asstId, {
          builtVersion: true,
          versionId: built?.id,
          // The commit's own name survives the copy that re-mints `versionId`.
          commitId: built?.provenance?.commitId,
          builtAt: built?.createdAt,
          error: issues.length > 0,
          // Carry the actual findings, not just a red flag. They were computed and discarded
          // before, so a widget with no render() export or a blocked fetch() shipped as a red
          // bubble saying "I built your chart!" with the diagnosis nowhere — the user could not
          // see it and the next turn was never told.
          issues: issues.length ? issues : undefined
        })
        persist()
        // Second phase of the durable handoff: the result is now committed HERE, so the
        // job may finally be called done. The server deliberately no longer marks it done
        // when the stream closes — at that moment the only copy was still in this browser,
        // and a 'done' job is one the sweep will never rescue. ackTurn awaits the flush
        // for the same reason: "committed here" has to mean the cloud has it, not that
        // it is sitting in a debounce window this tab might not outlive.
        void ackTurn(turnId, built?.id)
        if (specSaved) void publishBuiltApi(specSaved)
        return { builtVersion: true }
      }
      persist()
      // An ASK turn (a clarifying question, no code) is a completed turn too: it is
      // persisted, so nothing needs rescuing.
      void ackTurn(turnId)
      if (specSaved) void publishBuiltApi(specSaved)
      return { builtVersion: false }
    } catch (e) {
      // A LONG BUILD handed over to its next slice. Not an error and not an answer: the
      // turn goes on server-side from its checkpoint, and from here on the server owns its
      // outcome (it persists the finished turn; replication delivers it). Follow the job —
      // the background bubble paints its timeline, and this tab drives the next slice so the
      // agents' rows keep moving without waiting for the sweep.
      if (e instanceof BuildContinuesError) {
        followContinuedBuild(e.jobId, asstId, startedAt)
        if (staged.length) attachments.clear()
        return null
      }
      // A user cancel (Stop) is not an error: drop the empty placeholder and the user
      // turn so the thread doesn't strand a blank bubble. The user turn was already
      // persisted at send time — retract it from the stored copy too. Gated on the turn
      // having actually STARTED: an assembly failure leaves the AI layer idle and
      // error-free too, and reading that as a cancel would silently delete what the
      // user typed instead of offering them a Retry.
      if (started && generating.value === false && ai.error.value == null) {
        // …unless the model had already said something. Stop is pressed BECAUSE there is
        // an answer on screen — often a long one, sometimes the only one the user wanted
        // — and deleting it (along with the prompt that produced it) is the app taking
        // away what the user just read. Keep the partial reply, mark it stopped so the
        // transcript stays honest about why it ends mid-sentence, and keep the reasoning
        // gathered so far. An empty placeholder still goes, prompt and all: there is
        // nothing to keep and a blank bubble is worse than no bubble.
        const partial = partialText || livePartialText() || (chatMessages.value.find((m) => m.id === asstId)?.content ?? '')
        // A BUILD's work is its timeline (tool rows, files written, reasoning), and a
        // build often has no prose at all until it finishes: judging "is there anything
        // to keep" by the reply text alone wiped a stopped build — every step it had
        // shown, and the prompt — as if it were an empty bubble. Anything the user
        // could see on screen stays.
        const keptEvents = liveEvents?.value?.length ? liveEvents.value.slice() : undefined
        const keptThinking = thinking.value.trim() || undefined
        if (partial.trim() || keptEvents || keptThinking) {
          patch(asstId, {
            content: partial,
            pending: false,
            stopped: true,
            retryable: true,
            thinking: keptThinking,
            events: keptEvents,
            durationMs: Date.now() - startedAt
          })
          persist()
          return null
        }
        chatMessages.value = chatMessages.value.filter((m) => m.id !== asstId && m.id !== userMsg.id)
        persist({ replace: true })
        return null
      }
      if (e instanceof AuthRequiredError) {
        patch(asstId, { content: '', pending: false, error: true, authRequired: true })
        persist()
        return null
      }
      // Out of Nexow credits. Every other surface that spends them (Copilot, Agents,
      // Bots) has said so for a while; the widget builder was the one that did not, so
      // this landed in the generic branch below and came back as "Couldn't reach the AI —
      // check your connection". That is wrong twice over: the connection was fine, and the
      // one thing the user could actually do about it (top up, or switch to their own key)
      // was never mentioned. Retryable, because a top-up in another tab is all it takes.
      if (e instanceof InsufficientCreditsError) {
        patch(asstId, { content: '', pending: false, error: true, retryable: true, needCredits: true, ...kept() })
        persist()
        return null
      }
      // The AI provider is down / out of funds / rate-limiting. Nothing was charged and
      // there's nothing for the user to fix, so show the "service unavailable" card
      // (retryable) rather than relaying the provider's misleading billing wording.
      if (e instanceof AiUnavailableError) {
        patch(asstId, { content: '', pending: false, error: true, retryable: true, aiUnavailable: true, ...kept() })
        persist()
        return null
      }
      // The model ran past its output cap with code in flight, so the half-written
      // module was thrown away instead of committed. This is the ONE error here that is
      // deliberately NOT retryable: retry() re-sends the same request against the same
      // cap and truncates at the same point, so a Retry button would only spend the turn
      // again to reach the identical card. The copy asks for a smaller change instead.
      if (e instanceof CodegenOutputTruncatedError) {
        patch(asstId, { content: '', pending: false, error: true, retryable: false, truncated: true, ...kept() })
        persist()
        return null
      }
      // Disconnect while a durable job is still active: the turn is NOT dead — drop the
      // pending assistant so the background-build bubble can own the tail. Painting a
      // "Failed to fetch" card here used to disable Retry for as long as the job mirror
      // stayed set (send/retry both no-op while `builds[widgetId]` is truthy).
      await refreshBuildMirrorBeforeErrorCard()
      if (builds.value[widgetId()]) {
        chatMessages.value = chatMessages.value.filter((m) => m.id !== asstId)
        persist()
        return null
      }
      // The stream ended before the model said anything and no background build owns
      // the turn. Say that plainly instead of relaying 'ai_stream_interrupted': the user
      // did nothing wrong, nothing was charged, and Retry is the whole answer.
      if (e instanceof AiStreamInterruptedError) {
        // Cut off half-way (work had arrived): not "the AI said nothing" — a build that
        // stopped mid-turn, whose half-written tree was deliberately NOT committed.
        const cutOff = e.partial
          ? { errorDetail: translate('widget.chat.cutOffBody', CUT_OFF_FALLBACK) }
          : { emptyReply: true }
        patch(asstId, { content: '', pending: false, error: true, retryable: true, ...cutOff, ...kept() })
        persist()
        return null
      }
      // Anything else is flagged retryable so the UI offers Retry instead of a dead end.
      // Content stays empty (never the raw exception text, e.g. "Failed to fetch"). A
      // network drop gets the card's generic "check your connection" copy; any other
      // failure carries what it said (a server 400/413/500 message, the SDK's own
      // sentence) — relaying none of it is what made every server-side failure read as
      // the user's connection.
      const errorDetail = aiFailureDetail(e) || undefined
      patch(asstId, { content: '', pending: false, error: true, retryable: true, errorDetail, ...kept() })
      persist()
      return null
    } finally {
      // Last-resort settle. Every branch above already resolves this turn's bubble,
      // but a throw from anywhere unforeseen (or a future edit) must not be able to
      // leave `pending: true` behind: a stranded placeholder makes hydrate() treat
      // the thread as locally owned forever, so the panel can never be repaired by a
      // reload-free path. Keyed on the message still being pending right now, so it
      // cannot clobber the success or error patches.
      // This turn is no longer in flight, whatever happened to it. Cleared here (not just
      // in ackTurn) so a Stop pressed AFTER a failed turn can't cancel an unrelated job.
      if (activeTurnId.value === turnId) activeTurnId.value = null
      // Hand the build claim back on EVERY terminal path, including a throw. The
      // lease expires on its own, but two minutes of a widget nobody can prompt
      // because someone's turn errored is two minutes of it looking broken.
      if (collabSession) void releaseCollabBuild(collabSession, widgetId())
      if (chatMessages.value.some((m) => m.id === asstId && m.pending)) {
        patch(asstId, { content: '', pending: false, error: true, retryable: true, ...kept() })
        persist()
      }
    }
  }

  return runTurn
}

// The widget codegen tool loop — shared, transport-agnostic, so private (BYOK,
// browser→Anthropic) and platform (Nitro→Anthropic) modes get IDENTICAL retrieval
// behaviour. The caller supplies the Anthropic client and a tool executor; this
// module owns the multi-turn orchestration and the streaming/turn-reset protocol.
//
// Why share it: the only thing that differs between modes is who holds the key and
// who reads the docs. Keeping the loop (and the tool schema) in one place means the
// two modes can never drift in which tools exist, how thinking blocks are carried
// across turns, or how intermediate (tool-call) turns are suppressed.
//
// This file is the facade every caller imports from; its parts live in ./toolLoop:
//   types.ts        the loop's types (ToolDef, WidgetToolLoopOptions, LoopCheckpoint, …)
//   tools/*.ts      the tool schemas: research, files, agents, and the chat toolset (chat.ts)
//   limits.ts       agent, round, time and output limits
//   request.ts      the cache prefix (widgetRequestBase), cache breakpoints, pre-warm, notes
//   toolInput.ts    streamed tool input (decode, validate), result shaping, web search
//   control.ts      the round budget, tool policies, LoopYield
//   run.ts          the state the parts of one call share (LoopRun) and its checkpoint
//   round.ts        one model round           dispatch.ts   one tool call
//   subagents.ts    run_agent / run_agents / the planned team
//   verifier.ts     lint + probe + backend preflight of what a round wrote

import { hasRecordedWidgetDesign } from './widgetDesign'
import { buildAgentLifetime, buildAgentRoundBudget, buildAgentWidth, researchAgentCap, teamModeNote } from './teamMode'
import { runTurnPlanner, teamHandoff, TEAM_HANDOFF_HEAD, type TurnPlan } from './turnPlanner'
import { buildVerifierRepairPrompt } from './probe'
import { MANIFEST_PATH } from '~/widgets/files'
import { MAX_SPLIT_CALLS, oversizedModules, splitModulesPrompt } from './granularity'
import {
  MAX_REPAIR_CALLS,
  MIN_TEAM_OUTPUT_PER_AGENT,
  PARENT_RESERVE,
  ROUNDS_LEFT_NOTICE,
  SUBAGENT_MIN_PARENT_MAX_TOKENS,
  SUBAGENT_ROUND_BUDGET
} from './toolLoop/limits'
import { LoopYield, createRoundBudget, planModePolicy } from './toolLoop/control'
import { appendResumeNote, widgetRequestBase } from './toolLoop/request'
import { runRound } from './toolLoop/round'
import { runPlannedTeam } from './toolLoop/subagents'
import { runPreflight, startVerification } from './toolLoop/verifier'
import { checkpoint, type LoopRun } from './toolLoop/run'
import type { ChatTurn, LoopInternals, MessageParam, ToolPolicy, WidgetToolLoopOptions } from './toolLoop/types'

export type {
  AnthropicLike,
  ChatTurn,
  LoopCheckpoint,
  RoundBudget,
  ServerToolSpec,
  ToolDef,
  WidgetCodePatch,
  WidgetSearchResult,
  WidgetToolLoopOptions
} from './toolLoop/types'
export { PROBE_URL_TOOL, SEARCH_PUBLIC_APIS_TOOL, WEB_SEARCH_TOOL, WIDGET_DOC_TOOLS, widgetGenerationTools } from './toolLoop/tools/research'
export {
  DELETE_FILE_TOOL,
  EDIT_FILE_TOOL,
  LIST_FILES_TOOL,
  MOVE_FILE_TOOL,
  READ_FILE_TOOL,
  REPO_TOOLS,
  WRITE_FILE_TOOL,
  WRITE_WIDGET_TOOL
} from './toolLoop/tools/files'
export { RUN_AGENTS_TOOL, RUN_AGENT_TOOL, SET_TODOS_TOOL } from './toolLoop/tools/agents'
export { SET_DESIGN_TOOL } from './toolLoop/tools/design'
export { WIDGET_CHAT_TOOLS } from './toolLoop/tools/chat'
export {
  BUILD_AGENT_ROUND_BUDGET,
  CHAT_MAX_ROUNDS,
  CHAT_SLICE_ROUNDS,
  MAX_BUILD_AGENTS_LIFETIME,
  MAX_BUILD_AGENTS_PER_TURN,
  MAX_SUBAGENTS_PER_TURN,
  SUBAGENT_ROUND_BUDGET
} from './toolLoop/limits'
export { LoopYield, createRoundBudget } from './toolLoop/control'
export { appendResumeNote, widgetMessagesApi, widgetPrewarmRequest, widgetRequestBase, withCacheBreakpoint } from './toolLoop/request'
export { invalidToolInput, jsonStringReader } from './toolLoop/toolInput'
export { REFUSAL_REPLY } from './toolLoop/round'

/** The turn carries files the front door's small call would not see. */
function hasAttachments(history: readonly ChatTurn[] | undefined): boolean {
  const last = history?.[history.length - 1]
  return Array.isArray(last?.content) && last.content.some((b) => (b as { type?: string })?.type !== 'text')
}

/**
 * Drive a tool-using generation to completion and return the final turn's text
 * (the widget module source), streaming each turn live via onDelta.
 *
 * The model is instructed to stay SILENT on tool turns (see the contract), so in
 * practice onDelta fires only on the final code turn — the doc-fetching turns emit
 * nothing and there is no flicker. onTurnBoundary resets the consumer's display
 * between turns purely as a safety net: if the model ever does emit stray text on a
 * tool turn, it is wiped before the real code streams, instead of prefixing it.
 *
 * Thinking blocks and tool_use blocks from each assistant turn are echoed back
 * verbatim in the next request, which the API requires when extended thinking and
 * tool use are combined.
 */
export async function runWidgetToolLoop(opts: WidgetToolLoopOptions, internals?: LoopInternals): Promise<string> {
  // Chat mode seeds the loop with the full conversation; one-shot mode with a single
  // built user message. Either way the loop appends assistant/tool turns from here.
  const isChat = Boolean(opts.history?.length)
  // Who this loop is: the builder (depth 0) or a subagent lane. Only the builder slices.
  const depth = internals?.depth ?? 0
  const resume = depth === 0 ? opts.slice?.resume : undefined
  const given: MessageParam[] = isChat
    ? opts.history!.map((m) => ({ role: m.role, content: m.content }))
    : [{ role: 'user', content: opts.userContent }]
  // The turn's agent mode, told to the builder on the CURRENT user turn — after the cached
  // leading block, and the same on every slice, so the prefix and each checkpoint stay stable.
  const teamMode = depth === 0 ? opts.team : undefined
  const modeNote = depth === 0 && isChat ? teamModeNote(teamMode) : null
  const seeded: MessageParam[] = modeNote ? appendResumeNote(given, modeNote) : given
  /** Build agents at once / in total, and research/review agents, for this turn's mode. */
  const agentWidth = buildAgentWidth(teamMode)
  const agentLifetime = buildAgentLifetime(teamMode)
  const researchCap = researchAgentCap(teamMode)
  // A resumed slice continues the SAME conversation: history, then every round the earlier
  // slices completed, then (once) the resume note.
  const historyLen = seeded.length
  let messages: MessageParam[] = resume ? [...seeded, ...resume.tail] : seeded
  // A team was cut off before it could report: the builder takes over from its reports and
  // the file list. Its own message, ahead of the note, so it lands in the next checkpoint's tail.
  if (resume?.team) messages.push({ role: 'user', content: teamHandoff(resume.team) })
  if (resume?.note) messages = appendResumeNote(messages, resume.note)
  const maxRounds = opts.maxRounds ?? 4
  // The round budget is shared down the tree; the policy is the lane's tool whitelist (or
  // plan mode's).
  const budget = internals?.budget
    ?? opts.agents?.budget
    ?? createRoundBudget(resume ? resume.budget : maxRounds + 1 + SUBAGENT_ROUND_BUDGET)
  const buildBudget = createRoundBudget(resume ? resume.buildBudget : buildAgentRoundBudget(teamMode))
  const reserve = internals?.reserve ?? (depth > 0 ? PARENT_RESERVE : 0)
  const policy: ToolPolicy | null = internals?.policy ?? (opts.plan ? planModePolicy : null)
  const timeLeft = () => (opts.agents?.deadlineAt ?? Number.POSITIVE_INFINITY) - Date.now()
  let spawnedBuild = resume?.spawnedBuild ?? 0
  // The cut-off team's unfinished agents never reported, so they give their places back.
  if (resume?.team) {
    const unfinished = resume.team.plan.agents.filter((_, i) => !resume.team!.done[`${resume.team!.team}~${i + 1}`]).length
    spawnedBuild = Math.max(0, spawnedBuild - unfinished)
  }
  // Model, thinking, effort, system and tools — the cache prefix, shared with the
  // pre-warm (see widgetRequestBase). write_api_spec is offered ONLY when the caller
  // passed onApiSpec, so an executor that cannot persist a spec never invites the model
  // to write one. `searchesEmitted` de-dups web_search results so a belt-and-suspenders
  // end-of-turn scan can't double-report a mid-turn search.
  const base = widgetRequestBase({ ...opts, apiSpec: internals?.apiSpecOffered ?? Boolean(opts.onApiSpec) })
  // Every file this turn wrote — the builder's writes and its build agents' — so the split
  // pass only asks for the modules THIS turn left oversized (see ~/codegen/granularity).
  const touched = new Set<string>(resume?.touched ?? [])

  // Everything below is shared with the loop's parts (./toolLoop) through this one object;
  // after this point the bindings above that change are read and written only as `loop.x`.
  const loop: LoopRun = {
    opts,
    designRecorded: hasRecordedWidgetDesign(resume?.tail ?? []) || (resume?.tail ?? []).some((m) => typeof m.content === 'string' && m.content.startsWith(TEAM_HANDOFF_HEAD)),
    isChat,
    depth,
    teamMode,
    agentWidth,
    agentLifetime,
    researchCap,
    historyLen,
    messages,
    lastTurnText: resume?.lastTurnText ?? '',
    budget,
    buildBudget,
    reserve,
    policy,
    timeLeft,
    roundNo: resume?.roundNo ?? 0,
    spawned: resume?.spawned ?? 0,
    spawnedBuild,
    /** Build agents running right now (the crew width, unlike the lifetime count above). */
    runningBuild: 0,
    // The planned team while it runs (carried by every checkpoint), and how many lanes the
    // team being admitted has: each takes a share of what the turn can still pay for.
    teamState: null,
    teamWidth: 1,
    lastTodos: resume?.lastTodos ?? null,
    // Files a RUNNING build agent owns (path → lane) — two concurrent writers of one file
    // would silently overwrite each other, so the second spawn is refused.
    ownership: new Map<string, string>(),
    base,
    tools: base.tools ?? [],
    searchesEmitted: new Set<string>(),
    // Whether an earlier round already streamed reasoning — each round's summary then
    // starts a new paragraph instead of running on from the last sentence.
    thoughtBefore: resume?.thoughtBefore ?? false,

    // ── Verifier bookkeeping ──────────────────────────────────────────────────
    // Every probe_url URL dispatched this turn — the model's own probes AND the
    // verifier's — so the verifier never re-probes what was already checked.
    probed: resume ? [...resume.probed] : [],
    touched,
    noteTouched: (name: string, input: Record<string, unknown>): void => {
      if ((name === 'write_file' || name === 'edit_file') && typeof input.path === 'string') touched.add(input.path)
      else if (name === 'move_file' && typeof input.to === 'string') touched.add(input.to)
      else if (name === 'write_widget') touched.add('index.js')
    },
    // The latest write_widget module (for executors with no `snapshot`), and the identity
    // of the tree the in-flight verification covers — canonicalTree(files) for a tree, the
    // bare source for a lone module, so the two never collide.
    writtenCode: null,
    verifiedKey: null,
    verifyRun: null,
    /**
     * What the verifier's OWN probes found this turn, keyed by URL — a broken-endpoint
     * message, or null when that URL checked out.
     *
     * The verifier marks its targets as probed the moment a run starts, and a later file
     * change supersedes the run in flight and discards its result. Those two together used
     * to lose real findings: verify a lib that calls a dead endpoint, then edit an unrelated
     * line of index.js, and the replacement run sees the URL as "already probed", returns
     * clean, and the widget ships with the 404 — the probe was paid for and its verdict
     * thrown away. Under the file tools that sequence (write a module, then wire it up) is
     * the NORMAL shape of a build, so the verdicts are kept for the whole turn and re-applied
     * to any later run whose code still calls the same endpoint.
     */
    verifierVerdicts: new Map<string, string | null>(),
    verifierProbeNo: 0,
    // Identical (role, task) calls in one round share a single child — the model
    // occasionally asks twice; both get the same report.
    roundAgents: new Map(),
    runNested: runWidgetToolLoop
  }

  // A resumed slice re-verifies the tree it inherits: the run that was checking it died
  // with the previous worker, and a tree nobody verified must not ship unverified.
  if (resume && opts.verify) {
    const snap = opts.verify.snapshot?.()
    if (snap && snap.code.trim()) startVerification(loop, snap.code, snap.files)
  }

  // ── The front door ────────────────────────────────────────────────────────
  // On existing code it runs alongside the builder, so it adds no wait. On a new widget the
  // builder waits for it, because a plan decides what happens next.
  let frontDoor: Promise<TurnPlan | null> | null = null
  if (depth === 0 && isChat && !resume && !opts.plan && opts.planner && opts.maxTokens >= SUBAGENT_MIN_PARENT_MAX_TOKENS && !hasAttachments(opts.history)) {
    const planner = opts.planner
    const timer = opts.timer
    frontDoor = runTurnPlanner({
      client: opts.client as never,
      userText: planner.userText,
      files: planner.files,
      // A plan needs agents to run it: without delegation (or with Turbo off) the turn only
      // wants the sentence.
      greenfield: planner.greenfield && Boolean(opts.agents) && agentWidth >= 2,
      billingModel: planner.billingModel,
      maxAgents: agentWidth,
      signal: opts.signal,
      onAck: (delta) => { timer?.mark('ack'); opts.onAck?.(delta) },
      onUsage: (u) => opts.onUsage?.(u, { round: 0, agent: 'planner' })
    })
    if (planner.greenfield && opts.agents && agentWidth >= 2) {
      const plan = await frontDoor
      const perAgent = plan ? (opts.agents.outputLeft?.() ?? Number.POSITIVE_INFINITY) / plan.agents.length : 0
      if (plan && perAgent >= MIN_TEAM_OUTPUT_PER_AGENT) {
        await runPlannedTeam(loop, plan)
        if (opts.signal?.aborted) throw new Error('Generation aborted')
        // The team may have spent this slice's share: hand over at this clean boundary.
        if (opts.slice?.shouldYield?.()) throw new LoopYield(checkpoint(loop, 0))
      }
    }
  }

  const firstRound = resume?.rounds ?? 0
  for (let round = firstRound; round < maxRounds; round++) {
    // Stop before opening another turn if the consumer went away or we timed out.
    if (opts.signal?.aborted) throw new Error('Generation aborted')
    // This slice has done its share (its clock or its credit hold): hand the turn to the
    // next one at this clean boundary. Never before the slice's first round, so every
    // slice makes progress.
    if (depth === 0 && round > firstRound && opts.slice?.shouldYield?.()) throw new LoopYield(checkpoint(loop, round))
    // The shared budget: a child leaves PARENT_RESERVE rounds for the builder and stops
    // (reporting what it has) when they are all that is left.
    if (!budget.take(reserve)) break
    // Rounds running out (a very long chat turn): say so while there is room to finish.
    if (depth === 0 && isChat && round > 0 && maxRounds - round === ROUNDS_LEFT_NOTICE && loop.messages.at(-1)?.role === 'user') {
      loop.messages = appendResumeNote(loop.messages, `[Build note: ${ROUNDS_LEFT_NOTICE} model rounds remain in this turn. Finish every remaining part the user asked for now — delegate what is left to parallel build agents if it is large — wire it up, then reply.]`)
    }
    if (round > 0) opts.onTurnBoundary?.()
    const r = await runRound(loop)
    if (depth === 0 && r !== 'final') opts.slice?.onCheckpoint?.(checkpoint(loop, round + 1))
    if (r === 'final') break
  }

  // ── SMALL FILES, ALWAYS: the split pass ────────────────────────────────────
  // A module this turn left past MODULE_MAX_LINES is split now, while the turn's context is
  // hot, so the next build never has to read (or rewrite) one big file to change one thing.
  // Before the verifier settles, so the split tree is what gets verified. The reply already
  // on screen stays (runRound(true)); only modules this turn made too big are asked about, so
  // a small fix to an old large module does not turn into a refactor of it.
  if (depth === 0 && isChat && !opts.plan && touched.size && opts.verify?.snapshot && !opts.signal?.aborted) {
    const snap = opts.verify.snapshot()
    const big = snap ? oversizedModules(snap.files, touched, opts.verify.baseline) : []
    if (big.length && budget.take()) {
      opts.onPhase?.('writing')
      loop.messages.push({ role: 'user', content: splitModulesPrompt(big) })
      let r = await runRound(loop, true)
      for (let calls = 1; r !== 'final' && calls < MAX_SPLIT_CALLS && !opts.signal?.aborted && budget.take(); calls++) {
        r = await runRound(loop, true)
      }
    }
  }

  // ── Verifier settlement + automatic in-turn repair ────────────────────────
  // Await the verdict (usually already settled — it overlapped the prose round).
  // Real problems buy up to maxRepairRounds extra rounds NOW, while the build's
  // full context is hot, instead of shipping broken and waiting for the runtime
  // auto-repair to spend a whole new turn on it.
  if (opts.verify) {
    const maxRepairs = opts.verify.maxRepairRounds ?? 1
    // `verifyRun` is armed inside nested async helpers; without an explicit local
    // type, control-flow analysis narrows the binding to `null` here and makes the
    // awaited issues `never`.
    for (let repair = 0; ; repair++) {
      // Cast: CFA has often narrowed `verifyRun` to `null` by this point even though
      // `startVerification` arms it from inside `runRound`.
      const pending = loop.verifyRun as Promise<string[]> | null
      if (!pending) break
      let issues = await pending
      loop.verifyRun = null
      if (!issues.length && opts.verify.preflight && !opts.signal?.aborted) {
        const snap = opts.verify.snapshot?.()
        if (snap?.files.some((f) => f.path === MANIFEST_PATH)) issues = await runPreflight(loop, snap.files)
      }
      // Only while a finding can still be repaired: otherwise it would be paid for and dropped.
      if (!issues.length && opts.verify.dryRun && repair < maxRepairs && !opts.signal?.aborted) {
        const snap = opts.verify.snapshot?.()
        if (snap) issues = await runPreflight(loop, snap.files, 'check_draft')
      }
      if (!issues.length || repair >= maxRepairs || opts.signal?.aborted) break
      if (!budget.take()) break
      opts.onPhase?.('repairing')
      loop.messages.push({ role: 'user', content: buildVerifierRepairPrompt(issues) })
      // A write re-arms verifyRun, which the next iteration settles; a text-only answer
      // leaves it null and ends the loop. A repair that reads first needs another call to
      // act on what it read: stopping here would leave those results unseen.
      let r = await runRound(loop, true)
      for (let calls = 1; r !== 'final' && calls < MAX_REPAIR_CALLS && !opts.signal?.aborted && budget.take(); calls++) {
        r = await runRound(loop, true)
      }
    }
  }

  // Alongside the builder its usage may still be on the way, and it is part of this turn.
  // Self-bounded, so this can never hold a finished turn for long.
  if (frontDoor) await frontDoor

  // Rounds exhausted (or the loop broke on the final turn): return the last text —
  // never nothing, so the caller can still lint/repair what was produced.
  return loop.lastTurnText
}

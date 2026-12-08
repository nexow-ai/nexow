// The subagent lanes of a widget turn: run_agent (one lane), run_agents (a team in one
// call) and the front door's planned team. A lane is a NESTED runWidgetToolLoop.

import { codegenMinOutputTokens } from '../config'
import { addUsage, zeroUsage } from '../usage'
import type { AgentLogActivity } from '../activity'
import { teamHandoff, type TeamState, type TurnPlan } from '../turnPlanner'
import { SOLO_DELEGATION_REFUSAL } from '../teamMode'
import { createStaggerGate } from '~/crew/crewGate'
import { SUBAGENT_MAX_ROUNDS, buildAgentBrief, normalizeOwnedFiles, ownedPath, stripFencedCode, type SubagentRole } from '../agentBrief'
import type { WidgetToolMeta } from '../turnEvents'
import {
  BUILD_AGENT_MAX_TOKENS,
  CODE_LINE_MAX_CHARS,
  CODE_TICK_MS,
  MIN_SUBAGENT_TIME_MS,
  SUBAGENT_DEADLINE_MARGIN_MS,
  SUBAGENT_MAX_TOKENS,
  SUBAGENT_MIN_PARENT_MAX_TOKENS,
  SUBAGENT_RESULT_MAX_CHARS,
  SUBAGENT_SUMMARY_MAX_CHARS,
  SUBAGENT_TIMEOUT_MS,
  SUBAGENT_TITLE_MAX_CHARS,
  TEAM_STAGGER_MAX_MS
} from './limits'
import { rolePolicy } from './control'
import { armVerifier } from './verifier'
import { checkpoint, type LoopRun } from './run'
import type { ContentBlock, LaneLaunch, ToolResultBlock, WidgetCodePatch } from './types'

/** The last non-empty line of a code tail, bounded. */
function lastCodeLine(tail: string): string {
  const lines = tail.split('\n')
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i]!.trim()
    if (line) return line.slice(0, CODE_LINE_MAX_CHARS)
  }
  return ''
}

/**
 * run_agents: start every entry as its own subagent lane AT ONCE (lane ids
 * `<tool_use id>~<n>`), then hand the builder one result with every report. Each entry
 * goes through runSubagent, so the caps, the ownership rules and plan mode apply per
 * agent exactly as for run_agent — a refused entry is reported, its siblings still run.
 */
export function runTeam(
  loop: LoopRun,
  tu: ContentBlock,
  input: Record<string, unknown>,
  end: (ok: boolean, result: string, meta?: WidgetToolMeta) => void
): Promise<ToolResultBlock> {
  const { agentWidth } = loop
  const entries = Array.isArray(input.agents) ? input.agents.slice(0, Math.max(1, agentWidth)) : []
  if (!entries.length) {
    const content = 'run_agents needs agents: [{ role, task, files? }, …] — one entry per agent.'
    end(false, content)
    return Promise.resolve({ type: 'tool_result', tool_use_id: tu.id, is_error: true, content })
  }
  const base = tu.id ?? `team-${loop.roundNo}`
  // Started in order and synchronously up to their first await, so ownership and the caps
  // see the earlier siblings before a later one is admitted. Staggered like a planned
  // team: agent 1 writes the shared prefix to the cache, the rest read it.
  const outerWidth = loop.teamWidth
  loop.teamWidth = entries.length
  const stagger = createStaggerGate(TEAM_STAGGER_MAX_MS)
  const runs = entries.map((entry, i) => {
    const e = (entry && typeof entry === 'object' ? entry : {}) as Record<string, unknown>
    return runSubagent(loop, { ...tu, id: `${base}~${i + 1}` }, e, () => {}, {
      team: base,
      visible: true,
      ...(i === 0 ? { onFirstByte: stagger.release } : { gate: stagger.ready })
    })
  })
  // A first agent refused before it ever streamed must not hold the others back.
  void runs[0]?.finally(stagger.release)
  void Promise.all(runs).finally(stagger.dispose)
  loop.teamWidth = outerWidth
  return Promise.all(runs).then((results) => {
    const label = (e: unknown) => {
      const o = (e && typeof e === 'object' ? e : {}) as { role?: unknown; files?: unknown }
      const files = Array.isArray(o.files) ? o.files.filter((f) => typeof f === 'string').join(', ') : ''
      return `${typeof o.role === 'string' ? o.role : 'agent'}${files ? ` — ${files}` : ''}`
    }
    const content = results
      .map((r, i) => `## Agent ${i + 1} (${label(entries[i])})${r.is_error ? ' — not run' : ''}\n${r.content}`)
      .join('\n\n')
    const ok = results.some((r) => !r.is_error)
    end(ok, content)
    return { type: 'tool_result' as const, tool_use_id: tu.id, content, ...(ok ? {} : { is_error: true }) }
  })
}

/**
 * Delegate to a subagent: a NESTED loop over the same client with the same request
 * prefix — `base` (model, thinking, effort, system, tools, speed) and `history[0]` (the
 * cached stable context block) — so its first round reads the parent's cache entry
 * instead of writing a new one. Only the last message differs: the role brief. The
 * lane's tool whitelist is enforced by `policy` (the brief states it too); its deltas,
 * boundaries, thinking and code patches never reach the parent's callbacks — only tool
 * events (tagged with this call's id), usage (billed to the turn) and the final report.
 */
export function runSubagent(
  loop: LoopRun,
  tu: ContentBlock,
  input: Record<string, unknown>,
  end: (ok: boolean, result: string, meta?: WidgetToolMeta) => void,
  launch?: LaneLaunch
): Promise<ToolResultBlock> {
  const { opts, isChat, depth, teamMode, agentWidth, agentLifetime, researchCap, ownership, timeLeft, budget, buildBudget, touched } = loop
  const refuse = (content: string): ToolResultBlock => {
    end(false, content)
    // A planned lane is already on the board, waiting, and a run_agents entry belongs on
    // its team's board: either has to show that it will not run.
    if (launch?.visible || launch?.gate !== undefined || launch?.onFirstByte) {
      const refusedRole: SubagentRole = input.role === 'review' ? 'review' : input.role === 'research' ? 'research' : 'build'
      const title = launch.title ?? (typeof input.task === 'string' ? input.task.trim().slice(0, SUBAGENT_TITLE_MAX_CHARS) : undefined)
      opts.onAgent?.({ id: tu.id ?? 'agent', role: refusedRole, state: 'failed', title, team: launch.team, summary: content })
    }
    return { type: 'tool_result', tool_use_id: tu.id, is_error: true, content }
  }
  const role: SubagentRole = input.role === 'review' ? 'review' : input.role === 'build' ? 'build' : 'research'
  const isBuild = role === 'build'
  const task = typeof input.task === 'string' ? input.task.trim() : ''
  const files = isBuild ? normalizeOwnedFiles(input.files) : []
  if (!isChat || depth > 0) return Promise.resolve(refuse('Agents cannot delegate. Finish your own task and report.'))
  if (teamMode === 'solo') return Promise.resolve(refuse(SOLO_DELEGATION_REFUSAL))
  if (!opts.agents) return Promise.resolve(refuse('Delegation is off for this run — research with probe_url / search_public_apis / get_venue_doc yourself.'))
  if (!task) return Promise.resolve(refuse('run_agent needs a task: everything the agent must know, self-contained.'))
  if (opts.maxTokens < SUBAGENT_MIN_PARENT_MAX_TOKENS) return Promise.resolve(refuse('Delegation is off for this turn (output budget too small). Continue yourself.'))
  if (isBuild && opts.plan) return Promise.resolve(refuse('Plan mode: build agents write files, and this turn changes nothing. Put the split into set_todos instead.'))
  if (isBuild && !files.length) return Promise.resolve(refuse("A build agent needs files: the paths it owns and writes (e.g. ['lib/chart.js']). Give each agent different files."))
  const key = `${role}\n${task}\n${files.join(',')}`
  const shared = loop.roundAgents.get(key)
  if (shared) {
    return shared.then((r) => {
      end(!r.is_error, r.content)
      return { ...r, tool_use_id: tu.id }
    })
  }
  if (isBuild) {
    if (loop.runningBuild >= agentWidth) {
      return Promise.resolve(refuse(`${agentWidth} build agents are already running — the most at once. Wait for their reports, then delegate the rest or write it yourself.`))
    }
    if (loop.spawnedBuild >= agentLifetime) {
      return Promise.resolve(refuse(`The build-agent budget for this turn is used up (${agentLifetime} agents). Write the remaining files yourself.`))
    }
    const clash = files.find((f) => [...ownership.keys()].some((o) => ownedPath([o], f) || ownedPath([f], o)))
    if (clash) {
      return Promise.resolve(refuse(`${clash} is already owned by another build agent running now. Give this agent different files, or wait for that one's report.`))
    }
  } else if (loop.spawned >= researchCap) {
    return Promise.resolve(refuse(`Delegation budget for this turn is used up (${researchCap} agents). Continue the work yourself with probe_url / search_public_apis / get_venue_doc.`))
  }
  const left = timeLeft()
  if (left < MIN_SUBAGENT_TIME_MS) {
    return Promise.resolve(refuse(`Not enough time is left in this step to run an agent (${Math.max(0, Math.round(left / 1000))}s). End this round briefly (the build continues in a fresh step with a full clock), or continue yourself.`))
  }
  if (isBuild) {
    loop.spawnedBuild++
    loop.runningBuild++
  } else loop.spawned++
  const laneId = tu.id ?? `agent-${loop.spawned + loop.spawnedBuild}`
  for (const f of files) ownership.set(f, laneId)
  // Read now, while the team is being admitted: the await below comes after it is reset.
  const width = Math.max(1, loop.teamWidth)
  // Several run_agent calls of one round are one team too (the round's id gathers them).
  const team = launch?.team ?? `round-${loop.roundNo}`
  const run = (async (): Promise<ToolResultBlock> => {
    if (launch?.gate) await launch.gate
    const began = Date.now()
    opts.timer?.agent(laneId, 'start')
    // A real AbortController: the child's stream must STOP when its box ends — an
    // abandoned promise would keep streaming and billing after the parent moved on.
    const ac = new AbortController()
    const onParentAbort = () => ac.abort()
    opts.signal?.addEventListener('abort', onParentAbort)
    // The owner's Stop for this one lane.
    const stopSignal = opts.agents?.stopSignal?.(laneId)
    stopSignal?.addEventListener('abort', onParentAbort)
    if (stopSignal?.aborted) ac.abort()
    const box = Math.min(SUBAGENT_TIMEOUT_MS[role], Math.max(1000, timeLeft() - SUBAGENT_DEADLINE_MARGIN_MS))
    const timer = setTimeout(() => ac.abort(), box)
    let childUsage = zeroUsage()
    // Rounds the child ran: one per boundary after its first round (a response without a
    // usage object still counts — every round is one model call).
    let childRounds = 0
    let childBoundaries = 0
    let report = ''
    // The round being written now. A child cut off mid-report (its time box, a dropped stream)
    // throws, and everything it had found used to be thrown away with it.
    let partial = ''
    let failed = false
    let userStopped = false
    // What a build agent actually wrote — the parent needs it to integrate, whatever the
    // report says (and even when the agent ran out of time mid-report).
    const wrote = new Map<string, number | undefined>()
    const floor = codegenMinOutputTokens(opts.model, Boolean(opts.thinking))
    const roleCap = isBuild ? BUILD_AGENT_MAX_TOKENS : SUBAGENT_MAX_TOKENS
    // Each lane gets its SHARE of what the turn can pay for. Clamping every lane against the
    // whole amount let a team of eight spend past the hold, and settlement clamps to the
    // hold: the overrun was simply not paid for.
    const affordable = opts.agents?.outputLeft?.() ?? Number.POSITIVE_INFINITY
    const childMax = Math.max(floor, Math.min(opts.maxTokens, Math.max(roleCap, floor), Math.floor(affordable / width)))
    const log = (e: Omit<AgentLogActivity, 'id'>) => opts.onAgentLog?.({ id: laneId, ...e })
    opts.onAgent?.({
      id: laneId,
      role,
      title: launch?.title ?? task.slice(0, SUBAGENT_TITLE_MAX_CHARS),
      state: 'working',
      team,
      at: began,
      ...(files.length ? { files } : {})
    })
    // The line this lane is writing, for the board: a bounded tail and a line count, never
    // the file (forwarding whole files per chunk is what once made builds quadratic).
    let codePath = ''
    let codeTail = ''
    let codeLines = 0
    let lastTick = 0
    const tickCode = (patch: WidgetCodePatch) => {
      const chunk = 'replace' in patch ? patch.replace : patch.append
      if ('replace' in patch) {
        if (patch.path) {
          codePath = patch.path
          log({ kind: 'write', path: patch.path })
        }
        codeTail = ''
        codeLines = 0
      }
      codeLines += chunk.split('\n').length - 1
      codeTail = (codeTail + chunk).slice(-CODE_LINE_MAX_CHARS * 2)
      const now = Date.now()
      if (now - lastTick < CODE_TICK_MS) return
      lastTick = now
      log({ kind: 'code', path: codePath, line: lastCodeLine(codeTail), lines: codeLines })
    }
    let sawByte = false
    let firstByteMs: number | undefined
    const firstByte = () => {
      if (sawByte) return
      sawByte = true
      firstByteMs = Date.now() - began
      opts.timer?.agent(laneId, 'firstByte')
      launch?.onFirstByte?.()
    }
    try {
      report = await loop.runNested(
        {
          ...opts,
          history: [opts.history![0]!, { role: 'user', content: buildAgentBrief({ role, task, files, webSearch: Boolean(opts.serverTools?.length), contract: launch?.contract }) }],
          maxRounds: SUBAGENT_MAX_ROUNDS[role],
          maxTokens: childMax,
          executeTool: (n, i, c) => opts.executeTool(n, i, { ...c, agent: laneId }),
          // The design contract is the builder's: a lane may not call set_design (rolePolicy),
          // so holding it to that gate refused every write a planned team made on a new widget.
          requireDesign: false,
          plan: undefined,
          agents: undefined,
          slice: undefined,
          verify: undefined,
          onApiSpec: undefined,
          planner: undefined,
          onAck: undefined,
          onPlan: undefined,
          onActivity: () => { firstByte(); opts.onActivity?.() },
          onTodo: undefined,
          onPlot: undefined,
          onAgent: undefined,
          onAgentLog: undefined,
          // The child's live log: its prose, reasoning and round boundaries go to ITS card,
          // and a file it opens shows as a running write row there.
          onDelta: (d) => { partial += d; log({ kind: 'text', d }) },
          onThinking: (d) => log({ kind: 'thinking', d }),
          onTurnBoundary: () => { childBoundaries++; partial = ''; log({ kind: 'boundary' }) },
          onWidgetCodeDelta: isBuild ? tickCode : undefined,
          onPhase: (phase) => log({ kind: 'phase', phase }),
          onToolStart: (e) => opts.onToolStart?.({ ...e, agent: laneId }),
          onToolEnd: (e) => {
            if (isBuild && e.ok && (e.name === 'write_file' || e.name === 'edit_file') && typeof e.input.path === 'string') {
              wrote.set(e.input.path, e.meta?.lines)
              touched.add(e.input.path)
            }
            opts.onToolEnd?.({ ...e, agent: laneId })
          },
          onSearchStart: (e) => opts.onSearchStart?.({ ...e, agent: laneId }),
          onSearchResult: (e) => opts.onSearchResult?.({ ...e, agent: laneId }),
          onUsage: (u, info) => {
            childUsage = addUsage(childUsage, u)
            childRounds++
            opts.onUsage?.(u, { round: info.round, agent: laneId })
          },
          signal: ac.signal
        },
        isBuild
          ? { depth: depth + 1, budget: buildBudget, policy: rolePolicy(role, files), reserve: 0, apiSpecOffered: Boolean(opts.onApiSpec) }
          : { depth: depth + 1, budget, policy: rolePolicy(role), apiSpecOffered: Boolean(opts.onApiSpec) }
      )
    } catch {
      // Timed out, aborted, or the API failed: the model gets what the child managed.
      failed = true
    } finally {
      // The owner's Stop — however the child's loop ended on it (a throw, or an early
      // return when it was stopped before its first round).
      if (stopSignal?.aborted && !opts.signal?.aborted) {
        userStopped = true
        failed = true
      }
      clearTimeout(timer)
      opts.signal?.removeEventListener('abort', onParentAbort)
      stopSignal?.removeEventListener('abort', onParentAbort)
      if (isBuild) loop.runningBuild = Math.max(0, loop.runningBuild - 1)
      for (const f of files) if (ownership.get(f) === laneId) ownership.delete(f)
      // A first lane that died before its first byte must not hold the others back.
      launch?.onFirstByte?.()
      opts.timer?.agent(laneId, 'end')
    }
    let text = report.trim()
    if (!text && failed && !isBuild && partial.trim()) text = `(Incomplete: the agent ran out of time.)\n${partial.trim()}`
    if (role === 'review' && text) text = stripFencedCode(text)
    if (text.length > SUBAGENT_RESULT_MAX_CHARS) {
      text = `${text.slice(0, SUBAGENT_RESULT_MAX_CHARS)}\n…(trimmed to ${SUBAGENT_RESULT_MAX_CHARS} chars — ask for a narrower task if you need more)`
    }
    const summary = text
    if (isBuild) {
      const list = [...wrote].map(([p, lines]) => (typeof lines === 'number' ? `${p} (${lines} lines)` : p))
      const written = list.length ? `Files written: ${list.join(', ')}.` : 'It wrote no files.'
      const missing = files.filter((f) => !f.endsWith('/') && !wrote.has(f))
      const gaps = missing.length ? ` Not written: ${missing.join(', ')} — write them yourself or re-delegate.` : ''
      const stopped = userStopped
        ? 'The user stopped this agent before it finished — do not re-delegate its files unless they ask. '
        : failed ? 'The agent stopped before finishing (its time box or the API ended it). ' : ''
      text = `${stopped}${written}${gaps}${text ? `\n\n${text}` : ''}`
    } else if (userStopped) {
      text = `The user stopped this agent before it finished.${text ? `\n\n${text}` : ''}`
    }
    opts.onAgent?.({
      id: laneId,
      role,
      state: userStopped ? 'stopped' : failed && !summary && !wrote.size ? 'failed' : 'done',
      ms: Date.now() - began,
      tokens: childUsage.outputTokens,
      usage: childUsage,
      model: opts.speed === 'fast' ? `${opts.model}-fast` : opts.model,
      ...(firstByteMs !== undefined ? { firstByteMs } : {}),
      team,
      rounds: Math.max(childRounds, childBoundaries + 1),
      ...(summary ? { summary: summary.slice(0, SUBAGENT_SUMMARY_MAX_CHARS) } : {})
    })
    if (!text) {
      end(false, 'The agent produced no report.')
      return { type: 'tool_result', tool_use_id: tu.id, is_error: true, content: 'The agent produced no report.' }
    }
    end(true, text)
    return { type: 'tool_result', tool_use_id: tu.id, content: text }
  })()
  loop.roundAgents.set(key, run)
  return run
}

/**
 * Run a plan's team, with no builder round first. Lane ids are `<team>~<n>`, like any team.
 * Everything is checkpointed as it lands: a worker that dies mid-team must not lose the
 * files of the agents that had finished, and only a checkpoint carries them to a resume.
 */
export async function runPlannedTeam(loop: LoopRun, plan: TurnPlan): Promise<void> {
  const { opts } = loop
  const team = 'plan'
  const laneId = (i: number) => `${team}~${i + 1}`
  opts.onPlan?.({
    team,
    title: plan.title,
    agents: plan.agents.map((a, i) => ({ id: laneId(i), title: a.title, files: a.files }))
  })
  opts.timer?.mark('plan')
  const state: TeamState = { team, plan, done: {} }
  loop.teamState = state
  opts.slice?.onCheckpoint?.(checkpoint(loop, 0))

  // The first agent writes the shared prefix to the cache; the rest read it.
  let release = () => {}
  const firstStarted = new Promise<void>((resolve) => { release = resolve })
  const stagger = setTimeout(release, TEAM_STAGGER_MAX_MS)
  loop.teamWidth = plan.agents.length
  const runs = plan.agents.map((agent, i) =>
    runSubagent(
      loop,
      { type: 'tool_use', id: laneId(i), name: 'run_agents' },
      { role: 'build', task: agent.brief, files: agent.files },
      () => {},
      { team, title: agent.title, contract: plan.contract, ...(i === 0 ? { onFirstByte: release } : { gate: firstStarted }) }
    ).then((result) => {
      state.done[laneId(i)] = result.is_error ? `This agent did not run: ${result.content}` : result.content
      opts.slice?.onCheckpoint?.(checkpoint(loop, 0))
    })
  )
  loop.teamWidth = 1
  await Promise.all(runs)
  clearTimeout(stagger)
  opts.timer?.mark('agentsDone')

  loop.messages.push({ role: 'user', content: teamHandoff(state) })
  loop.teamState = null
  // The plan's contract is this widget's design, and the team already wrote to it: holding
  // the builder to set_design now refused every seam fix it made, then took them again.
  loop.designRecorded = true
  armVerifier(loop)
  opts.slice?.onCheckpoint?.(checkpoint(loop, 0))
}

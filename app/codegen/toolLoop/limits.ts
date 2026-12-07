// The limits of a widget turn: agents, rounds, time boxes, output budgets. The exported
// ones that callers use (credit gate, route) are re-exported by ~/codegen/widgetToolLoop;
// the rest are the loop's own.

import { SUBAGENT_MAX_ROUNDS, type SubagentRole } from '../agentBrief'

/** Research/review subagents one turn may spawn. */
export const MAX_SUBAGENTS_PER_TURN = 3
/** Model rounds the turn's subagents may spend between them, on top of the parent's
 *  maxRounds + 1 repair round. The credit gate reserves the same number (route + sweep). */
export const SUBAGENT_ROUND_BUDGET = 10
/** BUILD agents running AT ONCE in one turn — the crew width (~/crew MAX_CREW). */
export const MAX_BUILD_AGENTS_PER_TURN = 8
/** BUILD agents one turn may start in total (all slices together): twice the width, so a
 *  module whose agent failed can be re-delegated instead of the slot being gone for good.
 *  The shared round pool (BUILD_AGENT_ROUND_BUDGET) stays the real spend limit. */
export const MAX_BUILD_AGENTS_LIFETIME = 16
/** Model rounds the turn's build agents may spend between them — their own pool, so a
 *  team of writers can never eat the builder's integration rounds (or the other way). */
export const BUILD_AGENT_ROUND_BUDGET = MAX_BUILD_AGENTS_PER_TURN * SUBAGENT_MAX_ROUNDS.build
/** The builder's own rounds for a chat turn. Large builds take many — plan, delegate,
 *  integrate, review, fix — and a durable build spreads them over as many slices as it
 *  needs (see LoopCheckpoint), so this bounds a runaway, not a big request. Each build
 *  agent has its own rounds on top (BUILD_AGENT_ROUND_BUDGET). */
export const CHAT_MAX_ROUNDS = 100
/** With this many builder rounds left, the builder is told so — while it can still use
 *  them to finish what the user asked, instead of the turn simply running out. */
export const ROUNDS_LEFT_NOTICE = 4
/** The builder rounds ONE slice's credit hold is sized for (route + sweep). A slice that
 *  spends its hold hands over to the next, which reserves again — so this sizes a hold,
 *  never a build. */
export const CHAT_SLICE_ROUNDS = 12
/** Rounds the parent always keeps for itself (its answer + the verifier's repair). */
export const PARENT_RESERVE = 2
/** Wall-clock box per child; research probes real endpoints, review only reads, build
 *  writes whole modules. */
export const SUBAGENT_TIMEOUT_MS: Record<SubagentRole, number> = { research: 100_000, review: 110_000, build: 6 * 60_000 }
/** No child starts with less than this left in the turn: it would time out, then the
 *  route's timeout would requeue the WHOLE turn to the sweep and spend it all again. */
export const MIN_SUBAGENT_TIME_MS = 120_000
/** Safety margin kept between a child's time box and the turn's deadline. */
export const SUBAGENT_DEADLINE_MARGIN_MS = 15_000
/** A parent whose output budget was capped this low by the credit gate runs alone. */
export const SUBAGENT_MIN_PARENT_MAX_TOKENS = 16_000
export const SUBAGENT_MAX_TOKENS = 8_000
/** A build agent writes modules: it needs a real output budget (capped by the parent's). */
export const BUILD_AGENT_MAX_TOKENS = 32_000
export const SUBAGENT_RESULT_MAX_CHARS = 4_000
export const SUBAGENT_SUMMARY_MAX_CHARS = 1_500
export const SUBAGENT_TITLE_MAX_CHARS = 80
/** How long the rest of a planned team waits for its first agent's first stream event. A
 *  cache entry becomes readable only once a response begins, so agents started together would
 *  each write the whole large prefix and read none of it; this is the backstop for a first
 *  agent that never gets going. */
export const TEAM_STAGGER_MAX_MS = 12_000
/** A planned team needs at least this much output per agent, or it would be cut off mid-file:
 *  below it the turn stays with the builder alone. */
export const MIN_TEAM_OUTPUT_PER_AGENT = 8_000
/** Model calls one repair may take. The repair is often a read then a write, and a turn that
 *  ended on unread tool results would have repaired nothing. */
export const MAX_REPAIR_CALLS = 3
/** A lane's current line reaches the board at most this often. */
export const CODE_TICK_MS = 250
export const CODE_LINE_MAX_CHARS = 200

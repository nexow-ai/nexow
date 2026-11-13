// How many agents one widget-builder turn may run: the composer's Turbo button.
//
//   - 'solo'  (Turbo off): ONE agent does the whole turn, step after step. No research,
//             review or build agents and no planned team. The cheapest way to build.
//   - 'turbo' (Turbo on):  a team. The builder (or the front-door planner, on a new
//             widget) may run up to TURBO_MAX_AGENTS build agents at once. Every agent
//             spends its own tokens, so the user opts in knowingly (see TurboConsent.vue).
//   - absent: a turn from a caller that predates the button (the mobile app, the
//             Copilot's create_widget, an older tab): the original width of 8.
//
// One leaf module, shared by the three executors (the generate route, the build sweep and
// the BYOK loop in the browser) through runWidgetToolLoop's `team` option, so a turn is
// held to the same rules wherever it runs, and by every slice of a long one. Pure.

import { SUBAGENT_MAX_ROUNDS } from './agentBrief'

export type TeamMode = 'solo' | 'turbo'

/** Build agents a Turbo turn may run AT ONCE. */
export const TURBO_MAX_AGENTS = 20
/** The width of a turn that names no mode (see the header). */
export const LEGACY_MAX_AGENTS = 8
/** Research/review agents per turn: Turbo doubles the legacy three. */
export const TURBO_MAX_RESEARCH_AGENTS = 6
export const LEGACY_MAX_RESEARCH_AGENTS = 3
/** Output set aside per planned agent so each can write its module (see the credit gate). */
export const TEAM_OUTPUT_PER_AGENT = 16_000

export function parseTeamMode(value: unknown): TeamMode | undefined {
  return value === 'solo' || value === 'turbo' ? value : undefined
}

/** Build agents running at once; 0 = delegation is off. */
export function buildAgentWidth(mode: TeamMode | undefined): number {
  if (mode === 'solo') return 0
  return mode === 'turbo' ? TURBO_MAX_AGENTS : LEGACY_MAX_AGENTS
}

/** Build agents one turn may start in total (all slices together): twice the width, so a
 *  module whose agent failed can be re-delegated instead of the slot being gone for good. */
export function buildAgentLifetime(mode: TeamMode | undefined): number {
  return buildAgentWidth(mode) * 2
}

/** The model rounds a turn's build agents share between them (their own pool). */
export function buildAgentRoundBudget(mode: TeamMode | undefined): number {
  return buildAgentWidth(mode) * SUBAGENT_MAX_ROUNDS.build
}

export function researchAgentCap(mode: TeamMode | undefined): number {
  if (mode === 'solo') return 0
  return mode === 'turbo' ? TURBO_MAX_RESEARCH_AGENTS : LEGACY_MAX_RESEARCH_AGENTS
}

/** Output a turn's credit hold sets aside for a team on top of the one-request cap. A
 *  Turbo turn reserves for its full width on any widget (the builder may fan out on
 *  existing code too); a legacy turn only for a planned team on a new widget. Handed back
 *  at settlement when no team runs. */
export function teamReserveOutputTokens(mode: TeamMode | undefined, plannedTeamPossible: boolean): number {
  if (mode === 'solo') return 0
  if (mode === 'turbo') return TURBO_MAX_AGENTS * TEAM_OUTPUT_PER_AGENT
  return plannedTeamPossible ? LEGACY_MAX_AGENTS * TEAM_OUTPUT_PER_AGENT : 0
}

/** What a solo turn's delegation attempts are told. */
export const SOLO_DELEGATION_REFUSAL =
  'Turbo is off, so this turn runs as one agent: run_agent and run_agents are unavailable. '
  + 'Do this step yourself and carry on.'

/**
 * The turn's mode, told to the builder. Appended to the CURRENT user turn (never the system
 * prompt or the cached leading block), so solo and Turbo turns share one cached prefix.
 */
export function teamModeNote(mode: TeamMode | undefined): string | null {
  if (mode === 'solo') {
    return '[Build system, not the user] Turbo is OFF: this turn runs as ONE agent. run_agent and run_agents '
      + 'are unavailable — do not call them. Work through the request yourself, one step after another: '
      + 'for a large build write the shared shapes first, then each module as its own small file, then wire '
      + 'them together in index.js.'
  }
  if (mode === 'turbo') {
    return `[Build system, not the user] TURBO is ON: the user approved a parallel team for this turn — up to ${TURBO_MAX_AGENTS} `
      + 'build agents at once, plus research/review agents. When the work splits into 2+ parts that can be '
      + 'written independently, start them together with ONE run_agents call (one entry per module, each '
      + 'owning files no other agent owns) and size the team to the work: every agent spends the user\'s '
      + 'tokens, so a small change needs no team and a large app may need many. Wire the modules together '
      + 'yourself when the reports are in.'
  }
  return null
}

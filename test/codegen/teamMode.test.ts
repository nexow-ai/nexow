// @vitest-environment node
import { describe, it, expect } from 'vitest'
import {
  TURBO_MAX_AGENTS,
  buildAgentLifetime,
  buildAgentRoundBudget,
  buildAgentWidth,
  parseTeamMode,
  researchAgentCap,
  teamModeNote,
  teamReserveOutputTokens
} from '~/codegen/teamMode'
import { queuedBatchAddendum } from '~/codegen/widgetPrompt'

describe('team mode (the Turbo button)', () => {
  it('reads only the two modes; anything else is a caller that predates the button', () => {
    expect(parseTeamMode('solo')).toBe('solo')
    expect(parseTeamMode('turbo')).toBe('turbo')
    expect(parseTeamMode('fast')).toBeUndefined()
    expect(parseTeamMode(undefined)).toBeUndefined()
  })

  it('solo runs no agents at all; turbo up to 20 at once; legacy keeps 8', () => {
    expect(TURBO_MAX_AGENTS).toBe(20)
    expect([buildAgentWidth('solo'), buildAgentWidth('turbo'), buildAgentWidth(undefined)]).toEqual([0, 20, 8])
    expect([buildAgentLifetime('solo'), buildAgentLifetime('turbo'), buildAgentLifetime(undefined)]).toEqual([0, 40, 16])
    expect([researchAgentCap('solo'), researchAgentCap('turbo'), researchAgentCap(undefined)]).toEqual([0, 6, 3])
    expect(buildAgentRoundBudget('turbo')).toBe(20 * 8)
    expect(buildAgentRoundBudget('solo')).toBe(0)
  })

  it('reserves credit for a team only when one can run', () => {
    expect(teamReserveOutputTokens('solo', true)).toBe(0)
    expect(teamReserveOutputTokens(undefined, false)).toBe(0)
    expect(teamReserveOutputTokens(undefined, true)).toBe(8 * 16_000)
    // A Turbo turn may fan out on existing code too, so it always sets its width aside.
    expect(teamReserveOutputTokens('turbo', false)).toBe(20 * 16_000)
  })

  it('tells the builder which mode it is in, and says nothing to an older caller', () => {
    expect(teamModeNote('solo')).toMatch(/Turbo is OFF.*run_agent and run_agents are unavailable/)
    expect(teamModeNote('turbo')).toMatch(/TURBO is ON.*up to 20 build agents.*ONE run_agents call/)
    expect(teamModeNote(undefined)).toBeNull()
  })
})

describe('a queue sent in parallel', () => {
  it('asks for every request, run together where independent and in order where not', () => {
    const text = queuedBatchAddendum(3)
    expect(text).toMatch(/3 numbered requests/)
    expect(text).toMatch(/ONE run_agents/)
    expect(text).toMatch(/in the order listed/)
    expect(text).toMatch(/one short line per request/)
  })
})

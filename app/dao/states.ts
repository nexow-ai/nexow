// Proposal lifecycle, as Nexow shows it, derived from the on-chain Realms state.
//
// The database column is a MIRROR of chain truth plus three states the chain cannot
// know about: `draft` (built but never submitted), `submitting` (on chain but not yet
// signed off, or mid two-transaction submit) and `tampered` (the on-chain proposal no
// longer matches what Nexow committed to — see app/dao/payload.ts).
//
// Pure: imported by the server mirror and the client cards alike.

export const DAO_PROPOSAL_STATES = [
  'draft',
  'submitting',
  'voting',
  'cooloff',
  'succeeded',
  'defeated',
  'vetoed',
  'executing',
  'completed',
  'cancelled',
  'tampered',
  'failed'
] as const
export type DaoProposalState = (typeof DAO_PROPOSAL_STATES)[number]

/** Realms `ProposalState` (spl-governance v3), numerically — no SDK import so the
 *  client bundle doesn't pull the governance library just to render a chip. */
export const REALMS_STATE = {
  Draft: 0,
  SigningOff: 1,
  Voting: 2,
  Succeeded: 3,
  Executing: 4,
  Completed: 5,
  Cancelled: 6,
  Defeated: 7,
  ExecutingWithErrors: 8,
  Vetoed: 9
} as const

export interface ChainTiming {
  /** Unix seconds the proposal entered Voting (null before sign-off). */
  votingAt: number | null
  baseVotingTime: number
  votingCoolOffTime: number
}

/**
 * Map a Realms state to the Nexow state. A proposal still in Realms `Voting` is split
 * by the clock: before baseVotingTime it is open to everyone; after it, the chain
 * accepts only Deny and council Veto until the cool-off ends — that window is what
 * the UI calls `cooloff`, and it is where the council's veto lives.
 */
export function mapRealmsState(realmsState: number, timing: ChainTiming, nowSec = Math.floor(Date.now() / 1000)): DaoProposalState {
  switch (realmsState) {
    case REALMS_STATE.Draft:
    case REALMS_STATE.SigningOff:
      return 'submitting'
    case REALMS_STATE.Voting: {
      if (timing.votingAt != null && nowSec >= timing.votingAt + timing.baseVotingTime) return 'cooloff'
      return 'voting'
    }
    case REALMS_STATE.Succeeded:
      return 'succeeded'
    case REALMS_STATE.Executing:
      return 'executing'
    case REALMS_STATE.Completed:
      return 'completed'
    case REALMS_STATE.Cancelled:
      return 'cancelled'
    case REALMS_STATE.Defeated:
      return 'defeated'
    case REALMS_STATE.ExecutingWithErrors:
      return 'failed'
    case REALMS_STATE.Vetoed:
      return 'vetoed'
    default:
      return 'failed'
  }
}

/** States in which the mirror still has work to do (poll the chain). */
export const LIVE_STATES: readonly DaoProposalState[] = ['submitting', 'voting', 'cooloff', 'succeeded', 'executing']

/** States that will never change again. */
export const FINAL_STATES: readonly DaoProposalState[] = ['defeated', 'vetoed', 'completed', 'cancelled', 'tampered', 'failed']

/**
 * Is the council's veto window still open? `tampered` counts: a proposal Nexow has
 * flagged (edited behind its back, or created outside Nexow) is exactly the one the
 * council must still be able to veto, as long as the chain's window is open.
 */
export function vetoWindowOpen(state: DaoProposalState, cooloffEndsAt: string | null, now = Date.now()): boolean {
  if (state !== 'voting' && state !== 'cooloff' && state !== 'tampered') return false
  if (!cooloffEndsAt) return state !== 'tampered'
  return Date.parse(cooloffEndsAt) > now
}

export function isOpenForVotes(state: DaoProposalState): boolean {
  return state === 'voting'
}

/** End of the approve window and of the veto window (unix seconds). */
export function votingWindows(timing: ChainTiming): { votingEndsAt: number | null; cooloffEndsAt: number | null } {
  if (timing.votingAt == null) return { votingEndsAt: null, cooloffEndsAt: null }
  const votingEndsAt = timing.votingAt + timing.baseVotingTime
  return { votingEndsAt, cooloffEndsAt: votingEndsAt + timing.votingCoolOffTime }
}

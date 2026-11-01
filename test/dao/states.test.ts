// @vitest-environment node

import { describe, expect, it } from 'vitest'
import { REALMS_STATE, mapRealmsState, votingWindows } from '~/dao/states'

const timing = { votingAt: 1000, baseVotingTime: 100, votingCoolOffTime: 50 }

describe('mapRealmsState', () => {
  it('splits Realms Voting into voting and the veto window by the clock', () => {
    expect(mapRealmsState(REALMS_STATE.Voting, timing, 1099)).toBe('voting')
    expect(mapRealmsState(REALMS_STATE.Voting, timing, 1100)).toBe('cooloff')
    expect(mapRealmsState(REALMS_STATE.Voting, timing, 5000)).toBe('cooloff')
  })

  it('maps every terminal and intermediate state', () => {
    expect(mapRealmsState(REALMS_STATE.Draft, timing)).toBe('submitting')
    expect(mapRealmsState(REALMS_STATE.SigningOff, timing)).toBe('submitting')
    expect(mapRealmsState(REALMS_STATE.Succeeded, timing)).toBe('succeeded')
    expect(mapRealmsState(REALMS_STATE.Executing, timing)).toBe('executing')
    expect(mapRealmsState(REALMS_STATE.Completed, timing)).toBe('completed')
    expect(mapRealmsState(REALMS_STATE.Cancelled, timing)).toBe('cancelled')
    expect(mapRealmsState(REALMS_STATE.Defeated, timing)).toBe('defeated')
    expect(mapRealmsState(REALMS_STATE.ExecutingWithErrors, timing)).toBe('failed')
    expect(mapRealmsState(REALMS_STATE.Vetoed, timing)).toBe('vetoed')
  })

  it('computes both windows', () => {
    expect(votingWindows(timing)).toEqual({ votingEndsAt: 1100, cooloffEndsAt: 1150 })
    expect(votingWindows({ ...timing, votingAt: null })).toEqual({ votingEndsAt: null, cooloffEndsAt: null })
  })
})

describe('vetoWindowOpen', () => {
  const now = Date.parse('2026-11-01T12:00:00Z')
  const later = '2026-11-01T13:00:00Z'
  const earlier = '2026-11-01T11:00:00Z'

  it('is open during voting and the cool-off, until the window ends', async () => {
    const { vetoWindowOpen } = await import('~/dao/states')
    expect(vetoWindowOpen('voting', later, now)).toBe(true)
    expect(vetoWindowOpen('cooloff', later, now)).toBe(true)
    expect(vetoWindowOpen('cooloff', earlier, now)).toBe(false)
  })

  it('stays open for a FLAGGED proposal — that is when the council must veto', async () => {
    const { vetoWindowOpen } = await import('~/dao/states')
    expect(vetoWindowOpen('tampered', later, now)).toBe(true)
    expect(vetoWindowOpen('tampered', earlier, now)).toBe(false)
    expect(vetoWindowOpen('tampered', null, now)).toBe(false)
  })

  it('is closed once the proposal is decided', async () => {
    const { vetoWindowOpen } = await import('~/dao/states')
    for (const state of ['succeeded', 'defeated', 'vetoed', 'completed', 'draft'] as const) {
      expect(vetoWindowOpen(state, later, now)).toBe(false)
    }
  })
})

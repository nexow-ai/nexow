// The client half of the live-collaboration gate.
//
// What matters here is not that the numbers are right — test/billing/collabTiers
// covers the table — but that the COPY agrees with them. A button that says
// "Supporter" while the route enforces Sponsor, or a seat counter that goes
// negative after a downgrade, is exactly the kind of wrongness that reaches a
// user as a broken promise rather than as an error.

import { describe, it, expect, beforeEach, vi } from 'vitest'
import { mockNuxtImport } from '@nuxt/test-utils/runtime'
import { setPremiumTier } from '~/billing/entitlements'
import { useCollabAccess } from '~/composables/collab/useCollabAccess'

const openAccountTab = vi.fn()
mockNuxtImport('useAccount', () => () => ({ openAccountTab }))

describe('useCollabAccess', () => {
  beforeEach(() => {
    setPremiumTier('free')
    openAccountTab.mockClear()
  })

  it('offers a free account nothing, and no seats', () => {
    const access = useCollabAccess()
    expect(access.canHost.value).toBe(false)
    expect(access.canMultiSession.value).toBe(false)
    expect(access.canPresent.value).toBe(false)
    expect(access.seatLimit.value).toBe(0)
    expect(access.sessionLimit.value).toBe(0)
  })

  it('gives a Supporter hosting with three seats and one live screen', () => {
    setPremiumTier('supporter')
    const access = useCollabAccess()
    expect(access.canHost.value).toBe(true)
    expect(access.canMultiSession.value).toBe(false)
    expect(access.seatLimit.value).toBe(3)
    expect(access.sessionLimit.value).toBe(1)
  })

  it('gives a Sponsor everything, including the Supporter rung', () => {
    setPremiumTier('sponsor')
    const access = useCollabAccess()
    expect(access.canHost.value).toBe(true)
    expect(access.canMultiSession.value).toBe(true)
    expect(access.canPresent.value).toBe(true)
    expect(access.seatLimit.value).toBe(15)
  })

  it('tracks a tier change without being rebuilt', () => {
    // The gate is read from module state, so a mid-session upgrade has to reach
    // an already-mounted modal — otherwise someone pays and the button stays
    // locked until they reload.
    const access = useCollabAccess()
    expect(access.canHost.value).toBe(false)
    setPremiumTier('supporter')
    expect(access.canHost.value).toBe(true)
  })

  it('never reports negative seats left after a downgrade', () => {
    setPremiumTier('supporter')
    const access = useCollabAccess()
    expect(access.seatsLeft(1)).toBe(2)
    expect(access.seatsLeft(3)).toBe(0)
    // A Sponsor who lapses can be sitting on more collaborators than the new
    // plan seats. "-9 seats left" reads as a bug; "0" reads as full.
    expect(access.seatsLeft(12)).toBe(0)
  })

  it('names the plan the way the plans page names it', () => {
    const access = useCollabAccess()
    expect(access.planName('host')).toBe('Supporter')
    expect(access.planName('presenter')).toBe('Sponsor')
    expect(access.lockedHint('host')).toContain('Supporter')
    expect(access.lockedMessage('host')).toContain('Supporter')
  })

  it('sends a refusal to the plans page, so a lock is never a dead end', () => {
    useCollabAccess().promptUpgrade()
    expect(openAccountTab).toHaveBeenCalledWith('plans')
  })
})

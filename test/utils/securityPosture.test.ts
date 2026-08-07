// @vitest-environment node
//
// The Security tab's summary score. The two rules worth pinning down in tests are
// the ones a future edit is most likely to break by accident:
//
//   1. paid controls NEVER lower the score (a meter that reads 55% because you
//      don't subscribe is a sales pitch wearing a security badge);
//   2. a check that cannot apply yet is not counted as a failure (recovery codes
//      mean nothing with no factor to recover).

import { describe, it, expect } from 'vitest'
import { assessPosture, levelFor, POSTURE_COLORS, type PostureInput } from '~/utils/security/securityPosture'

const NOTHING: PostureInput = {
  mfaEnrolled: false,
  recoveryCodes: 0,
  appLockEnabled: false,
  privateStorage: false,
  alertsEnabled: false,
  locationGuardArmed: false,
  vaultStepUp: false
}

const check = (input: PostureInput, id: string) =>
  assessPosture(input).checks.find((c) => c.id === id)!

describe('assessPosture', () => {
  it('scores an account with nothing on at zero and calls it exposed', () => {
    const posture = assessPosture(NOTHING)
    expect(posture.score).toBe(0)
    expect(posture.level).toBe('exposed')
    expect(posture.extras).toBe(0)
  })

  it('scores every free control on at 100', () => {
    const posture = assessPosture({
      ...NOTHING,
      mfaEnrolled: true,
      recoveryCodes: 8,
      appLockEnabled: true,
      privateStorage: true
    })
    expect(posture.score).toBe(100)
  })

  it('does NOT count recovery codes against an account with no second factor', () => {
    // Without this, turning 2FA on would briefly LOWER the score (a newly
    // applicable check that hasn't been satisfied yet) — nonsense to the user.
    const noMfa = check(NOTHING, 'recovery')
    expect(noMfa.applicable).toBe(false)
    expect(assessPosture({ ...NOTHING, appLockEnabled: true }).score)
      .toBeGreaterThan(assessPosture(NOTHING).score)

    const withMfa = check({ ...NOTHING, mfaEnrolled: true }, 'recovery')
    expect(withMfa.applicable).toBe(true)
  })

  it('never lets a paid control change the score', () => {
    const bare = assessPosture(NOTHING)
    const paid = assessPosture({
      ...NOTHING,
      alertsEnabled: true,
      locationGuardArmed: true,
      vaultStepUp: true
    })
    expect(paid.score).toBe(bare.score)
    expect(paid.extras).toBe(3)
    for (const id of ['alerts', 'locationGuard', 'vaultStepUp']) {
      expect(check(NOTHING, id).weight).toBe(0)
      expect(check(NOTHING, id).premium).toBe(true)
    }
  })

  it('weights two-factor above everything else it scores', () => {
    const mfaOnly = assessPosture({ ...NOTHING, mfaEnrolled: true, recoveryCodes: 5 })
    const restOnly = assessPosture({ ...NOTHING, appLockEnabled: true, privateStorage: true })
    expect(mfaOnly.score).toBeGreaterThan(restOnly.score)
  })
})

describe('levelFor', () => {
  it('reserves the top band for a near-perfect base AND at least one paid guard', () => {
    expect(levelFor(100, 0)).toBe('solid')
    expect(levelFor(100, 1)).toBe('hardened')
  })

  it('never withholds "solid" from an account that did everything free', () => {
    expect(levelFor(100, 0)).toBe('solid')
  })

  it('bands the middle honestly', () => {
    expect(levelFor(0, 0)).toBe('exposed')
    expect(levelFor(34, 3)).toBe('exposed')
    expect(levelFor(35, 0)).toBe('basic')
    expect(levelFor(69, 0)).toBe('basic')
    expect(levelFor(70, 0)).toBe('solid')
  })

  it('has a colour for every band', () => {
    for (const level of ['exposed', 'basic', 'solid', 'hardened'] as const) {
      expect(POSTURE_COLORS[level]).toMatch(/^#[0-9a-f]{6}$/i)
    }
  })
})

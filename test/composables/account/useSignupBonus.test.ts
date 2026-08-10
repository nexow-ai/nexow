// Signup-bonus celebration: once-per-account offer after onboarding, never on
// replay, and the amount must match the SQL grant constant.

import { describe, it, expect, beforeEach } from 'vitest'
import { nextTick } from 'vue'
import { SIGNUP_BONUS_CREDITS } from '~/billing/plans'
import { SIGNUP_BONUS_SEEN_KEY, useSignupBonus } from '~/composables/account/useSignupBonus'
import { __resetPersistedStateBindingsForTests } from '~/composables/ui-chrome/usePersistedState'

beforeEach(async () => {
  // useState is module-global for the file: put flags back to first-run values,
  // let the persistence watcher drain, then clear storage so the next case starts
  // blank (same pattern as useBotsWelcome).
  const api = useSignupBonus()
  api.seen.value = false
  api.open.value = false
  await nextTick()
  localStorage.clear()
  sessionStorage.clear()
  __resetPersistedStateBindingsForTests()
})

describe('useSignupBonus', () => {
  it('advertises the same amount the SQL trigger grants', () => {
    const { amount } = useSignupBonus()
    expect(amount).toBe(SIGNUP_BONUS_CREDITS)
    expect(amount).toBe(100_000)
  })

  it('opens once on offer, and acknowledge remembers it for the account', async () => {
    const o = useSignupBonus()
    expect(o.seen.value).toBe(false)
    expect(o.open.value).toBe(false)

    o.offer()
    expect(o.open.value).toBe(true)

    o.acknowledge()
    expect(o.open.value).toBe(false)
    expect(o.seen.value).toBe(true)

    await nextTick()
    expect(localStorage.getItem(SIGNUP_BONUS_SEEN_KEY)).toBe('true')

    // A later offer (tour replay) must stay quiet.
    o.offer()
    expect(o.open.value).toBe(false)
  })

  it('does not re-open while already open', () => {
    const o = useSignupBonus()
    o.offer()
    expect(o.open.value).toBe(true)
    o.offer()
    expect(o.open.value).toBe(true)
  })

  it('every caller shares one open flag', () => {
    const a = useSignupBonus()
    const b = useSignupBonus()
    a.offer()
    expect(b.open.value).toBe(true)
    b.acknowledge()
    expect(a.open.value).toBe(false)
    expect(a.seen.value).toBe(true)
  })
})

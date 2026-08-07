// The signal the boot gate hangs off.
//
// Since migration 0093 an aal1 session on an account with a verified factor reads
// nothing — RLS refuses it — so hydration is held until the code prompt clears.
// That makes "the gate just opened" a real event with a consumer, and the thing
// worth pinning is WHEN it fires: on the transition, once, by either route out of
// the prompt (a correct code, or a recovery code that removes the factor).
//
// A missed announcement strands someone on a wall they have already passed; a
// spurious one re-hydrates an account mid-session.

import { describe, it, expect, vi, beforeEach } from 'vitest'
import { mockNuxtImport } from '@nuxt/test-utils/runtime'
import { useMfa, onSecondFactorCleared } from '~/composables/account/useMfa'

// `factors` + `aal` model the CACHED SESSION's view, which is what auth-js
// actually answers from — neither listFactors() nor
// getAuthenticatorAssuranceLevel() makes a network call. `server` is the truth
// behind it, and only refreshSession() brings the two together. That gap is not a
// detail of the mock: it is the bug the recovery test below exists to catch.
const aal = { currentLevel: 'aal1' as string | null, nextLevel: 'aal1' as string | null }
const factors = { all: [] as Array<Record<string, unknown>> }
const server = { factors: null as Array<Record<string, unknown>> | null, refreshFails: false }
const refreshed = { count: 0 }

mockNuxtImport('useSupabaseClient', () => () => ({
  auth: {
    refreshSession: async () => {
      refreshed.count += 1
      if (server.refreshFails) throw new Error('session revoked')
      if (server.factors) {
        factors.all = server.factors
        aal.nextLevel = server.factors.some(f => f.status === 'verified') ? 'aal2' : 'aal1'
      }
      return { data: {}, error: null }
    },
    mfa: {
      listFactors: async () => ({ data: { all: factors.all }, error: null }),
      getAuthenticatorAssuranceLevel: async () => ({
        data: { currentLevel: aal.currentLevel, nextLevel: aal.nextLevel },
        error: null
      })
    }
  }
}))

const VERIFIED = { id: 'f1', friendly_name: 'Nexow', status: 'verified', created_at: '2026-07-30T00:00:00Z' }

/** Put the module singleton into "this session owes a code". */
async function owingASession() {
  const mfa = useMfa()
  mfa.reset()
  factors.all = [VERIFIED]
  aal.currentLevel = 'aal1'
  aal.nextLevel = 'aal2'
  await mfa.refresh()
  expect(mfa.needsChallenge.value).toBe(true)
  return mfa
}

beforeEach(() => {
  useMfa().reset()
  factors.all = []
  server.factors = null
  server.refreshFails = false
  refreshed.count = 0
  aal.currentLevel = 'aal1'
  aal.nextLevel = 'aal1'
  ;(globalThis as Record<string, unknown>).$fetch = async () => ({ ok: true, removed: 1, remaining: 9 })
})

describe('the second-factor gate signal', () => {
  it('fires when a correct code raises the session to aal2', async () => {
    const mfa = await owingASession()
    const seen = vi.fn()
    const stop = onSecondFactorCleared(seen)

    aal.currentLevel = 'aal2'
    await mfa.refresh()

    expect(seen).toHaveBeenCalledTimes(1)
    stop()
  })

  it('fires when a recovery code removes the factor instead', async () => {
    // The other way out of the prompt: nothing is verified any more, so nothing is
    // owed. Someone who just recovered their account still has to get in.
    const mfa = await owingASession()
    const seen = vi.fn()
    const stop = onSecondFactorCleared(seen)

    factors.all = []
    aal.nextLevel = 'aal1'
    await mfa.refresh()

    expect(seen).toHaveBeenCalledTimes(1)
    stop()
  })

  it('spending a recovery code refreshes the session, so the gate actually opens', async () => {
    // Caught in the real app, not here: the route deletes the factors server-side,
    // but auth-js keeps answering from the cached session, so the browser went on
    // believing it owed a code nobody could ask it for — and the deferred boot
    // never ran. Someone who had just recovered their account sat on the wall.
    const mfa = await owingASession()
    const seen = vi.fn()
    const stop = onSecondFactorCleared(seen)

    server.factors = []          // the server no longer has the factor...
    expect(factors.all).toHaveLength(1)  // ...but this session has not heard yet

    const res = await mfa.spendRecoveryCode('ABCDE-FGHJK')

    expect(res.error).toBeUndefined()
    expect(refreshed.count).toBe(1)
    expect(mfa.needsChallenge.value).toBe(false)
    expect(seen).toHaveBeenCalledTimes(1)
    stop()
  })

  it('still reports the removal when the session cannot be refreshed', async () => {
    // A revoked session is a legitimate outcome of deleting a verified factor. The
    // recovery itself already succeeded, so it must not be reported as a failure.
    const mfa = await owingASession()
    server.refreshFails = true

    const res = await mfa.spendRecoveryCode('ABCDE-FGHJK')
    expect(res.error).toBeUndefined()
    expect(res.removed).toBe(1)
  })

  it('stays quiet for a session that never owed a code', async () => {
    const mfa = useMfa()
    const seen = vi.fn()
    const stop = onSecondFactorCleared(seen)

    await mfa.refresh()
    await mfa.refresh()

    expect(seen).not.toHaveBeenCalled()
    stop()
  })

  it('does not fire again while the session stays cleared', async () => {
    const mfa = await owingASession()
    const seen = vi.fn()
    const stop = onSecondFactorCleared(seen)

    aal.currentLevel = 'aal2'
    await mfa.refresh()
    await mfa.refresh()
    await mfa.refresh()

    expect(seen).toHaveBeenCalledTimes(1)
    stop()
  })

  it('does not fire on the FIRST load of an already-cleared session', async () => {
    // A reload of a session that answered its code weeks ago must not look like a
    // gate opening — the boot gate would re-run hydration for no reason.
    const mfa = useMfa()
    const seen = vi.fn()
    const stop = onSecondFactorCleared(seen)

    factors.all = [VERIFIED]
    aal.currentLevel = 'aal2'
    aal.nextLevel = 'aal2'
    await mfa.refresh()

    expect(seen).not.toHaveBeenCalled()
    stop()
  })

  it('stops calling a listener that unsubscribed', async () => {
    const mfa = await owingASession()
    const seen = vi.fn()
    onSecondFactorCleared(seen)()

    aal.currentLevel = 'aal2'
    await mfa.refresh()

    expect(seen).not.toHaveBeenCalled()
  })

  it('still notifies the others when one listener throws', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const mfa = await owingASession()
    const seen = vi.fn()
    const stopBad = onSecondFactorCleared(() => { throw new Error('boom') })
    const stopGood = onSecondFactorCleared(seen)

    aal.currentLevel = 'aal2'
    await mfa.refresh()

    expect(seen).toHaveBeenCalledTimes(1)
    stopBad()
    stopGood()
    warn.mockRestore()
  })
})

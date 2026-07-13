// @vitest-environment happy-dom
import { describe, it, expect, beforeEach } from 'vitest'
import {
  reconcileSnoozed,
  snoozeReconcile,
  clearReconcileSnooze,
  markPullReload,
  alreadyPulledReload,
  establishDeclined,
  declineEstablish,
  clearEstablishDecline
} from '~/sync/guards'

beforeEach(() => {
  sessionStorage.clear()
  localStorage.clear()
})

describe('reconcile snooze (tab-scoped)', () => {
  it('is off until the user dismisses a sheet', () => {
    expect(reconcileSnoozed()).toBe(false)
  })

  it('suppresses re-prompts once snoozed, and lifts on an explicit request', () => {
    snoozeReconcile()
    expect(reconcileSnoozed()).toBe(true)
    clearReconcileSnooze() // the user clicked "Review changes" / "Sync now"
    expect(reconcileSnoozed()).toBe(false)
  })
})

describe('pull → reload loop stop', () => {
  it('does not fire before any pull', () => {
    expect(alreadyPulledReload(5)).toBe(false)
  })

  it('refuses a SECOND pull-reload of the same revision', () => {
    markPullReload(5)
    // The reload happened; reconcile re-runs on boot and would pick 'pull' again.
    expect(alreadyPulledReload(5)).toBe(true) // → convergeToRevision instead of reloading
  })

  it('still allows a genuinely newer revision through', () => {
    markPullReload(5)
    expect(alreadyPulledReload(6)).toBe(false) // a peer pushed rev 6 — catching up is fine
  })
})

describe('establish decline (durable, account-scoped)', () => {
  it('is off until the user declines', () => {
    expect(establishDeclined('user-1')).toBe(false)
  })

  it('remembers a decline so we never nag the same account again', () => {
    declineEstablish('user-1')
    expect(establishDeclined('user-1')).toBe(true)
  })

  it('is scoped to the account that declined — a different user is still asked', () => {
    declineEstablish('user-1')
    expect(establishDeclined('user-2')).toBe(false)
  })

  it('a deliberate push clears it (pushing IS consent to seed the cloud)', () => {
    declineEstablish('user-1')
    clearEstablishDecline()
    expect(establishDeclined('user-1')).toBe(false)
  })

  it('survives a reload — it is a decision, not a boot artefact', () => {
    declineEstablish('user-1')
    sessionStorage.clear() // a new tab / a reload wipes the session guards, not this one
    expect(establishDeclined('user-1')).toBe(true)
  })
})

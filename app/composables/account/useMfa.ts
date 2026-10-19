// Two-factor authentication (TOTP), wrapping supabase.auth.mfa.
//
// Singleton module refs (the useAuth / useApiKey idiom) so the Security tab, the
// sign-in modal and the boot gate all read one reactive source — three surfaces
// disagreeing about whether an account has 2FA is exactly how people get locked
// out.
//
// The vocabulary, because Supabase's is easy to misread:
//
//   factor     the authenticator app itself. `unverified` until its first correct
//              code, `verified` afterwards. An unverified factor protects nothing
//              and is left behind by any abandoned enrolment — which is why
//              `startEnrol` sweeps them before creating a new one.
//   challenge  a short-lived server-side "I am about to check a code for this
//              factor". Every verify needs a fresh one.
//   aal        the SESSION's assurance level. `aal1` = one factor presented
//              (password / OAuth), `aal2` = the second factor cleared since. This
//              is what the server gates on, and the only reason the browser cares
//              is to know whether to show the code prompt.
//
// `nextLevel === 'aal2'` while `currentLevel === 'aal1'` is the one state that
// means "this session must produce a code" — Supabase reports it for exactly the
// accounts that have a verified factor, so it doubles as the enrolment check for a
// session that has just signed in.
//
// Errors are RETURNED, not thrown (the useAuth convention), so a wrong six digits
// renders inline instead of unwinding a sign-in.

import { ref, computed } from 'vue'
import type { RecoveryConsumeResponse, RecoveryGenerateResponse } from '~/utils/security/securityContract'

export interface MfaFactor {
  id: string
  friendlyName: string | null
  status: 'verified' | 'unverified'
  createdAt: string
}

/** What an enrolment hands the UI to render. The secret and the QR are shown once
 *  and never persisted anywhere by us. */
export interface MfaEnrolment {
  factorId: string
  /** An <svg> document from Supabase — rendered via a data: URI, never v-html. */
  qrCode: string
  /** The base32 secret, for people typing it in by hand. */
  secret: string
  uri: string
}

/** The name the authenticator app shows. One per account is all we offer: a second
 *  TOTP factor is a support burden with no security gain over the first. */
export const MFA_FRIENDLY_NAME = 'Nexow'

const _factors = ref<MfaFactor[]>([])
const _loaded = ref(false)
const _busy = ref(false)
const _currentLevel = ref<string | null>(null)
const _nextLevel = ref<string | null>(null)

function msg(error: { message?: string } | null | undefined, fallback: string): string {
  return error?.message?.trim() || fallback
}

// ---- the "gate just cleared" signal -----------------------------------------
//
// Hydration is held back while a session still owes a code (see the boot gate in
// plugins/supabase-auth.client.ts), because an aal1 session on an account with a
// verified factor now reads NOTHING — RLS refuses it (migration 0093). Booting
// into that would present an empty workspace behind the code prompt and invite the
// replication layer to treat "empty" as the truth.
//
// So something has to say when the gate opens. It is announced here rather than
// from the modal because there are two ways through it — the right six digits, and
// a recovery code that removes the factor entirely — and both end in `refresh()`.

type GateListener = () => void
const gateListeners = new Set<GateListener>()

/** Run `fn` the moment this session stops owing a second factor. Returns an
 *  unsubscribe. Listeners are module-level and survive component teardown, which is
 *  the point: the boot gate is not a component. */
export function onSecondFactorCleared(fn: GateListener): () => void {
  gateListeners.add(fn)
  return () => gateListeners.delete(fn)
}

function announceGateCleared(): void {
  for (const fn of [...gateListeners]) {
    try { fn() }
    catch (err) { console.warn('[mfa] gate listener failed', err) }
  }
}

export function useMfa() {
  const client = useSupabaseClient()

  /** Verified factors only — an unverified one is enrolment debris, not protection. */
  const verified = computed(() => _factors.value.filter((f) => f.status === 'verified'))
  const enrolled = computed(() => verified.value.length > 0)
  const loaded = computed(() => _loaded.value)
  const busy = computed(() => _busy.value)

  /** True when THIS session still owes a code. The sign-in modal's whole trigger. */
  const needsChallenge = computed(() => _nextLevel.value === 'aal2' && _currentLevel.value !== 'aal2')
  /** True when this session has cleared the second factor — what the server's
   *  step-up guards check, mirrored here so the UI can explain a 403 instead of
   *  just showing it. */
  const stepped = computed(() => _currentLevel.value === 'aal2')

  async function refresh(): Promise<void> {
    if (!import.meta.client) return
    const owedBefore = _loaded.value && needsChallenge.value
    const [factors, aal] = await Promise.all([
      client.auth.mfa.listFactors(),
      client.auth.mfa.getAuthenticatorAssuranceLevel()
    ])
    _factors.value = (factors.data?.all ?? []).map((f) => ({
      id: f.id,
      friendlyName: f.friendly_name ?? null,
      status: f.status === 'verified' ? 'verified' : 'unverified',
      createdAt: f.created_at
    }))
    _currentLevel.value = aal.data?.currentLevel ?? null
    _nextLevel.value = aal.data?.nextLevel ?? null
    _loaded.value = true
    // Announced on the TRANSITION only. Both ways out of the prompt land here: a
    // correct code raises currentLevel to aal2, and a recovery code deletes the
    // factor so nextLevel drops back to aal1.
    if (owedBefore && !needsChallenge.value) announceGateCleared()
  }

  /** Forget everything on sign-out / account switch, so the next account doesn't
   *  inherit the previous one's answer for a beat. */
  function reset(): void {
    _factors.value = []
    _loaded.value = false
    _currentLevel.value = null
    _nextLevel.value = null
  }

  /**
   * Begin enrolment: returns the QR + secret to show.
   *
   * Sweeps unverified factors first. Supabase refuses a second factor with the same
   * friendly name, so an abandoned enrolment (closed the dialog, lost the tab)
   * would otherwise make every later attempt fail with a message about a factor the
   * user has never successfully used.
   */
  async function startEnrol(): Promise<{ enrolment?: MfaEnrolment; error?: string }> {
    _busy.value = true
    try {
      await refresh()
      for (const stale of _factors.value.filter((f) => f.status === 'unverified')) {
        await client.auth.mfa.unenroll({ factorId: stale.id })
      }
      const { data, error } = await client.auth.mfa.enroll({
        factorType: 'totp',
        friendlyName: MFA_FRIENDLY_NAME
      })
      if (error || !data) return { error: msg(error, 'Could not start two-factor setup') }
      return {
        enrolment: {
          factorId: data.id,
          qrCode: data.totp.qr_code,
          secret: data.totp.secret,
          uri: data.totp.uri
        }
      }
    } finally {
      _busy.value = false
    }
  }

  /** Verify a code against a specific factor. Used for both the last step of
   *  enrolment and the sign-in challenge — same challenge/verify pair either way. */
  async function verifyCode(factorId: string, code: string): Promise<{ error?: string }> {
    _busy.value = true
    try {
      const { data: challenge, error: challengeError } = await client.auth.mfa.challenge({ factorId })
      if (challengeError || !challenge) {
        return { error: msg(challengeError, 'Could not start the verification') }
      }
      const { error } = await client.auth.mfa.verify({
        factorId,
        challengeId: challenge.id,
        code: code.replace(/\D/g, '')
      })
      if (error) return { error: msg(error, 'That code is not right') }
      await refresh()
      return {}
    } finally {
      _busy.value = false
    }
  }

  /** Finish enrolment, then tell the server so it can corroborate and log it. */
  async function completeEnrol(factorId: string, code: string): Promise<{ error?: string }> {
    const result = await verifyCode(factorId, code)
    if (result.error) return result
    void reportState('mfa_enabled')
    return {}
  }

  /** Verify the sign-in challenge for the account's (single) verified factor. */
  async function verifySignIn(code: string): Promise<{ error?: string }> {
    await refresh()
    const factor = verified.value[0]
    if (!factor) return { error: 'No authenticator is set up for this account' }
    return verifyCode(factor.id, code)
  }

  /** Abandon a half-finished enrolment. Best-effort: the sweep in startEnrol is the
   *  guarantee, this is just the tidy path. */
  async function cancelEnrol(factorId: string): Promise<void> {
    try {
      await client.auth.mfa.unenroll({ factorId })
      await refresh()
    } catch {
      /* the next startEnrol sweeps it */
    }
  }

  /**
   * Turn 2FA off. Supabase requires an aal2 session to unenroll a VERIFIED factor,
   * which is the right rule and worth naming: the point of a second factor is that
   * a stolen password can't remove it.
   */
  async function disable(): Promise<{ error?: string }> {
    _busy.value = true
    try {
      await refresh()
      for (const factor of _factors.value) {
        const { error } = await client.auth.mfa.unenroll({ factorId: factor.id })
        if (error) return { error: msg(error, 'Could not turn off two-factor authentication') }
      }
      await refresh()
      void reportState('mfa_disabled')
      return {}
    } finally {
      _busy.value = false
    }
  }

  // ---- recovery codes ------------------------------------------------------

  /** Issue a fresh batch. Returns the plaintext codes ONCE — the caller must show
   *  them there and then, because nothing can retrieve them afterwards. */
  async function generateRecoveryCodes(): Promise<{ codes?: string[]; error?: string }> {
    try {
      const res = await $fetch<RecoveryGenerateResponse>('/api/auth/mfa/recovery', { method: 'POST' })
      return { codes: res.codes }
    } catch (e) {
      return { error: errorText(e, 'Could not generate recovery codes') }
    }
  }

  /** Spend a code to remove the account's factors (the lost-authenticator path).
   *  Does NOT raise this session's assurance level — see the route's header. */
  async function spendRecoveryCode(code: string): Promise<{ removed?: number; error?: string }> {
    try {
      const res = await $fetch<RecoveryConsumeResponse>('/api/auth/mfa/recover', {
        method: 'POST',
        body: { code }
      })
      // The factors were deleted on the SERVER, but auth-js answers both
      // `listFactors()` and `getAuthenticatorAssuranceLevel()` out of the cached
      // session's `user.factors` — neither is a network call. Without a session
      // refresh this browser still believes it owes a code it can no longer be
      // asked for, so `needsChallenge` never flips, the gate never opens, and
      // someone who just recovered their account sits on the wall forever.
      // Best-effort: if the refresh fails the session is gone, and the wall is
      // then exactly where they should be.
      await client.auth.refreshSession().catch(() => {})
      await refresh()
      return { removed: res.removed }
    } catch (e) {
      return { error: errorText(e, 'That code is not valid') }
    }
  }

  /** Ask the server to record an MFA change. It verifies the claim against the
   *  admin API before writing, so this is a nudge, not an assertion. */
  async function reportState(kind: 'mfa_enabled' | 'mfa_disabled'): Promise<void> {
    try {
      await $fetch<unknown>('/api/security/event', { method: 'POST', body: { kind } })
    } catch {
      /* the log is a nicety; never fail an auth change over it */
    }
  }

  return {
    factors: _factors,
    verified,
    enrolled,
    loaded,
    busy,
    needsChallenge,
    stepped,
    refresh,
    reset,
    startEnrol,
    completeEnrol,
    verifySignIn,
    cancelEnrol,
    disable,
    generateRecoveryCodes,
    spendRecoveryCode,
    reportState
  }
}

/** Pull the readable half out of an $fetch rejection (Nitro puts our
 *  statusMessage on `data.statusMessage`). */
function errorText(e: unknown, fallback: string): string {
  const err = e as { data?: { statusMessage?: string; message?: string }; statusMessage?: string; message?: string }
  return err?.data?.statusMessage || err?.data?.message || err?.statusMessage || err?.message || fallback
}

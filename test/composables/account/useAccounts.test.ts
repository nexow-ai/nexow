// Regression guard for seamless multi-account switching.
//
// Supabase refresh tokens are single-use: when switchTo() restores an account
// whose stored access token has expired, setSession() consumes the stored refresh
// token and rotates to a fresh one. If the rotated token is not written back to the
// sealed store, the NEXT switch replays a consumed token → Supabase reuse detection
// revokes the whole session → the user is forced to re-authenticate ("asks me to
// sign in again every time I switch"). These tests lock in that the rotated token is
// re-sealed in-flow (not left to the async auth watcher), and that a silent
// background refresh keeps the active account's stored copy current too.

import { describe, it, expect, beforeEach, vi } from 'vitest'
import { mockNuxtImport } from '@nuxt/test-utils/runtime'
import { useAccounts } from '~/composables/account/useAccounts'
import {
  putAccount,
  setActiveUserId,
  getActiveUserId,
  getSealedSession,
  setSealedSession
} from '~/accounts/db'
import {
  sealSecret,
  openSecret,
  createWrappedActiveKey,
  lockVault,
  __resetDeviceVaultForTests
} from '~/utils/security/deviceVault'
import { importBundle, exportBundle } from '~/backup'
import { saveRecoverySnapshot } from '~/backup/recovery'
import type { SessionTokens } from '~/composables/account/useAuth'

// A stateful fake Supabase auth client. Tokens are encoded as `<uid>|a|<gen>` /
// `<uid>|r|<gen>`; setSession always rotates (modelling an expired access token, the
// path that consumes the refresh token) and refuses a token it has already consumed
// (modelling reuse detection). Shared via vi.hoisted so the mock factories below can
// reach it.
const h = vi.hoisted(() => {
  interface Tok {
    access_token: string
    refresh_token: string
    expires_at?: number
  }
  const userRef: { value: { sub: string } | null } = { value: null }
  let live: Tok | null = null
  const rotations = new Map<string, number>()
  const consumed = new Set<string>()
  const openAuthCalls: unknown[][] = []
  // What profiles.storage_mode the fake returns. 'local' keeps these tests on the
  // legacy bank/restore switch path they were written to lock in (the cloud path is
  // exercised by the sync-layer suites).
  const state = { profileMode: 'local' as 'local' | 'cloud', privacyMoving: false }

  const client = {
    from(_table: string) {
      const builder = {
        select: () => builder,
        eq: () => builder,
        maybeSingle: async () => ({ data: { storage_mode: state.profileMode }, error: null })
      }
      return builder
    },
    auth: {
      async setSession({ access_token, refresh_token }: Tok) {
        if (consumed.has(refresh_token)) {
          // A replayed single-use token: Supabase revokes the session.
          return {
            data: { session: null, user: null },
            error: { name: 'AuthApiError', message: 'refresh_token_already_used', status: 400 }
          }
        }
        consumed.add(refresh_token)
        const uid = access_token.split('|')[0]!
        const gen = (rotations.get(uid) ?? 0) + 1
        rotations.set(uid, gen)
        live = { access_token: `${uid}|a|${gen}`, refresh_token: `${uid}|r|${gen}`, expires_at: 9_999_999_999 }
        userRef.value = { sub: uid }
        return { data: { session: live, user: { id: uid } }, error: null }
      },
      async getSession() {
        return { data: { session: live }, error: null }
      },
      async signOut() {
        return { error: null }
      },
      onAuthStateChange() {
        return { data: { subscription: { unsubscribe() {} } } }
      }
    }
  }

  return {
    client,
    userRef,
    openAuthCalls,
    state,
    openAuth: (...args: unknown[]) => {
      openAuthCalls.push(args)
    },
    setLive(uid: string | null, session: Tok | null) {
      userRef.value = uid ? { sub: uid } : null
      live = session
    },
    reset() {
      userRef.value = null
      live = null
      rotations.clear()
      consumed.clear()
      openAuthCalls.length = 0
      state.profileMode = 'local'
      state.privacyMoving = false
    }
  }
})

// The workspace swap is irrelevant to session persistence — stub the heavy backup /
// rehydrate collaborators so the test exercises only the auth token handling.
vi.mock('~/backup', () => ({
  exportBundle: vi.fn(async () => ({})),
  importBundle: vi.fn(async () => {}),
  emptyBundle: () => ({})
}))
vi.mock('~/backup/recovery', () => ({
  saveRecoverySnapshot: vi.fn(async () => ({ id: 'r1', savedAt: 1, reason: 'switch', summary: {}, bundle: {} })),
  getRecoverySnapshot: vi.fn(async () => null),
  listRecoverySnapshots: vi.fn(async () => []),
  clearRecoverySnapshot: vi.fn(async () => {}),
  openRecoveryBundle: vi.fn(async (s: { bundle: unknown }) => s.bundle),
  summarize: vi.fn(() => ({ widgets: 0, library: 0, groups: 0, connections: 0 }))
}))
vi.mock('~/composables/account/rehydrateWorkspace', () => ({
  rehydrateWorkspace: vi.fn(async () => {})
}))
vi.mock('~/utils/notify', async (importOriginal) => ({
  ...(await importOriginal<typeof import('~/utils/notify')>()),
  notify: vi.fn()
}))
vi.mock('~/composables/account/useAuthModal', () => ({
  useAuthModal: () => ({ openAuth: h.openAuth })
}))
// New collaborator of the mode-aware switch — stubbed for the same reason as the
// backup/rehydrate mocks above: these tests exercise only the token handling.
// (cancelWorkspacesPersist is left real: it only clears a debounce timer.)
vi.mock('~/accounts/logout', () => ({ signOutAndClean: vi.fn(async () => {}) }))
vi.mock('~/accounts/storageMoveGuard', async (importOriginal) => ({
  ...(await importOriginal<typeof import('~/accounts/storageMoveGuard')>()),
  privacyMoveInFlight: () => h.state.privacyMoving
}))

mockNuxtImport('useSupabaseClient', () => () => h.client)
mockNuxtImport('useSupabaseUser', () => () => h.userRef)
mockNuxtImport('useToast', () => () => ({ add: vi.fn(), remove: vi.fn() }))

async function seal(userId: string, tokens: SessionTokens): Promise<void> {
  await setSealedSession(userId, await sealSecret(JSON.stringify(tokens)))
}

async function storedSession(userId: string): Promise<SessionTokens> {
  const sealed = await getSealedSession(userId)
  expect(sealed).toBeDefined()
  return JSON.parse(await openSecret(sealed!)) as SessionTokens
}

describe('useAccounts switch session handling', () => {
  beforeEach(() => {
    h.reset()
    vi.mocked(saveRecoverySnapshot).mockClear()
    vi.mocked(exportBundle).mockClear()
    vi.mocked(importBundle).mockClear()
    // Clear any busy flag left by a previous test's switch.
    useAccounts().busy.value = false
  })

  it('keeps the session and device account intact while widget storage is moving', async () => {
    const target = 'move-protected-target'
    await putAccount({ userId: target, email: 'protected@example.com', username: null, displayName: null, avatarUrl: null, lastActiveAt: 2 })
    h.setLive('current-move-owner', { access_token: 'current-move-owner|a|0', refresh_token: 'current-move-owner|r|0' })
    await setActiveUserId('current-move-owner')
    const accounts = useAccounts()
    await accounts.refresh()
    h.state.privacyMoving = true
    await accounts.switchTo(target)
    await accounts.beginAddAccount()
    await accounts.removeAccount(target)
    const actualLogout = await vi.importActual<typeof import('~/accounts/logout')>('~/accounts/logout')
    const signOut = vi.spyOn(h.client.auth, 'signOut')
    try {
      await actualLogout.signOutAndClean()
      expect(signOut).not.toHaveBeenCalled()
      expect(h.userRef.value).toEqual({ sub: 'current-move-owner' })
      expect(await getActiveUserId()).toBe('current-move-owner')
      expect(accounts.accounts.value.some(account => account.userId === target)).toBe(true)
      expect(h.openAuthCalls).toHaveLength(0)
      expect(exportBundle).not.toHaveBeenCalled()
      expect(importBundle).not.toHaveBeenCalled()
    } finally { signOut.mockRestore() }
  })

  it('re-seals the rotated refresh token after a silent switch (no re-auth prompt)', async () => {
    const b = 'target-rotate'
    await putAccount({ userId: b, email: 'b@example.com', username: null, displayName: null, avatarUrl: null, lastActiveAt: 2 })
    const stale: SessionTokens = { access_token: `${b}|a|0`, refresh_token: `${b}|r|0`, expires_at: 1 }
    await seal(b, stale)
    // Signed out on this device → switch straight into b.
    h.setLive(null, null)
    await setActiveUserId(null)

    const accounts = useAccounts()
    await accounts.refresh()
    await accounts.switchTo(b)

    // The switch completed silently and b is now active.
    expect(h.openAuthCalls).toHaveLength(0)
    expect(await getActiveUserId()).toBe(b)

    // The stored session is the token setSession rotated to — NOT the consumed one.
    const restored = await storedSession(b)
    expect(restored.refresh_token).toBe(`${b}|r|1`)
    expect(restored.refresh_token).not.toBe(stale.refresh_token)
  })

  it('syncActiveSession re-seals the active account after a background token refresh', async () => {
    const a = 'active-refresh'
    await putAccount({ userId: a, email: 'a@example.com', username: null, displayName: null, avatarUrl: null, lastActiveAt: 1 })
    // Stored copy lags: it still holds gen 4 while the live session already rotated to 5.
    await seal(a, { access_token: `${a}|a|4`, refresh_token: `${a}|r|4`, expires_at: 1 })
    h.setLive(a, { access_token: `${a}|a|5`, refresh_token: `${a}|r|5`, expires_at: 9_999_999_999 })
    await setActiveUserId(a)

    await useAccounts().syncActiveSession()

    const restored = await storedSession(a)
    expect(restored.refresh_token).toBe(`${a}|r|5`)
  })

  it('prompts re-auth when the target has no stored session on this device', async () => {
    const c = 'no-session'
    await putAccount({ userId: c, email: 'c@example.com', username: null, displayName: null, avatarUrl: null, lastActiveAt: 3 })
    // Deliberately no sealed session for c.
    h.setLive(null, null)
    await setActiveUserId(null)

    const accounts = useAccounts()
    await accounts.refresh()
    await accounts.switchTo(c)

    expect(h.openAuthCalls.length).toBeGreaterThan(0)
    // The switch did not take effect.
    expect(await getActiveUserId()).toBeNull()
  })

  it('a FAILED switch leaves the outgoing account whole — no half-swapped workspace', async () => {
    // The dangerous case. If we swap local data before authenticating, a rejected session
    // strands the TARGET's widgets under the OUTGOING account's login — and the next
    // reconcile, finding no baseline for that pairing, offers to merge one account's
    // widgets into the other's cloud. Authenticate first; touch nothing on failure.
    const a = 'stay-active'
    const b = 'revoked-target'
    await putAccount({ userId: a, email: 'a@example.com', username: null, displayName: null, avatarUrl: null, lastActiveAt: 1 })
    await putAccount({ userId: b, email: 'b@example.com', username: null, displayName: null, avatarUrl: null, lastActiveAt: 2 })

    // Burn b's refresh token directly on the client (as a background refresh elsewhere
    // would), then leave the now-CONSUMED copy sealed — a stale sealed session. Replaying
    // it makes setSession report reuse detection, exactly as Supabase does after it revokes
    // a session family.
    const dead: SessionTokens = { access_token: `${b}|a|0`, refresh_token: `${b}|r|0`, expires_at: 1 }
    await h.client.auth.setSession({ access_token: dead.access_token, refresh_token: dead.refresh_token })
    await seal(b, dead)

    // a is live and active.
    h.setLive(a, { access_token: `${a}|a|1`, refresh_token: `${a}|r|1`, expires_at: 9_999_999_999 })
    await setActiveUserId(a)
    vi.mocked(importBundle).mockClear()

    const accounts = useAccounts()
    await accounts.refresh()
    await accounts.switchTo(b)

    // The switch was refused...
    expect(h.openAuthCalls.length).toBeGreaterThan(0)
    // ...and crucially, b's workspace was NEVER imported over a's.
    expect(vi.mocked(importBundle)).not.toHaveBeenCalled()
    // a is still the active account.
    expect(await getActiveUserId()).toBe(a)
  })

  it('persistSession seals from the session an auth EVENT carried, not the reactive user ref', async () => {
    // On boot Supabase refreshes the restored session BEFORE useSupabaseUser() populates.
    // A re-seal keyed off that ref would read null, bail, and leave a stale refresh token
    // sealed — which the next switch replays, tripping reuse detection and forcing a full
    // re-login. Sealing from the event's own session is what closes that window.
    const d = 'event-sealed'
    await putAccount({ userId: d, email: 'd@example.com', username: null, displayName: null, avatarUrl: null, lastActiveAt: 4 })
    await seal(d, { access_token: `${d}|a|1`, refresh_token: `${d}|r|1`, expires_at: 1 })

    h.setLive(null, null) // the reactive user ref has NOT populated yet
    await useAccounts().persistSession({
      user: { id: d },
      access_token: `${d}|a|2`,
      refresh_token: `${d}|r|2`,
      expires_at: 9_999_999_999
    })

    const restored = await storedSession(d)
    expect(restored.refresh_token).toBe(`${d}|r|2`)
  })

  it('persistSession is a no-op while App Lock holds the vault (writers fail fast)', async () => {
    // A locked boot fires SIGNED_IN / TOKEN_REFRESHED before the PIN lands. Sealing
    // must not throw or spam the console — syncActiveSession catches up on unlock.
    __resetDeviceVaultForTests(1000)
    await createWrappedActiveKey('1234')
    await lockVault()

    const d = 'locked-seal'
    await putAccount({ userId: d, email: 'd@example.com', username: null, displayName: null, avatarUrl: null, lastActiveAt: 5 })
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})

    await expect(
      useAccounts().persistSession({
        user: { id: d },
        access_token: `${d}|a|1`,
        refresh_token: `${d}|r|1`,
        expires_at: 9_999_999_999
      })
    ).resolves.toBeUndefined()

    expect(await getSealedSession(d)).toBeUndefined()
    expect(warn).not.toHaveBeenCalledWith(
      expect.stringContaining('could not persist session for account switching'),
      expect.anything()
    )
    warn.mockRestore()
    __resetDeviceVaultForTests()
  })
})

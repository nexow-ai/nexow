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
import { sealSecret, openSecret } from '~/utils/security/deviceVault'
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

  const client = {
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
vi.mock('~/utils/notify', () => ({ notify: vi.fn() }))
vi.mock('~/composables/account/useAuthModal', () => ({
  useAuthModal: () => ({ openAuth: h.openAuth })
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

  it('stashes SIGNED-OUT work before a switch overwrites it (never lose a session)', async () => {
    // The switcher is reachable while signed out (it shows whenever the device has stored
    // accounts). Work made in that anonymous session belongs to no account, so there is
    // nowhere to bank it — and switching in used to destroy it outright, with no undo.
    const e = 'has-workspace'
    await putAccount({ userId: e, email: 'e@example.com', username: null, displayName: null, avatarUrl: null, lastActiveAt: 5 })
    await seal(e, { access_token: `${e}|a|0`, refresh_token: `${e}|r|0`, expires_at: 1 })
    h.setLive(null, null) // signed OUT, with local work on screen
    await setActiveUserId(null)

    // The anonymous device is holding a widget.
    vi.mocked(exportBundle).mockResolvedValueOnce({
      widgets: { widgets: [{ widgetId: 'anon-w1' }] },
      connections: []
    } as never)

    const accounts = useAccounts()
    await accounts.refresh()
    await accounts.switchTo(e)

    expect(await getActiveUserId()).toBe(e) // the switch still happened...
    // ...and the anonymous work was stashed as the restorable recovery snapshot first.
    expect(vi.mocked(saveRecoverySnapshot)).toHaveBeenCalledTimes(1)
    const stashed = vi.mocked(saveRecoverySnapshot).mock.calls[0]![0] as { widgets?: { widgets?: unknown[] } }
    expect(stashed.widgets?.widgets).toHaveLength(1)
  })

  it('ABORTS the switch when the signed-out work cannot be stashed', async () => {
    // The safety copy is the only thing that makes the swap reversible. If it fails (a full
    // quota, a dead DB) the switch would destroy work with no way back — so it must not
    // happen at all. A switch that didn't happen is an annoyance; a lost session is not.
    const g = 'stash-fails'
    await putAccount({ userId: g, email: 'g@example.com', username: null, displayName: null, avatarUrl: null, lastActiveAt: 7 })
    await seal(g, { access_token: `${g}|a|0`, refresh_token: `${g}|r|0`, expires_at: 1 })
    h.setLive(null, null)
    await setActiveUserId(null)

    vi.mocked(exportBundle).mockResolvedValueOnce({
      widgets: { widgets: [{ widgetId: 'precious' }] },
      connections: []
    } as never)
    vi.mocked(saveRecoverySnapshot).mockResolvedValueOnce(null) // quota exceeded

    const accounts = useAccounts()
    await accounts.refresh()
    await accounts.switchTo(g)

    // Nothing was replaced, and we did not switch.
    expect(vi.mocked(importBundle)).not.toHaveBeenCalled()
    expect(await getActiveUserId()).toBeNull()
    // A storage failure is not something a login fixes — don't throw an auth modal at them.
    expect(h.openAuthCalls).toHaveLength(0)
  })

  it('does not stash an EMPTY signed-out device (no spurious undo banner)', async () => {
    const f = 'empty-anon'
    await putAccount({ userId: f, email: 'f@example.com', username: null, displayName: null, avatarUrl: null, lastActiveAt: 6 })
    await seal(f, { access_token: `${f}|a|0`, refresh_token: `${f}|r|0`, expires_at: 1 })
    h.setLive(null, null)
    await setActiveUserId(null)
    // exportBundle's default mock returns {} — nothing worth keeping.

    const accounts = useAccounts()
    await accounts.refresh()
    await accounts.switchTo(f)

    expect(await getActiveUserId()).toBe(f)
    expect(vi.mocked(saveRecoverySnapshot)).not.toHaveBeenCalled()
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
})

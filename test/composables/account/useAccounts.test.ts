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
})

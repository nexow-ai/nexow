// The auth surface cloud sync gates every network call on.
//
// Holds the Supabase client + the reactive user captured once from a Nuxt context (see
// useSync's init), and exposes the two id accessors the rest of the sync layer uses:
//
//   uid()      — cheap, synchronous, may be STALE. Fine for advisory/local-only work.
//   liveUid()  — authoritative. Refreshes a lapsed token first; null when there is no
//                recoverable session, so the caller SKIPS QUIETLY instead of firing a
//                doomed request. Every Storage/PostgREST call must gate on this one.

import type { Ref } from 'vue'
import type { SupabaseClient } from '@supabase/supabase-js'

// Refresh a token this close to (or past) expiry rather than firing a request that
// races it.
const TOKEN_REFRESH_SKEW_MS = 30_000

let _client: SupabaseClient | null = null
// useSupabaseUser() holds the JWT claims (not a User), so the id is `sub`.
let _user: Ref<{ sub?: string; id?: string } | null> | null = null

/** Capture the Nuxt-context singletons once, from useSync's client-side init. */
export function setSyncSession(client: SupabaseClient, user: Ref<{ sub?: string; id?: string } | null>): void {
  _client = client
  _user = user
}

/** The Supabase client, or null before init / on the server. */
export function syncClient(): SupabaseClient | null {
  return _client
}

/** The signed-in user's id from the JWT claims (`sub`), or null.
 *
 *  CHEAP but possibly STALE — the claims stay populated after the access token expires.
 *  Use only for local-only work (status refresh, baseline scoping). Never gate a network
 *  call on this; use liveUid(). */
export function uid(): string | null {
  const u = _user?.value
  return u?.sub ?? u?.id ?? null
}

/** Is a user signed in? (JWT claims carry the id as `sub`.) */
export function signedIn(): boolean {
  return uid() != null
}

/** The reactive user ref, for computeds that must re-evaluate on sign-in/out. */
export function userRef(): Ref<{ sub?: string; id?: string } | null> | null {
  return _user
}

/**
 * The signed-in user's id, but ONLY when we hold a LIVE access token — refreshing a
 * lapsed/near-expiry one first.
 *
 * Why this exists: `useSupabaseUser()` (and thus `uid()`) stays populated from persisted
 * claims even after the access token has expired. A naive gate then builds a valid
 * `<uid>/…` path yet fires the request UNAUTHENTICATED, and Storage RLS rejects it — a
 * 403 "new row violates row-level security policy" on upload, and "Object not found" on
 * download (RLS hides the object rather than revealing it exists). In practice this hits
 * the 20s auto-push / visibility handlers running in a long-backgrounded tab whose
 * refresh timer was throttled, so the doomed request also spams an error toast on every
 * tick.
 *
 * `getSession()` reads local storage and transparently refreshes an already-expired token
 * (its only network call); the refreshed token propagates to the storage/postgrest
 * sub-clients. We additionally force a refresh inside the skew window. Returns null — so
 * the caller SKIPS QUIETLY (no error toast) — when there is no recoverable session.
 */
export async function liveUid(): Promise<string | null> {
  if (!_client) return null
  try {
    const { data, error } = await _client.auth.getSession()
    let session = data.session
    if (error || !session) return null
    const expMs = (session.expires_at ?? 0) * 1000
    if (expMs && expMs - Date.now() < TOKEN_REFRESH_SKEW_MS) {
      const refreshed = await _client.auth.refreshSession()
      if (refreshed.error || !refreshed.data.session) return null
      session = refreshed.data.session
    }
    return session.user?.id ?? null
  } catch {
    return null
  }
}

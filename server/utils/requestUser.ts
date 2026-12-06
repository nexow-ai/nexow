// Who is calling a platform-AI route.
//
// The web signs in with the Supabase session cookie. The mobile app has no cookie:
// it sends `Authorization: Bearer <supabase access token>`, the same token the
// private embed routes already accept (server/api/mobile/). Both resolve to the
// same auth user id, so credits, jobs and collab billing never know which surface
// asked.
//
// A Bearer header that is present but invalid is a 401. It never falls through to
// the cookie: a caller that chose a token meant that token.

import { createError, type H3Event } from 'h3'
import { createClient, type JwtPayload, type SupabaseClient } from '@supabase/supabase-js'
import { serverSupabaseUser, serverSupabaseClient } from '#supabase/server'
import type { Database } from '~/types/database.types'
import { authUserId } from './authUserId'
import { assertNotConnectedAppToken, bearerTokenFromAuthorization, userIdFromBearerToken } from './widgetEmbed'

/** The Authorization header, read defensively: node tests hand routes a bare `{}`. */
function bearerOf(event: H3Event): string | null {
  const token = bearerTokenFromAuthorization((event as Partial<H3Event>).headers?.get('authorization'))
  // A connected app's token (Claude's) is for /mcp only — see assertNotConnectedAppToken.
  if (token) assertNotConnectedAppToken(token)
  return token
}

/**
 * The anon client, for the paths that authenticate a token rather than a cookie.
 *
 * With [token], every request it makes carries that Authorization header, so
 * PostgREST resolves `auth.uid()` to its owner and the existing policies do the
 * rest. Without one, it is the plain anon client — enough to verify a token
 * against the auth server, and nothing more.
 */
function anonClient(token?: string): SupabaseClient<Database> {
  const config = useRuntimeConfig() as unknown as {
    public: { supabase?: { url?: string; key?: string } }
  }
  const url = config.public.supabase?.url
  const key = config.public.supabase?.key
  if (!url || !key) throw new Error('Missing Supabase public URL or key')

  return createClient<Database>(url, key, {
    global: token ? { headers: { Authorization: `Bearer ${token}` } } : undefined,
    auth: { detectSessionInUrl: false, persistSession: false, autoRefreshToken: false }
  })
}

const resolvedUserIds = new WeakMap<H3Event, Promise<string | null>>()

/** The caller's auth user id, or null when the request carries no session at all. Resolved
 *  once per request: the Bearer path is an auth-server round trip, and a route may check
 *  up front and again inside a helper (the credit gate). */
export function requestUserId(event: H3Event): Promise<string | null> {
  let pending = resolvedUserIds.get(event)
  if (!pending) resolvedUserIds.set(event, (pending = resolveUserId(event)))
  return pending
}

async function resolveUserId(event: H3Event): Promise<string | null> {
  const token = bearerOf(event)
  if (token) return userIdFromBearerToken(token)

  const user = await serverSupabaseUser(event)
  return user ? authUserId(user) : null
}

/** The caller's auth user id, or a 401 with `message`. Callers keep their exact wording:
 *  some clients map it to copy (e.g. `not_signed_in` in app/community/calls/callApi.ts). */
export async function requireUserId(event: H3Event, message = 'Sign in first'): Promise<string> {
  const userId = await requestUserId(event)
  if (!userId) throw createError({ statusCode: 401, statusMessage: message })
  return userId
}

/**
 * The caller's auth user id, confirmed with the auth server that the session is still alive.
 *
 * requestUserId's cookie path only verifies the JWT, which stays valid until it expires even
 * after the session behind it is signed out. That's fine for a read. A route that hands out
 * something durable needs this instead, or a revoked token could buy its way back in.
 */
export async function requestLiveUserId(event: H3Event): Promise<string | null> {
  const token = bearerOf(event)
  if (token) return userIdFromBearerToken(token)

  const client = await serverSupabaseClient<Database>(event)
  const { data, error } = await client.auth.getUser()
  if (error && (error.status === 0 || (error.status ?? 0) >= 500)) {
    throw createError({ statusCode: 503, statusMessage: 'Sign-in service temporarily unavailable' })
  }
  return data.user?.id ?? null
}

/**
 * The caller's VERIFIED JWT claims, or null when there is no session.
 *
 * For the handful of routes that need more than the user id — the device
 * heartbeat reads `session_id`, which is a token claim and not a column
 * anywhere. `serverSupabaseUser` already hands the cookie path its claims; the
 * Bearer path goes through `getClaims`, which verifies the signature rather
 * than decoding and hoping. Reading claims out of an unverified token is how a
 * session id becomes whatever the caller typed.
 */
export async function requestUserClaims(event: H3Event): Promise<JwtPayload | null> {
  const token = bearerOf(event)
  if (!token) return (await serverSupabaseUser(event)) ?? null

  const { data, error } = await anonClient().auth.getClaims(token)
  if (error || !data?.claims?.sub) {
    throw createError({ statusCode: 401, statusMessage: 'Invalid mobile session token' })
  }
  return data.claims as JwtPayload
}

/**
 * A Supabase client that RLS sees AS THE CALLER — cookie or Bearer.
 *
 * `serverSupabaseClient` builds its client from the session cookie, so on a
 * Bearer request it carries no session at all: every RLS-scoped read comes back
 * empty, and the route reports an empty account rather than the refusal it
 * actually is. Swapping such a route to the service role would work and would
 * also throw away the policy that makes "only your own row" true.
 *
 * So a Bearer caller gets the anon client with its token attached, where
 * `auth.uid()` resolves to that user and every existing policy applies
 * unchanged. Use this wherever a route reads through RLS; a route that already
 * holds the service role needs only [requestUserId].
 */
export async function requestClient(event: H3Event): Promise<SupabaseClient<Database>> {
  const token = bearerOf(event)
  return token ? anonClient(token) : serverSupabaseClient<Database>(event)
}

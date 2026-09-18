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

import type { H3Event } from 'h3'
import { serverSupabaseUser } from '#supabase/server'
import { authUserId } from './authUserId'
import { serviceRoleClient } from './supabaseService'
import { bearerTokenFromAuthorization, userIdFromBearerToken } from './widgetEmbed'

/** The caller's auth user id, or null when the request carries no session at all. */
export async function requestUserId(event: H3Event): Promise<string | null> {
  // Read defensively: node tests hand routes a bare `{}` for the event.
  const token = bearerTokenFromAuthorization((event as Partial<H3Event>).headers?.get('authorization'))
  if (token) return userIdFromBearerToken(token, serviceRoleClient())

  const user = await serverSupabaseUser(event)
  return user ? authUserId(user) : null
}

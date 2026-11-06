// Account-level connection guards, enforced on every authenticated API request:
// the IP deny list (Settings → Devices) and the trusted-country location guard
// (Settings → Security, Sponsor).
//
// The device heartbeat has always refused a blocked caller, but that alone meant
// "blocked" took up to one heartbeat interval to bite on every OTHER route — and
// never bit at all on a client that doesn't heartbeat. If someone blocks an address
// because they don't recognise the session on it, the session must stop being able
// to read their vault NOW, not in five minutes. The location guard has exactly the
// same requirement, so it rides the same middleware rather than growing a second
// enforcement point that could disagree with this one.
//
// So this runs where the guard middleware already runs, after it (`1.` orders
// behind `0.guard`), and turns both lists into what the user thinks they bought.
//
// Cost control, in order:
//   1. only `/api/` paths, minus the routes that have no account behind them;
//   2. only when an auth cookie is actually present — an anonymous request does no
//      work at all;
//   3. claims are resolved locally (asymmetric JWT verification, no round trip) and
//      the Supabase client is already memoized on the event by @nuxtjs/supabase;
//   4. both lists come from a 30-second per-user cache;
//   5. the country comes from what the edge already attached to the request — no
//      lookup, no third party, no round trip.
//
// Fails OPEN in three places, each on purpose: an unreadable deny list or policy
// lets the request through (a database hiccup must not 403 the entire site, and the
// heartbeat's fail-CLOSED read still ends the session within a tick), and an
// unplaceable address passes the location guard (see countryAllowed — refusing
// every VPN and every un-CDN'd request would lock people out of their own accounts).

import type { H3Event } from 'h3'
import { serverSupabaseUser } from '#supabase/server'
import { clientIp, edgeCountryCode } from '../utils/deviceGeo'
import { findBlockingRule } from '../utils/ipBlocks'
import { cachedIpBlocks } from '../utils/ipBlockCache'
import { cachedSecurityPolicy } from '../utils/securityPolicyCache'
import { hasClearedSecondFactor } from '../utils/sessionAal'
import { countryAllowed } from '~/utils/security/securityContract'
import { serviceRoleClient } from '../utils/supabaseService'

/**
 * Routes deliberately outside the deny list.
 *
 * The Stripe webhook arrives from Stripe's egress and carries no user. The public
 * profile/post readers are the signed-out web surface — an account's deny list is
 * about ITS sessions, not about who may read a page it published. `/api/auth/` is
 * pre-session by definition (an email-existence lookup has no account to check).
 *
 * A one-time sign-in link is judged against the rules of the account it signs in to, inside
 * the route (assertWidgetAppTicketOwnerAllowed). A cookie it happens to carry belongs to
 * whoever was signed in on that host before, whose rules aren't the question.
 */
const EXEMPT = ['/api/billing/webhook', '/api/phones/twilio/', '/api/public-profile', '/api/public-post', '/api/auth/', '/api/health', '/api/widget-app/tickets/peek', '/api/widget-app/tickets/redeem']

/** Cheap "could there be a session?" test — avoids resolving claims for anonymous
 *  traffic. Supabase auth cookies are `sb-<ref>-auth-token`; the prefix is
 *  configurable, so match the family loosely and let the claims call be the truth. */
function hasAuthCookie(event: H3Event): boolean {
  const cookie = getRequestHeader(event, 'cookie')
  if (!cookie) return false
  return /(?:^|;\s*)sb[-_][^=]*auth/i.test(cookie)
}

export default defineEventHandler(async (event) => {
  const path = (event.path || '').split('?')[0] ?? ''
  if (!path.startsWith('/api/')) return
  if (EXEMPT.some((prefix) => path.startsWith(prefix))) return
  if (!hasAuthCookie(event)) return
  const probe = path.startsWith('/api/screens/collab')
  const p0 = Date.now()
  const pstep = (name: string) => { if (probe) console.log(`[collab-probe] mw:${name} +${Date.now() - p0}ms`) }
  pstep('enter')

  let user: Awaited<ReturnType<typeof serverSupabaseUser>> | null = null
  let userId: string | null = null
  try {
    user = await serverSupabaseUser(event)
    userId = (user?.sub ?? (user as { id?: string } | null)?.id) ?? null
  } catch {
    // An expired or malformed token is the route's business, not ours — it will
    // 401 on its own. Nothing to check here.
    return
  }
  pstep('serverSupabaseUser')
  if (!userId) return

  const supabase = serviceRoleClient()

  const ip = clientIp(event)
  // No address to judge — the deny list can't be evaluated, but the location guard
  // still can (the edge attaches a country even where it won't attach an address).
  if (ip) {
    const blocks = await cachedIpBlocks(supabase, userId)
    const blocking = blocks?.length ? findBlockingRule(ip, blocks) : null
    if (blocking) {
      // Same shape the heartbeat throws, so the client's eviction path (403 → sign
      // out) is one branch rather than two.
      throw createError({
        statusCode: 403,
        statusMessage: 'This IP address is blocked for your account',
        data: { blocked: true, reason: 'ip', rule: blocking.ip }
      })
    }
  }

  // The location guard runs second: an address the owner has explicitly blocked is
  // a more specific answer than "wrong country", and the message should say so.
  pstep('cachedIpBlocks')
  const guard = await cachedSecurityPolicy(supabase, userId)
  pstep('cachedSecurityPolicy')
  const allowed = guard?.policy.allowedCountries ?? []
  if (!allowed.length) return

  const country = edgeCountryCode(event)
  if (countryAllowed(country, allowed)) return

  // The escape hatch, and the reason arming the guard requires two-factor: a session
  // that has CLEARED the second factor may still reach the Security surface, so an
  // unplanned trip is one TOTP code away from being fixed rather than a permanent
  // lockout. The whole `/api/security/` prefix, not just the write: editing the
  // trusted list blind — with no way to read which countries are on it — is not a
  // usable escape hatch. Everything else stays refused, so a stolen password on its
  // own still buys nothing, which is the only thing this exemption must not give away.
  if (path.startsWith('/api/security/') && hasClearedSecondFactor(user)) return

  throw createError({
    statusCode: 403,
    statusMessage: 'Your account only allows connections from its trusted countries',
    data: { blocked: true, reason: 'country', rule: country ?? '??' }
  })
})

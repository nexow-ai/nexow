// One-time sign-in links for installed widget apps (see migration 0185 for why they exist).
//
// A ticket is 256 random bits, of which only the sha256 is stored. It is claimed by a single
// conditional update, so two concurrent redeems cannot both win. Redeeming mints a full
// session, which makes these routes security-sensitive: every check that a cookie request
// gets from server/middleware/1.ipblock.ts is repeated here, because a ticket request has no
// cookie for that middleware to act on.

import { createError, type H3Event } from 'h3'
import type { SupabaseClient } from '@supabase/supabase-js'
import type { Database } from '~/types/database.types'
import { countryAllowed } from '~/utils/security/securityContract'
import { WIDGET_APP_TICKET_RE } from '~/widgets/pwa/contract'
import { clientIp, edgeCountryCode } from './deviceGeo'
import { findBlockingRule } from './ipBlocks'
import { cachedIpBlocks } from './ipBlockCache'
import { cachedSecurityPolicy } from './securityPolicyCache'

type Db = SupabaseClient<Database>

export type WidgetAppTicketKind = 'same-device' | 'other-device' | 'launch'

export const WIDGET_APP_TICKET_KINDS: readonly WidgetAppTicketKind[] = ['same-device', 'other-device', 'launch']

/**
 * - same-device: the popup or tab the install just opened. Redeemed within seconds.
 * - other-device: shown as a QR code, so it has to survive someone finding their phone. It
 *   always asks "continue as…?" before redeeming.
 * - launch: travels through iOS's Add to Home Screen into the new app, so it has to survive
 *   the person following the steps and opening the icon.
 */
export const WIDGET_APP_TICKET_TTL_MS: Record<WidgetAppTicketKind, number> = {
  'same-device': 2 * 60_000,
  'other-device': 5 * 60_000,
  'launch': 30 * 60_000
}

/** Dead rows are kept this long, then cleared when their owner next issues one. */
const DEAD_TICKET_RETENTION_MS = 24 * 60 * 60_000

export interface WidgetAppTicketRow {
  id: string
  user_id: string
  widget_id: string
  kind: WidgetAppTicketKind
  session_id: string
  expires_at: string
}

const COLUMNS = 'id, user_id, widget_id, kind, session_id, expires_at'

export function parseWidgetAppTicket(value: unknown): string {
  if (typeof value !== 'string' || !WIDGET_APP_TICKET_RE.test(value)) {
    throw createError({ statusCode: 400, statusMessage: 'Invalid link' })
  }
  return value
}

export async function hashWidgetAppTicket(ticket: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(ticket))
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('')
}

export async function issueWidgetAppTicket(
  db: Db,
  input: { userId: string; widgetId: string; kind: WidgetAppTicketKind; sessionId: string },
  now = Date.now()
): Promise<{ ticket: string; expiresAt: string }> {
  // Best effort: a failed sweep must not cost anyone their install.
  await db
    .from('widget_app_tickets')
    .delete()
    .eq('user_id', input.userId)
    .lt('expires_at', new Date(now - DEAD_TICKET_RETENTION_MS).toISOString())
    .then(() => undefined, () => undefined)

  const bytes = crypto.getRandomValues(new Uint8Array(32))
  const ticket = btoa(String.fromCharCode(...bytes)).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '')
  const expiresAt = new Date(now + WIDGET_APP_TICKET_TTL_MS[input.kind]).toISOString()
  const { error } = await db.from('widget_app_tickets').insert({
    token_hash: await hashWidgetAppTicket(ticket),
    user_id: input.userId,
    widget_id: input.widgetId,
    kind: input.kind,
    session_id: input.sessionId,
    expires_at: expiresAt
  })
  if (error) throw createError({ statusCode: 500, statusMessage: 'Could not create the link' })
  return { ticket, expiresAt }
}

/** The live ticket behind this value, without using it up. Null when spent or expired. */
export async function peekWidgetAppTicket(db: Db, ticket: string, now = Date.now()): Promise<WidgetAppTicketRow | null> {
  const { data, error } = await db
    .from('widget_app_tickets')
    .select(COLUMNS)
    .eq('token_hash', await hashWidgetAppTicket(ticket))
    .is('consumed_at', null)
    .gt('expires_at', new Date(now).toISOString())
    .maybeSingle()
  if (error) throw createError({ statusCode: 500, statusMessage: 'Could not read the link' })
  return (data as WidgetAppTicketRow | null) ?? null
}

/**
 * Use it up. One statement does the lookup AND the claim: the filters in the WHERE mean two
 * concurrent requests carrying the same ticket can't both win, because the second updates
 * zero rows. (A plain select-then-update would race.)
 */
export async function claimWidgetAppTicket(db: Db, ticket: string, now = Date.now()): Promise<WidgetAppTicketRow | null> {
  const stamp = new Date(now).toISOString()
  const { data, error } = await db
    .from('widget_app_tickets')
    .update({ consumed_at: stamp })
    .eq('token_hash', await hashWidgetAppTicket(ticket))
    .is('consumed_at', null)
    .gt('expires_at', stamp)
    .select(COLUMNS)
  if (error) throw createError({ statusCode: 500, statusMessage: 'Could not read the link' })
  return (data?.[0] as WidgetAppTicketRow | undefined) ?? null
}

/**
 * Whether the session that made a ticket is still signed in. A ticket can outlive it by up to
 * its whole lifetime, and "sign out everywhere" or a password change go straight from the
 * browser to the auth server, so nothing here gets a chance to delete tickets at that moment.
 * Checking when it's used is what makes signing out end them. Fails closed.
 */
export async function widgetAppTicketSessionAlive(db: Db, sessionId: string): Promise<boolean> {
  const { data, error } = await db.rpc('widget_app_session_alive', { p_session: sessionId })
  if (error) throw createError({ statusCode: 502, statusMessage: 'Sign-in service temporarily unavailable' })
  return data === true
}

/** Give a claimed ticket back after a failure that was ours, so a transient error doesn't
 *  burn the link. It keeps its original expiry. */
export async function releaseWidgetAppTicket(db: Db, id: string): Promise<void> {
  await db.from('widget_app_tickets').update({ consumed_at: null }).eq('id', id).then(() => undefined, () => undefined)
}

/**
 * The owner's own connection rules, applied to whoever holds their link.
 *
 * server/middleware/1.ipblock.ts enforces these for every signed-in request, but it keys on
 * the auth cookie, and a ticket request has none. Without this, a link would hand a session
 * to an address the owner blocked. The refusal has the middleware's exact shape, so the
 * client has one branch for it.
 */
export async function assertWidgetAppTicketOwnerAllowed(event: H3Event, db: Db, userId: string): Promise<void> {
  const ip = clientIp(event)
  if (ip) {
    const blocks = await cachedIpBlocks(db, userId)
    const blocking = blocks?.length ? findBlockingRule(ip, blocks) : null
    if (blocking) {
      throw createError({
        statusCode: 403,
        statusMessage: 'This IP address is blocked for your account',
        data: { blocked: true, reason: 'ip', rule: blocking.ip }
      })
    }
  }
  const guard = await cachedSecurityPolicy(db, userId)
  const allowed = guard?.policy.allowedCountries ?? []
  if (!allowed.length) return
  const country = edgeCountryCode(event)
  if (countryAllowed(country, allowed)) return
  throw createError({
    statusCode: 403,
    statusMessage: 'Your account only allows connections from its trusted countries',
    data: { blocked: true, reason: 'country', rule: country ?? '??' }
  })
}

/** Enough to recognise the account without publishing the address: a***@gmail.com. */
export function maskWidgetAppEmail(email: string | null | undefined): string | null {
  if (!email) return null
  const at = email.lastIndexOf('@')
  if (at < 1) return null
  return `${email[0]}***${email.slice(at)}`
}

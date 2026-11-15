// The glance feed: what a native home screen widget reads with the app closed.
//
// See supabase/migrations/0186_glance_feed_tokens.sql for why it has its own
// token. In short: the iOS extension and the Android widget refresh on their
// own schedule, they must never hold the account's session, and what they
// need — the account's glances, lock-screen text by contract — is all this
// token can ever read.
//
// The token travels in `X-Glance-Token`, never in Authorization: every route
// that reads Authorization treats it as a Supabase session (requestUser.ts),
// and a header no other route looks at cannot be mistaken for one.

import { createHash } from 'node:crypto'
import type { H3Event } from 'h3'
import { createError, getRequestHeader } from 'h3'
import type { SupabaseClient } from '@supabase/supabase-js'
import type { Database } from '~/types/database.types'
import { GLANCE_VERSION, normalizeGlance, type Glance } from '~/native/glanceContract'
import { GLANCE_COLLECTION } from './widgetGlance'

type Db = SupabaseClient<Database>

export const GLANCE_FEED_TOKEN_PREFIX = 'ngf_'
export const GLANCE_FEED_HEADER = 'x-glance-token'

/** Active tokens per account: one per device is plenty; past this the oldest go. */
export const MAX_GLANCE_FEED_TOKENS = 10

/** last_used_at is a convenience, not an audit log: written at most this often. */
const TOUCH_EVERY_MS = 10 * 60_000

const TOKEN_RE = /^ngf_[A-Za-z0-9_-]{40,64}$/

export function hashGlanceFeedToken(token: string): string {
  return createHash('sha256').update(token, 'utf8').digest('hex')
}

/** A new token from 32 random bytes: the plaintext (handed over once) and its hash. */
export function mintGlanceFeedToken(randomBytes: Uint8Array): { token: string, hash: string } {
  let binary = ''
  for (const byte of randomBytes) binary += String.fromCharCode(byte)
  const body = btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
  const token = `${GLANCE_FEED_TOKEN_PREFIX}${body}`
  return { token, hash: hashGlanceFeedToken(token) }
}

export function isGlanceFeedToken(value: unknown): value is string {
  return typeof value === 'string' && TOKEN_RE.test(value)
}

/** The token on [event], or a 401. */
export function requireGlanceFeedToken(event: H3Event): string {
  const value = getRequestHeader(event, GLANCE_FEED_HEADER)?.trim()
  if (!isGlanceFeedToken(value)) {
    throw createError({ statusCode: 401, statusMessage: 'Missing or invalid glance token' })
  }
  return value
}

/**
 * Mint a token for [userId]'s device. [replaces], when it is one of that
 * account's tokens, is revoked in the same call (the app rotating its token
 * on sign-in). Past MAX_GLANCE_FEED_TOKENS active ones, the oldest are revoked.
 */
export async function issueGlanceFeedToken(
  db: Db,
  userId: string,
  opts: { label?: string | null, replaces?: string | null, randomBytes?: Uint8Array } = {}
): Promise<string> {
  const bytes = opts.randomBytes ?? crypto.getRandomValues(new Uint8Array(32))
  const { token, hash } = mintGlanceFeedToken(bytes)
  const label = typeof opts.label === 'string' ? opts.label.trim().slice(0, 40) || null : null
  const now = new Date().toISOString()

  if (isGlanceFeedToken(opts.replaces)) {
    await db
      .from('glance_feed_tokens')
      .update({ revoked_at: now })
      .eq('user_id', userId)
      .eq('token_hash', hashGlanceFeedToken(opts.replaces))
      .is('revoked_at', null)
  }

  const { error } = await db.from('glance_feed_tokens').insert({ user_id: userId, token_hash: hash, label })
  if (error) throw createError({ statusCode: 500, statusMessage: `Glance token write failed: ${error.message}` })

  const { data: active } = await db
    .from('glance_feed_tokens')
    .select('id')
    .eq('user_id', userId)
    .is('revoked_at', null)
    .order('created_at', { ascending: false })
  const extra = (active ?? []).slice(MAX_GLANCE_FEED_TOKENS).map((r) => r.id)
  if (extra.length) {
    await db.from('glance_feed_tokens').update({ revoked_at: now }).in('id', extra)
  }
  return token
}

/** The account a live token belongs to, or null. */
export async function resolveGlanceFeedToken(db: Db, token: string, now: number = Date.now()): Promise<string | null> {
  const { data, error } = await db
    .from('glance_feed_tokens')
    .select('id, user_id, last_used_at')
    .eq('token_hash', hashGlanceFeedToken(token))
    .is('revoked_at', null)
    .maybeSingle()
  if (error) throw createError({ statusCode: 500, statusMessage: `Glance token lookup failed: ${error.message}` })
  if (!data) return null
  const last = data.last_used_at ? Date.parse(data.last_used_at) : 0
  if (!Number.isFinite(last) || now - last > TOUCH_EVERY_MS) {
    // Best effort: a failed touch must never fail the read.
    await db
      .from('glance_feed_tokens')
      .update({ last_used_at: new Date(now).toISOString() })
      .eq('id', data.id)
      .then(() => undefined, () => undefined)
  }
  return data.user_id
}

/** Revoke [token]. True when it was live. Needs nothing but the token itself. */
export async function revokeGlanceFeedToken(db: Db, token: string): Promise<boolean> {
  const { data, error } = await db
    .from('glance_feed_tokens')
    .update({ revoked_at: new Date().toISOString() })
    .eq('token_hash', hashGlanceFeedToken(token))
    .is('revoked_at', null)
    .select('id')
  if (error) throw createError({ statusCode: 500, statusMessage: `Glance token revoke failed: ${error.message}` })
  return (data ?? []).length > 0
}

export interface GlanceFeed {
  v: typeof GLANCE_VERSION
  /** Server clock, unix ms. */
  at: number
  /** Live heads let native caches detect deleted or changed widgets. */
  widgets: Record<string, { versionId: string | null }>
  /** By widget id; a widget without a glance is simply absent. */
  glances: Record<string, Glance>
}

/**
 * Every glance of [userId]'s widgets that still exist. A deleted widget's
 * glance is left out even if its tombstone has not landed yet.
 */
export function parseGlanceFeedIds(value: unknown): string[] | undefined {
  if (value === undefined) return undefined
  if (typeof value !== 'string') throw createError({ statusCode: 400, statusMessage: 'Invalid widget ids' })
  const ids = [...new Set(value.split(','))]
  if (!ids.length || ids.length > 30 || ids.some(id => !/^[A-Za-z0-9_-]{1,128}$/.test(id))) throw createError({ statusCode: 400, statusMessage: 'Choose at most 30 widget ids' })
  return ids
}

export async function readGlanceFeed(db: Db, userId: string, now: number = Date.now(), ids?: readonly string[]): Promise<GlanceFeed> {
  const documents = (collection: string) => {
    let query = db.from('user_docs').select('doc_id, data, origin')
      .eq('user_id', userId).eq('collection', collection).eq('deleted', false)
    if (ids) query = query.in('doc_id', [...ids])
    return query
  }
  const [glances, heads] = await Promise.all([documents(GLANCE_COLLECTION), documents('widget')])

  if (glances.error) throw createError({ statusCode: 500, statusMessage: `Glance read failed: ${glances.error.message}` })
  if (heads.error) throw createError({ statusCode: 500, statusMessage: `Widget read failed: ${heads.error.message}` })

  const live = new Set(((heads.data ?? []) as { doc_id: string }[]).map((r) => r.doc_id))
  const liveVersions=new Map(((heads.data ?? []) as {doc_id:string,data:{activeVersionId?:unknown}|null}[]).map(row=>[row.doc_id,row.data?.activeVersionId]))
  const out: Record<string, Glance> = {}
  for (const row of (glances.data ?? []) as { doc_id: string, data: unknown, origin?: string | null }[]) {
    if (!live.has(row.doc_id)) continue
    if (row.origin?.startsWith('native-glance:') && row.origin.slice('native-glance:'.length)!==liveVersions.get(row.doc_id)) continue
    const g = row.data as Glance | null
    if (!g || typeof g !== 'object' || g.v !== GLANCE_VERSION) continue
    // Checked against the contract again on the way out. These rows are the account's own, which
    // its session can also write straight through PostgREST, and an extension handed something
    // its template can't draw shows a blank widget. Keeps the stored stamp: normalizing twice is
    // a no-op, and it's the server's own clock from the first time.
    const checked = normalizeGlance(g, Number.isFinite(g.updatedAt) ? g.updatedAt : 0)
    if (checked.ok) out[row.doc_id] = checked.glance
  }
  const widgets: GlanceFeed['widgets'] = {}
  for (const row of (heads.data ?? []) as { doc_id: string, data: { activeVersionId?: unknown } | null }[]) {
    widgets[row.doc_id] = { versionId: typeof row.data?.activeVersionId === 'string' ? row.data.activeVersionId : null }
  }
  return { v: GLANCE_VERSION, at: now, widgets, glances: out }
}

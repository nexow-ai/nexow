// Shared write path for the three public-form records (contact messages, bug
// reports, newsletter signups — tables from migration 0199).
//
// The rule these routes live by: a submission is NEVER lost and NEVER turns into
// a 5xx because storage is unavailable. Deploys ship before migrations are applied
// (and dev/stg/main share one database), so the table may simply not exist yet —
// PostgREST answers that with PGRST205 (not 42P01). A missing service key makes
// serviceRoleClient() throw. Either way, and on any other insert error, the record
// goes to the log line these routes have always written, the error CODE is logged
// once (never the payload a second time), and the caller still answers 2xx.

import type { SupabaseClient } from '@supabase/supabase-js'
import type { Database } from '~/types/database.types'
import { pgSafe } from '~/sync/pgSafe'
import { serviceRoleClient } from './supabaseService'

/** user_agent / origin are raw request headers with no cap of their own; the
 *  columns are capped at this (see 0199). */
export const HEADER_COLUMN_MAX = 512

/** Clip an unbounded header value to the column cap without splitting a
 *  surrogate pair (a lone surrogate would make PostgREST reject the row). */
export function clipHeader(value: string | null | undefined, max = HEADER_COLUMN_MAX): string | null {
  if (typeof value !== 'string' || value.length === 0) return null
  if (value.length <= max) return value
  return value.slice(0, max).replace(/[\ud800-\udbff]$/, '')
}

/** Epoch ms → the timestamptz literal PostgREST takes. */
export function isoTime(epochMs: number): string {
  return new Date(epochMs).toISOString()
}

type PostgrestLike = PromiseLike<{ error: { code?: string | null } | null }>

/** Run one write with the service role. Returns true when it stored; on any
 *  failure logs `[tag] <record JSON>` (the long-standing fallback) plus the error
 *  code, and returns false. Never throws. */
export async function persistOrLog(
  tag: string,
  record: unknown,
  write: (db: SupabaseClient<Database>) => PostgrestLike
): Promise<boolean> {
  let code: string
  try {
    const { error } = await write(serviceRoleClient())
    if (!error) return true
    code = error.code || 'unknown'
  } catch (err) {
    code = err instanceof Error && /Missing Supabase/i.test(err.message)
      ? 'no-service-key'
      : (err as { name?: string } | null)?.name || 'error'
  }
  console.warn(`[${tag}] not stored, logged instead`, { code })
  console.info(`[${tag}]`, JSON.stringify(record))
  return false
}

/** NUL and lone surrogates make PostgREST reject a whole row; repair them (to
 *  U+FFFD) so one odd character cannot cost a submission its row. */
export function storableRow<T extends Record<string, unknown>>(row: T): T {
  return pgSafe(row)
}

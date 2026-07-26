// Reading user_secrets rows, tolerant of a database that hasn't caught up.
//
// `key_fingerprint` arrives in a migration the operator applies BY HAND (supabase
// db push / SQL editor), so deployed code can legitimately meet a database without
// it. Selecting a column that doesn't exist is a hard PostgREST error, which would
// take out every vault READ — turning a missing diagnostic into a total credential
// outage, the exact class of failure the fingerprint exists to prevent. So: ask for
// it, and if the database says it has no such column, ask again without it and
// report the fingerprint as unknown.
//
// Once the migration is applied the fallback never fires again.

import type { SupabaseClient } from '@supabase/supabase-js'

export interface VaultRow {
  name: string
  ciphertext: string
  iv: string
  /** null when the row predates the column, or the column doesn't exist yet. */
  key_fingerprint: string | null
}

/** Postgres `undefined_column` (42703) or PostgREST's schema-cache equivalent
 *  (PGRST204) — "that column isn't there", not "the query was rejected". */
export function isMissingFingerprintColumn(error: { code?: string; message?: string } | null): boolean {
  if (!error) return false
  return error.code === '42703'
    || error.code === 'PGRST204'
    || /key_fingerprint/.test(error.message ?? '')
}

/** Every vault row for one user. Throws the underlying error for anything that
 *  isn't the missing-column case, so a genuine read failure still fails loudly. */
export async function selectVaultRows(
  supabase: SupabaseClient<never>,
  userId: string
): Promise<VaultRow[]> {
  const table = () => (supabase as unknown as {
    from: (t: string) => { select: (c: string) => { eq: (col: string, v: string) => Promise<{ data: unknown; error: { code?: string; message?: string } | null }> } }
  }).from('user_secrets')

  const withFingerprint = await table().select('name, ciphertext, iv, key_fingerprint').eq('user_id', userId)
  if (!withFingerprint.error) return (withFingerprint.data ?? []) as VaultRow[]
  if (!isMissingFingerprintColumn(withFingerprint.error)) throw withFingerprint.error

  console.warn('[vault] user_secrets.key_fingerprint is missing — apply 20260726120000_vault_key_fingerprint.sql')
  const plain = await table().select('name, ciphertext, iv').eq('user_id', userId)
  if (plain.error) throw plain.error
  return ((plain.data ?? []) as Omit<VaultRow, 'key_fingerprint'>[]).map((r) => ({ ...r, key_fingerprint: null }))
}

// Opening one of an account's stored connections, server-side, for a request
// that account did not make.
//
// This is the narrowest and most consequential thing this server does. A widget
// author publishes something — a data feed (0132) or an API endpoint (0148) —
// and a stranger's request then causes us to decrypt that author's broker or
// database credential and spend it on their behalf. Everything around this
// function exists to bound that: the endpoint row is frozen, the parameters are
// matched before we get here, the upstream call rate is leased, and the method
// is on a whitelist that excludes everything that moves money or destroys data.
//
// What THIS function guarantees is the last part: the plaintext exists for the
// duration of one call and is never returned to, logged for, or described to
// the caller. Both features route through it so there is exactly one place
// where a credential is decrypted for somebody else's request.
//
// Privacy-mode accounts have no `user_secrets` row at all — their credentials
// live only in the per-device seal — so they simply cannot back a
// server-executed endpoint. That is the documented, deliberate limit
// (docs/profile-data-apis.md); do not "fix" it by copying the secret up.

import type { SupabaseClient } from '@supabase/supabase-js'
import type { H3Event } from 'h3'
import type { Database } from '~/types/database.types'
import type { ProviderConnection } from '~/connections/providers/lib/types'
import { decryptSecret } from './secretBox'

export class OwnerConnectionError extends Error {
  readonly statusCode: number
  constructor(message: string, statusCode = 503) {
    super(message)
    this.name = 'OwnerConnectionError'
    this.statusCode = statusCode
  }
}

/**
 * The owner's connection, decrypted for this call only.
 *
 * Mirrors toRuntimeConn (app/connections/connectionTypes.ts) so the adapter sees
 * exactly what it would in the author's own browser.
 *
 * Every failure — no vault row, a rotated key, corrupt JSON — is the SAME 503.
 * The caller is a stranger; which of those went wrong is the author's business,
 * and distinguishing them would let anyone probe whether a given account has a
 * given venue connected.
 */
export async function decryptOwnerConnection(
  supabase: SupabaseClient<Database>,
  ownerId: string,
  connectionId: string,
  event: H3Event
): Promise<ProviderConnection> {
  const { data, error } = await (supabase as unknown as {
    from: (t: string) => {
      select: (c: string) => {
        eq: (a: string, b: string) => {
          eq: (a: string, b: string) => { maybeSingle: () => Promise<{ data: { ciphertext: string; iv: string } | null; error: unknown }> }
        }
      }
    }
  })
    .from('user_secrets')
    .select('ciphertext, iv')
    .eq('user_id', ownerId)
    .eq('name', `connection:${connectionId}`)
    .maybeSingle()

  if (error || !data) {
    // The author is in privacy mode, revoked the connection, or never had a
    // cloud vault row. Not the caller's business, and not a 500 — the endpoint
    // is simply not serving.
    throw new OwnerConnectionError('This data is temporarily unavailable')
  }

  let raw: string
  try {
    raw = await decryptSecret(data.ciphertext, data.iv, event)
  } catch {
    // Rotated NUXT_SECRETS_KEY / wrong deployment. Same trap openCloudConnection
    // documents; say nothing useful to the caller, log for the operator.
    console.error('[nexow] owner connection could not be decrypted', { ownerId, connectionId })
    throw new OwnerConnectionError('This data is temporarily unavailable')
  }

  let credentials: Record<string, string> = {}
  try {
    credentials = JSON.parse(raw) as Record<string, string>
  } catch {
    throw new OwnerConnectionError('This data is temporarily unavailable')
  }

  const { apiKey, ...extra } = credentials
  const meta: Record<string, string> = { ...extra }
  return { providerId: '', apiKey: apiKey ?? '', meta }
}

// Open one of the OWNER's stored cloud connections (bot_connections) with its
// credentials decrypted for this call only — the implementation behind
// `ctx.connections.*` for a widget backend, shared with the bot runner (account
// fetcher + db sink) and the agents runtime (query_database / account_snapshot /
// unattended trading in deployed runs).

import type { SupabaseClient } from '@supabase/supabase-js'
import type { Database } from '~/types/database.types'
import { decryptSecret, keyFingerprint } from '../secretBox'

/** A stored cloud connection with its credentials decrypted for this call only. */
export interface OpenedConnection {
  providerId: string
  environment: string | null
  accountId: string | null
  credentials: Record<string, string>
}

/** Load an owner-scoped cloud connection and decrypt its credentials. The plaintext
 *  lives only for the duration of the caller's operation. */
export async function openCloudConnection(
  supabase: SupabaseClient<Database>,
  userId: string,
  connectionId: string
): Promise<OpenedConnection> {
  const { data: conn, error } = await supabase
    .from('bot_connections')
    .select('provider_id, environment, account_id, secret_ciphertext, secret_iv')
    .eq('id', connectionId)
    .eq('user_id', userId)
    .single()
  if (error || !conn) throw new Error('Cloud connection not found — reconnect it in the Bots panel')
  // bot_connections is sealed with the SAME NUXT_SECRETS_KEY as the vault, so it
  // inherits the same trap: a deployment configured with different key material
  // fails here with a bare WebCrypto auth-tag error that names nothing. Say which
  // key this runner holds so the run log points at the misconfiguration.
  try {
    return {
      providerId: conn.provider_id,
      environment: conn.environment,
      accountId: conn.account_id,
      credentials: JSON.parse(await decryptSecret(conn.secret_ciphertext, conn.secret_iv)) as Record<string, string>
    }
  } catch {
    const fp = await keyFingerprint()
    throw new Error(
      `Could not decrypt this cloud connection — it was sealed with a different server key than this deployment holds (${fp || 'none configured'}). `
      + 'Reconnect it here, or align NUXT_SECRETS_KEY across deployments.'
    )
  }
}

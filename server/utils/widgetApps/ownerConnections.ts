// Open one of the OWNER's stored cloud connections (bot_connections) with its
// credentials decrypted for this call only — the implementation behind
// `ctx.connections.*` for a widget backend, shared with the bot runner (account
// fetcher + db sink) and the agents runtime (query_database / account_snapshot /
// unattended trading in deployed runs).

import type { SupabaseClient } from '@supabase/supabase-js'
import type { Database } from '~/types/database.types'
import { isUuid } from '#shared/utils/uuid'
import { decryptSecret, keyFingerprint } from '../secretBox'
import { openUserConnection, readUserDoc, type ConnectionMetaDoc } from '../copilotUserData'

/** A stored cloud connection with its credentials decrypted for this call only. */
export interface OpenedConnection {
  providerId: string
  environment: string | null
  accountId: string | null
  credentials: Record<string, string>
}

/** Callers fall back to the vault on this message (they match /not found/). */
const CLOUD_CONNECTION_NOT_FOUND = 'Cloud connection not found — reconnect it in the Bots panel'

/** Load an owner-scoped cloud connection and decrypt its credentials. The plaintext
 *  lives only for the duration of the caller's operation. */
export async function openCloudConnection(
  supabase: SupabaseClient<Database>,
  userId: string,
  connectionId: string
): Promise<OpenedConnection> {
  // bot_connections ids are uuids; a vault connection id ('oanda', …) can never be one.
  // Asking for it anyway made Postgres reject the filter (22P02, a 400) on every agent
  // and widget-backend call before the vault fallback found the connection.
  if (!isUuid(connectionId)) throw new Error(CLOUD_CONNECTION_NOT_FOUND)
  const { data: conn, error } = await supabase
    .from('bot_connections')
    .select('provider_id, environment, account_id, secret_ciphertext, secret_iv')
    .eq('id', connectionId)
    .eq('user_id', userId)
    .single()
  if (error || !conn) throw new Error(CLOUD_CONNECTION_NOT_FOUND)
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

/**
 * Open one of the owner's connections wherever it lives: the legacy cloud store first
 * (connections made in the retired Bots panel), then the account vault — where every
 * connection made in the Connections panel is. The vault copy is COMPLETE (venue,
 * environment and default account come from its `connection` doc), so a cloud agent can
 * trade on it the same way the browser does. Needs no request event.
 */
export async function openAccountConnection(
  supabase: SupabaseClient<Database>,
  userId: string,
  connectionId: string
): Promise<OpenedConnection> {
  try {
    return await openCloudConnection(supabase, userId, connectionId)
  } catch (err) {
    // A decrypt failure names a misconfigured key and must surface; only "no such row"
    // falls through to the vault.
    if (!(err instanceof Error) || !/not found/i.test(err.message)) throw err
  }
  const doc = await readUserDoc<ConnectionMetaDoc>(supabase, userId, 'connection', connectionId)
  if (!doc || typeof doc.venueId !== 'string') {
    throw new Error(`Connection "${connectionId}" was not found — reconnect it in Connections.`)
  }
  return openUserConnection(supabase, userId, { ...doc, id: connectionId })
}

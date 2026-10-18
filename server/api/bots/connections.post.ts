// Store a connection's credentials for cloud use (Tier 2). The authenticated user
// opts one of their local connections into "cloud", sending its credentials here;
// we encrypt them (server/utils/secretBox) and persist only ciphertext via the
// service role. The raw credentials never round-trip through a client-writable table.
//
// Two kinds of venue may be stored, each on its own small allow-list:
//   * a BROKER, so a bot can watch a real account with no tab open. Read-only by
//     design — watching an account, never trading from the cloud.
//   * a DATABASE, so a bot can append its signals to the user's own table
//     ('db' delivery). This is the one place a stored credential is used to WRITE,
//     and only ever through the fixed INSERT in server/utils/widgetApps/connectionSink.ts — the
//     widget-facing query proxies stay read-only.
//
// Fails closed: 503 when the vault key (NUXT_SECRETS_KEY) isn't configured, and
// rejects any venue on neither allow-list.

import { serverSupabaseUser } from '#supabase/server'
import { authUserId } from '../../utils/authUserId'
import { serviceRoleClient } from '../../utils/supabaseService'
import { cloudSecretsConfigured, encryptSecret } from '../../utils/secretBox'
import { isCloudAccountProvider } from '../../../app/bots/accountProviders'
import { isCloudDbProvider } from '../../../app/bots/dbProviders'

interface StoreBody {
  providerId?: string
  label?: string
  environment?: string
  accountId?: string
  credentials?: Record<string, string>
}

/** The credential fields that must be present for a venue to be usable at all.
 *  A missing one means a connection that can only ever fail at run time, so reject
 *  it here rather than storing a dud. Passwords are deliberately not required —
 *  Postgres trust auth and keyless local ClickHouse are legitimate. */
function missingCredential(providerId: string, credentials: Record<string, string>): string | null {
  const has = (k: string) => typeof credentials[k] === 'string' && credentials[k]!.trim() !== ''
  if (providerId === 'postgres') {
    if (!has('host')) return 'host'
    if (!has('database')) return 'database'
    return null
  }
  if (providerId === 'clickhouse') return has('baseUrl') ? null : 'baseUrl'
  return has('apiKey') ? null : 'apiKey'
}

export default defineEventHandler(async (event) => {
  const user = await serverSupabaseUser(event)
  if (!user) throw createError({ statusCode: 401, statusMessage: 'Sign in to connect a cloud broker' })
  const userId = authUserId(user)

  if (!cloudSecretsConfigured(event)) {
    throw createError({ statusCode: 503, statusMessage: 'Cloud brokers are not available on this deployment' })
  }

  const body = await readBody<StoreBody>(event)
  const providerId = (body?.providerId ?? '').trim()
  const isDb = isCloudDbProvider(providerId)
  if (!isDb && !isCloudAccountProvider(providerId)) {
    throw createError({ statusCode: 400, statusMessage: `Provider '${providerId}' can't be used from the cloud` })
  }
  const credentials = body?.credentials
  if (!credentials || typeof credentials !== 'object') {
    throw createError({ statusCode: 400, statusMessage: 'Missing credentials' })
  }
  const missing = missingCredential(providerId, credentials)
  if (missing) {
    throw createError({ statusCode: 400, statusMessage: `This connection is missing its ${missing}` })
  }

  const { ciphertext, iv } = await encryptSecret(JSON.stringify(credentials), event)
  // A database has no practice/live split — leave it null rather than inventing one.
  const environment = isDb ? null : body?.environment === 'live' ? 'live' : 'practice'

  const supabase = serviceRoleClient()
  const { data, error } = await supabase
    .from('bot_connections')
    .insert({
      user_id: userId,
      provider_id: providerId,
      label: (body?.label ?? '').slice(0, 120),
      environment,
      account_id: body?.accountId ?? null,
      secret_ciphertext: ciphertext,
      secret_iv: iv
    })
    .select('id, provider_id, label, environment, account_id, created_at')
    .single()
  if (error || !data) throw createError({ statusCode: 500, statusMessage: 'Could not store the cloud connection' })

  return data
})

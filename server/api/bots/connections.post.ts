// Store a broker credential for cloud use (Tier 2). The authenticated user opts one
// of their local connections into "cloud", sending its credentials here; we encrypt
// them (server/utils/secretBox) and persist only ciphertext via the service role.
// The raw credentials never round-trip through a client-writable table.
//
// Fails closed: 503 when the vault key (NUXT_SECRETS_KEY) isn't configured, and
// rejects any venue not on the small cloud-account allow-list. Read-only by design —
// this enables watching an account, not trading from the cloud.

import { serverSupabaseUser } from '#supabase/server'
import { authUserId } from '../../utils/authUserId'
import { serviceRoleClient } from '../../utils/supabaseService'
import { cloudSecretsConfigured, encryptSecret } from '../../utils/secretBox'
import { isCloudAccountProvider } from '../../../app/bots/accountProviders'

interface StoreBody {
  providerId?: string
  label?: string
  environment?: string
  accountId?: string
  credentials?: Record<string, string>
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
  if (!isCloudAccountProvider(providerId)) {
    throw createError({ statusCode: 400, statusMessage: `Provider '${providerId}' can't be used as a cloud broker` })
  }
  const credentials = body?.credentials
  if (!credentials || typeof credentials !== 'object' || !credentials.apiKey) {
    throw createError({ statusCode: 400, statusMessage: 'Missing credentials' })
  }

  const { ciphertext, iv } = await encryptSecret(JSON.stringify(credentials), event)
  const environment = body?.environment === 'live' ? 'live' : 'practice'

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

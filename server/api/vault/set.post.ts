// Store one secret in the cloud-mode encrypted vault.
//
// Cloud mode keeps connector credentials and the BYOK Anthropic key as per-name
// AES-GCM rows in user_secrets (migration 0039): the signed-in browser sends the
// plaintext here over TLS, we encrypt it (server/utils/secretBox) and upsert only
// ciphertext via the service role — INSERT/UPDATE on the table is service-role
// only, so plaintext never round-trips through a client-writable path.
//
// Fails closed: 503 when the vault key (NUXT_SECRETS_KEY) isn't configured, so
// the client surfaces an error rather than silently falling back to plaintext.
//
// Idempotent upsert by (user_id, name): re-saving a credential replaces the row.
// updated_at is set here from the server clock (unlike user_docs there is no
// touch trigger on user_secrets, and the default only covers the initial insert).

import { serverSupabaseUser } from '#supabase/server'
import { authUserId } from '../../utils/authUserId'
import { serviceRoleClient } from '../../utils/supabaseService'
import { cloudSecretsConfigured, encryptSecret } from '../../utils/secretBox'
import { FIELD_CAPS, isVaultSecretName } from '../../utils/requestGuards'

interface SetBody {
  name?: unknown
  value?: unknown
}

export default defineEventHandler(async (event) => {
  const user = await serverSupabaseUser(event)
  if (!user) throw createError({ statusCode: 401, statusMessage: 'Sign in to store secrets' })
  const userId = authUserId(user)

  if (!cloudSecretsConfigured(event)) {
    throw createError({ statusCode: 503, statusMessage: 'The secrets vault is not available on this deployment' })
  }

  const body = await readBody<SetBody>(event)
  const name = body?.name
  if (!isVaultSecretName(name)) {
    throw createError({ statusCode: 400, statusMessage: 'Invalid secret name' })
  }
  const value = body?.value
  if (typeof value !== 'string' || value.length === 0) {
    throw createError({ statusCode: 400, statusMessage: 'Missing secret value' })
  }
  if (value.length > FIELD_CAPS.vaultValue) {
    throw createError({ statusCode: 413, statusMessage: `value exceeds the ${FIELD_CAPS.vaultValue}-character limit` })
  }

  const { ciphertext, iv } = await encryptSecret(value, event)

  const supabase = serviceRoleClient()
  const { error } = await supabase
    .from('user_secrets')
    .upsert(
      { user_id: userId, name, ciphertext, iv, key_version: 1, updated_at: new Date().toISOString() },
      { onConflict: 'user_id,name' }
    )
  if (error) throw createError({ statusCode: 500, statusMessage: 'Could not store the secret' })

  return { ok: true }
})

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

import { requestUserId } from '../../utils/requestUser'
import { serviceRoleClient } from '../../utils/supabaseService'
import { cloudSecretsConfigured, encryptSecret, keyFingerprint } from '../../utils/secretBox'
import { FIELD_CAPS, isVaultSecretName } from '../../utils/requestGuards'
import { isMissingFingerprintColumn } from '../../utils/vaultRows'

interface SetBody {
  name?: unknown
  value?: unknown
}

export default defineEventHandler(async (event) => {
  // Cookie (web) or Bearer (the mobile app saving a key from the phone) —
  // both resolve to the same owner, and a bad Bearer is refused outright.
  const userId = await requestUserId(event)
  if (!userId) throw createError({ statusCode: 401, statusMessage: 'Sign in to store secrets' })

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
  // Stamp WHICH key sealed this row. Not a secret (see secretBox.keyFingerprint) —
  // it exists so a row another deployment can't decrypt says why, instead of
  // surfacing as a bare auth-tag failure that gets blamed on the venue.
  const key_fingerprint = await keyFingerprint(event)

  const supabase = serviceRoleClient()
  const base = { user_id: userId, name, ciphertext, iv, key_version: 1, updated_at: new Date().toISOString() }
  const upsert = (row: Record<string, unknown>) =>
    supabase.from('user_secrets').upsert(row as never, { onConflict: 'user_id,name' })

  let { error } = await upsert({ ...base, key_fingerprint })
  // Deploy-order tolerance: the fingerprint column arrives in a migration the
  // operator applies by hand, so this code can legitimately reach a database that
  // doesn't have it yet (PostgREST 42703 / PGRST204). Saving a credential must not
  // depend on that ordering — drop the diagnostic field and store the secret, which
  // is the part that matters. The next write once the column exists stamps it.
  if (isMissingFingerprintColumn(error)) {
    console.warn('[vault] user_secrets.key_fingerprint is missing — apply 0059_vault_key_fingerprint.sql')
    ;({ error } = await upsert(base))
  }
  if (error) throw createError({ statusCode: 500, statusMessage: 'Could not store the secret' })

  return { ok: true }
})

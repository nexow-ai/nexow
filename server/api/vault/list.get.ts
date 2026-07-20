// List (decrypt) every secret in the caller's cloud-mode vault.
//
// Boot-time hydration in cloud mode: the client fetches all its user_secrets rows
// in one round trip (connection credentials + the BYOK key), decrypted server-side
// (server/utils/secretBox) and held only in the owner's browser memory. This is
// the one point where the operator's key touches plaintext — inherent to the
// server-vault model, same trade-off as the snapshot vault before it.
//
// Fails closed: 503 when the vault key isn't configured. A row that fails to
// decrypt (rotated NUXT_SECRETS_KEY / corrupt ciphertext) is SKIPPED, not fatal —
// its name is returned in `undecryptable` so the client can prompt for re-entry
// instead of losing every other secret behind one bad row.

import { serverSupabaseUser } from '#supabase/server'
import { authUserId } from '../../utils/authUserId'
import { serviceRoleClient } from '../../utils/supabaseService'
import { cloudSecretsConfigured, decryptSecret } from '../../utils/secretBox'

export default defineEventHandler(async (event) => {
  const user = await serverSupabaseUser(event)
  if (!user) throw createError({ statusCode: 401, statusMessage: 'Sign in to read secrets' })
  const userId = authUserId(user)

  if (!cloudSecretsConfigured(event)) {
    throw createError({ statusCode: 503, statusMessage: 'The secrets vault is not available on this deployment' })
  }

  const supabase = serviceRoleClient()
  const { data, error } = await supabase
    .from('user_secrets')
    .select('name, ciphertext, iv')
    .eq('user_id', userId)
  if (error) throw createError({ statusCode: 500, statusMessage: 'Could not read the vault' })

  const secrets: { name: string; value: string }[] = []
  const undecryptable: string[] = []
  for (const row of data ?? []) {
    try {
      secrets.push({ name: row.name, value: await decryptSecret(row.ciphertext, row.iv, event) })
    } catch {
      // GCM auth-tag failure (wrong/rotated key) or corrupt row — unusable secret.
      undecryptable.push(row.name)
    }
  }

  return { secrets, undecryptable }
})

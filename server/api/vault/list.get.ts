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
//
// Alongside the names the response carries `keyFingerprint` (the key THIS deployment
// is configured with) and `undecryptableFingerprints` (the keys that actually WROTE
// the bad rows). The failure this answers is a deployment holding different key
// material than the one that saved the row — dev worker vs laptop, staging vs prod —
// which AES-GCM can only report as an auth-tag failure indistinguishable from
// corruption. Two fingerprints side by side name it outright.

import { serverSupabaseUser } from '#supabase/server'
import { authUserId } from '../../utils/authUserId'
import { serviceRoleClient } from '../../utils/supabaseService'
import { cloudSecretsConfigured, decryptSecret, keyFingerprint } from '../../utils/secretBox'
import { selectVaultRows, type VaultRow } from '../../utils/vaultRows'

/** Rows written before the fingerprint column existed carry null; report them as
 *  'unknown' so they're never confused with a real fingerprint. */
const UNKNOWN_FINGERPRINT = 'unknown'

export default defineEventHandler(async (event) => {
  const user = await serverSupabaseUser(event)
  if (!user) throw createError({ statusCode: 401, statusMessage: 'Sign in to read secrets' })
  const userId = authUserId(user)

  if (!cloudSecretsConfigured(event)) {
    throw createError({ statusCode: 503, statusMessage: 'The secrets vault is not available on this deployment' })
  }

  const supabase = serviceRoleClient()
  let data: VaultRow[]
  try {
    data = await selectVaultRows(supabase as never, userId)
  } catch {
    throw createError({ statusCode: 500, statusMessage: 'Could not read the vault' })
  }

  const secrets: { name: string; value: string }[] = []
  const undecryptable: string[] = []
  const fingerprints = new Set<string>()
  for (const row of data) {
    try {
      secrets.push({ name: row.name, value: await decryptSecret(row.ciphertext, row.iv, event) })
    } catch {
      // GCM auth-tag failure (wrong/rotated key) or corrupt row — unusable secret.
      undecryptable.push(row.name)
      fingerprints.add(row.key_fingerprint || UNKNOWN_FINGERPRINT)
    }
  }

  return {
    secrets,
    undecryptable,
    keyFingerprint: await keyFingerprint(event),
    undecryptableFingerprints: [...fingerprints]
  }
})

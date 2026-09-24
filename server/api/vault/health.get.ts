// Vault self-diagnosis: is this deployment able to read the caller's secrets, and
// if not, whose key wrote them?
//
// The failure this exists for is silent by construction. Point two deployments at
// one Supabase project with DIFFERENT NUXT_SECRETS_KEY material — a dev worker and
// a laptop, staging and prod — and rows written by one are undecryptable by the
// other. AES-GCM can only report that as an auth-tag failure, identical to a
// corrupt row; the secret is then simply absent, and the connection behind it fails
// with a venue-shaped `400 "Missing <Venue> API key"`. The venue takes the blame for
// an environment misconfiguration, and nothing in the stack contradicts it.
//
// So: hit this on each environment while signed in and compare `keyFingerprint`.
// Equal ⇒ the key is not your problem. Different ⇒ it is, and `undecryptable`
// counts exactly what it costs you. See server/utils/secretBox.keyFingerprint for
// why publishing the fingerprint is safe (it identifies WHICH key, never what it is).
//
// Auth-gated like every other vault route: the counts are the caller's own vault
// state, so they need a session even though the fingerprint itself isn't secret.
// Unlike its siblings this route does NOT 503 when the key is missing — "no key is
// configured here" is precisely one of the answers it exists to give.
//
// Cookie OR Bearer, unlike its siblings, because this is the ONE vault route a
// native client should be able to call: it returns names and counts, never a
// secret. The mobile app needs it to answer "is this widget's venue actually
// usable?" — a `connection` doc can say `hasCredentials: true` while the key is
// unreadable HERE, which is exactly why that state is transient by design
// (app/connections/connectionTypes.ts) and must never be written back into the
// shared doc: it is a fact about a DEPLOYMENT, not about the row, and persisting
// it would make one environment's misconfiguration every client's belief.
// Asking the deployment is the honest way to learn it. /api/vault/list, which
// decrypts, stays cookie-only.

import { requestUserId } from '../../utils/requestUser'
import { serviceRoleClient } from '../../utils/supabaseService'
import { cloudSecretsConfigured, decryptSecret, keyFingerprint } from '../../utils/secretBox'
import { selectVaultRows, type VaultRow } from '../../utils/vaultRows'

const UNKNOWN_FINGERPRINT = 'unknown'

export default defineEventHandler(async (event) => {
  const userId = await requestUserId(event)
  if (!userId) throw createError({ statusCode: 401, statusMessage: 'Sign in to check the vault' })

  const configured = cloudSecretsConfigured(event)
  if (!configured) {
    // The vault is off on this deployment: every secret read degrades and every
    // save fails closed. Say so plainly rather than reporting zero bad rows.
    return { configured: false, keyFingerprint: '', rows: 0, readable: 0, undecryptable: 0, undecryptableFingerprints: [] }
  }

  const supabase = serviceRoleClient()
  let rows: VaultRow[]
  try {
    rows = await selectVaultRows(supabase as never, userId)
  } catch {
    throw createError({ statusCode: 500, statusMessage: 'Could not read the vault' })
  }

  let readable = 0
  const badFingerprints = new Set<string>()
  const badNames: string[] = []
  for (const row of rows) {
    try {
      await decryptSecret(row.ciphertext, row.iv, event)
      readable++
    } catch {
      badNames.push(row.name)
      badFingerprints.add(row.key_fingerprint || UNKNOWN_FINGERPRINT)
    }
  }

  return {
    configured: true,
    keyFingerprint: await keyFingerprint(event),
    rows: rows.length,
    readable,
    undecryptable: badNames.length,
    undecryptableNames: badNames,
    undecryptableFingerprints: [...badFingerprints]
  }
})

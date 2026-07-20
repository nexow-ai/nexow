// Open (decrypt) a cloud-sync credential payload from the encrypted vault.
//
// When another device pulls a snapshot whose credentials were sealed, it sends the
// snapshot's opaque `ref` here; we look up the row (scoped to the authenticated user,
// so one user can never open another's ref), decrypt it (server/utils/secretBox), and
// return the raw payload for the client to write back into IndexedDB. This is the one
// point where the operator's key touches plaintext — inherent to the server-vault
// model (the alternative, zero-knowledge, would keep the key off the server entirely).
//
// Fails closed: 503 when the vault key isn't configured; 404 when the ref is unknown
// or not the caller's. The client treats a failure as "credentials unavailable" and
// restores everything else rather than aborting the whole pull.

import { serverSupabaseUser } from '#supabase/server'
import { authUserId } from '../../../utils/authUserId'
import { serviceRoleClient } from '../../../utils/supabaseService'
import { cloudSecretsConfigured, decryptSecret } from '../../../utils/secretBox'

interface OpenBody {
  ref?: string
}

export default defineEventHandler(async (event) => {
  const user = await serverSupabaseUser(event)
  if (!user) throw createError({ statusCode: 401, statusMessage: 'Sign in to restore credentials' })
  const userId = authUserId(user)

  if (!cloudSecretsConfigured(event)) {
    throw createError({ statusCode: 503, statusMessage: 'Credential sync is not available on this deployment' })
  }

  const body = await readBody<OpenBody>(event)
  const ref = (body?.ref ?? '').trim()
  if (!ref) throw createError({ statusCode: 400, statusMessage: 'Missing credential reference' })

  const supabase = serviceRoleClient()
  const { data, error } = await supabase
    .from('sync_credentials')
    .select('ciphertext, iv')
    .eq('id', ref)
    .eq('user_id', userId) // ownership: never decrypt another user's row
    .maybeSingle()
  if (error) throw createError({ statusCode: 500, statusMessage: 'Could not read synced credentials' })
  if (!data) throw createError({ statusCode: 404, statusMessage: 'Synced credentials not found' })

  let payload: unknown
  try {
    payload = JSON.parse(await decryptSecret(data.ciphertext, data.iv, event))
  } catch {
    // GCM auth-tag failure (wrong/rotated key) or corrupt row — unusable credential.
    throw createError({ statusCode: 422, statusMessage: 'Synced credentials could not be decrypted' })
  }

  return { payload }
})

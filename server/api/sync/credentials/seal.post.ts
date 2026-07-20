// Seal a cloud-sync credential payload into the encrypted vault.
//
// The signed-in user's device sends its raw credentials ({connections, secrets}) here
// over TLS when "Sync credentials" is on; we encrypt them (server/utils/secretBox) and
// persist only ciphertext via the service role, returning an opaque `ref` (row UUID)
// that the sync snapshot stores in place of the plaintext. The raw credentials never
// round-trip through a client-writable table. See supabase/migrations/0011.
//
// Fails closed: 503 when the vault key (NUXT_SECRETS_KEY) isn't configured, so the
// client surfaces a sync error rather than silently falling back to plaintext.
//
// Insert-only by design: a changed credential produces a new row; the client prunes
// the superseded rows after its snapshot push commits (RLS-scoped delete).

import { serverSupabaseUser } from '#supabase/server'
import { authUserId } from '../../../utils/authUserId'
import { serviceRoleClient } from '../../../utils/supabaseService'
import { cloudSecretsConfigured, encryptSecret } from '../../../utils/secretBox'

interface SealBody {
  payload?: unknown
}

export default defineEventHandler(async (event) => {
  const user = await serverSupabaseUser(event)
  if (!user) throw createError({ statusCode: 401, statusMessage: 'Sign in to sync credentials' })
  const userId = authUserId(user)

  if (!cloudSecretsConfigured(event)) {
    throw createError({ statusCode: 503, statusMessage: 'Credential sync is not available on this deployment' })
  }

  const body = await readBody<SealBody>(event)
  if (body?.payload == null || typeof body.payload !== 'object') {
    throw createError({ statusCode: 400, statusMessage: 'Missing credential payload' })
  }

  const { ciphertext, iv } = await encryptSecret(JSON.stringify(body.payload), event)

  const supabase = serviceRoleClient()
  const { data, error } = await supabase
    .from('sync_credentials')
    .insert({ user_id: userId, ciphertext, iv })
    .select('id')
    .single()
  if (error || !data) throw createError({ statusCode: 500, statusMessage: 'Could not store synced credentials' })

  return { ref: data.id }
})

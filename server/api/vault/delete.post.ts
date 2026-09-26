// Delete secrets from the caller's cloud-mode vault.
//
// Used when a connection is disconnected (drop its `connection:<id>` row) and by
// privacy-mode activation, which pulls everything local and then clears the cloud
// copy. Batched (1–100 names) so an activation is one round trip. The delete runs
// under the service role but is hard-scoped to the authenticated user's rows —
// the name list can never reach across accounts.
//
// Fails closed like its siblings: 503 when the vault key isn't configured (the
// vault feature as a whole is unavailable, and a delete that "works" while set /
// list 503 would be confusing). Deleting a name that has no row is a no-op.

import { requestUserId } from '../../utils/requestUser'
import { serviceRoleClient } from '../../utils/supabaseService'
import { cloudSecretsConfigured } from '../../utils/secretBox'
import { FIELD_CAPS, isVaultSecretName } from '../../utils/requestGuards'

interface DeleteBody {
  names?: unknown
}

export default defineEventHandler(async (event) => {
  // Cookie (web) or Bearer (the mobile app saving a key from the phone) —
  // both resolve to the same owner, and a bad Bearer is refused outright.
  const userId = await requestUserId(event)
  if (!userId) throw createError({ statusCode: 401, statusMessage: 'Sign in to delete secrets' })

  if (!cloudSecretsConfigured(event)) {
    throw createError({ statusCode: 503, statusMessage: 'The secrets vault is not available on this deployment' })
  }

  const body = await readBody<DeleteBody>(event)
  const names = body?.names
  if (!Array.isArray(names) || names.length === 0) {
    throw createError({ statusCode: 400, statusMessage: 'Provide the secret names to delete' })
  }
  if (names.length > FIELD_CAPS.vaultNames) {
    throw createError({ statusCode: 413, statusMessage: `names exceeds the ${FIELD_CAPS.vaultNames}-item limit` })
  }
  if (!names.every(isVaultSecretName)) {
    throw createError({ statusCode: 400, statusMessage: 'Invalid secret name' })
  }

  const supabase = serviceRoleClient()
  const { error } = await supabase
    .from('user_secrets')
    .delete()
    .eq('user_id', userId) // ownership: never delete another user's rows
    .in('name', names)
  if (error) throw createError({ statusCode: 500, statusMessage: 'Could not delete the secrets' })

  return { ok: true }
})

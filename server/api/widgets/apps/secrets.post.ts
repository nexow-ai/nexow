// POST /api/widgets/apps/secrets { lineageId, name, value | null }
//
// Set (or clear) one declared secret on the caller's own deployment. The value is
// sealed with the vault key (secretBox.ts) before it touches the table — the row
// stamps the key fingerprint so a key mismatch is a two-value comparison rather
// than a bare auth-tag error — and is never echoed back.
//
// Bindings are immutable once a script is uploaded, so a changed secret means the
// backend is uploaded again with the same modules (redeployBindings). A secret set
// before the first deploy simply waits in the table for it.

import { serverSupabaseServiceRole } from '#supabase/server'
import type { Database } from '~/types/database.types'
import { SECRET_RE } from '~/widgets/apps/manifest'
import { cloudSecretsConfigured, encryptSecret, keyFingerprint } from '../../../utils/secretBox'
import { appCloudflareEnv, appStringField, readAppBody, requireOwnDeployment } from '../../../utils/widgetApps/appRoutes'
import { appTable, forgetDeployment } from '../../../utils/widgetApps/deployments'
import { redeployBindings, type SecretRow } from '../../../utils/widgetApps/deployService'
import { requireUserId } from '../../../utils/requestUser'

/** The vault's per-field cap: a secret is a token, not a file. */
const MAX_SECRET_CHARS = 32 * 1024

export default defineEventHandler(async (event) => {
  const userId = await requireUserId(event, 'Sign in to set app secrets')
  const body = await readAppBody(event)
  const lineageId = appStringField(body, 'lineageId')
  const name = appStringField(body, 'name', 64)
  if (!SECRET_RE.test(name)) throw createError({ statusCode: 400, statusMessage: 'That is not a valid secret name' })
  const value = body.value
  if (value !== null && (typeof value !== 'string' || !value.length || value.length > MAX_SECRET_CHARS)) {
    throw createError({ statusCode: 400, statusMessage: 'value must be a non-empty string (or null to clear it)' })
  }
  if (!cloudSecretsConfigured(event)) throw createError({ statusCode: 503, statusMessage: 'Secrets are not configured on this server' })

  const supabase = serverSupabaseServiceRole<Database>(event)
  const deployment = await requireOwnDeployment(supabase, lineageId, userId)
  if (!(deployment.manifest.secrets ?? []).includes(name)) {
    throw createError({ statusCode: 400, statusMessage: `app.json does not declare a secret named ${name}` })
  }

  const secrets = appTable<SecretRow>(supabase, 'widget_app_secrets')
  if (value === null) {
    const { error } = await secrets.delete().eq('deployment_id', deployment.id).eq('name', name)
    if (error) throw createError({ statusCode: 500, statusMessage: 'Could not clear the secret' })
  } else {
    const sealed = await encryptSecret(value, event)
    const { error } = await secrets.upsert(
      { deployment_id: deployment.id, name, ciphertext: sealed.ciphertext, iv: sealed.iv, key_fingerprint: await keyFingerprint(event) },
      { onConflict: 'deployment_id,name' }
    )
    if (error) throw createError({ statusCode: 500, statusMessage: 'Could not store the secret' })
  }
  forgetDeployment(deployment.id)

  // A script exists for active and paused deployments (and a failed one may have
  // uploaded before its describe failed); re-bind so the running backend sees the
  // new value. A row that never uploaded has nothing to re-bind.
  const hasScript = deployment.status === 'active' || deployment.status === 'paused'
  if (!hasScript) return { ok: true, redeployed: false }
  const result = await redeployBindings({ event, supabase, env: appCloudflareEnv(event), deployment })
  if (!result.ok) return { ok: true, redeployed: false, warning: `stored, but the running backend was not updated: ${result.error}` }
  return { ok: true, redeployed: true }
})

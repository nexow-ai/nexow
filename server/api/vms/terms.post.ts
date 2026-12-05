// POST /api/vms/terms { version } — record acceptance of the PC acceptable-use terms.
import { vmDeps } from '../../utils/vm/routeContext'
import { VM_TERMS_VERSION } from '~/widgets/vm/terms'
import { requireUserId } from '../../utils/requestUser'

export default defineEventHandler(async (event) => {
  const userId = await requireUserId(event, 'Sign in to accept the terms')
  const body = (await readBody(event)) as { version?: number }
  if (body?.version !== VM_TERMS_VERSION) {
    throw createError({ statusCode: 400, statusMessage: `terms version must be ${VM_TERMS_VERSION}` })
  }
  const { error } = await vmDeps(event).supabase.rpc('accept_vm_terms', { p_user: userId, p_version: VM_TERMS_VERSION })
  if (error) throw createError({ statusCode: 500, statusMessage: 'Could not record acceptance' })
  return { ok: true, version: VM_TERMS_VERSION }
})

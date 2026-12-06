// POST /api/vms/remove { id? , vmKey? } — permanently destroy a PC (server + snapshot) and
// tombstone the row. Accepts the DB id (a VM manager) or the vm_key stamped in a widget's
// code (the Library-entry delete, which only has the code). The only path that deletes
// user data.
import { vmDeps } from '../../utils/vm/routeContext'
import { removeVm, removeVmByKey } from '../../utils/vm/service'
import { requireUserId } from '../../utils/requestUser'

export default defineEventHandler(async (event) => {
  const userId = await requireUserId(event, 'Sign in to remove your PC')
  const body = (await readBody(event)) as { id?: string; vmKey?: string }
  const deps = vmDeps(event)
  if (typeof body?.id === 'string' && body.id) return { ok: true, vm: await removeVm(deps, userId, body.id) }
  if (typeof body?.vmKey === 'string' && body.vmKey) {
    const vm = await removeVmByKey(deps, userId, body.vmKey)
    return { ok: true, removed: !!vm }
  }
  throw createError({ statusCode: 400, statusMessage: 'missing id or vmKey' })
})

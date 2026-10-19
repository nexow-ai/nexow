// GET /api/vms — the caller's PCs (not removed), newest first. Read via the service role
// but scoped to the caller's user id; the client keeps a live view via the Realtime
// subscription on virtual_machines (owner-select RLS is the delivery boundary).
import { requireVmUser, vmDeps } from '../../utils/vm/routeContext'
import { listVms } from '../../utils/vm/service'

export default defineEventHandler(async (event) => {
  const userId = await requireVmUser(event, 'see your PCs')
  const vms = await listVms(vmDeps(event), userId)
  return { vms }
})

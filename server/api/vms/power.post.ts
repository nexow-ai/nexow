// POST /api/vms/power { id, action: 'stop' | 'start' } — suspend or resume the caller's PC
// per its suspend_mode.
import { vmDeps, requireVmEngine } from '../../utils/vm/routeContext'
import { suspendVm, resumeVm } from '../../utils/vm/service'
import { requireUserId } from '../../utils/requestUser'

export default defineEventHandler(async (event) => {
  requireVmEngine(event)
  const userId = await requireUserId(event, 'Sign in to change your PC')
  const body = (await readBody(event)) as { id?: string; action?: string }
  const id = typeof body?.id === 'string' ? body.id : ''
  if (!id) throw createError({ statusCode: 400, statusMessage: 'missing id' })
  const deps = vmDeps(event)
  if (body?.action === 'stop') return { vm: await suspendVm(deps, userId, id, 'user') }
  if (body?.action === 'start') return { vm: await resumeVm(deps, userId, id) }
  throw createError({ statusCode: 400, statusMessage: "action must be 'stop' or 'start'" })
})

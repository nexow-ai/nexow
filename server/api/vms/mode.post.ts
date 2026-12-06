// POST /api/vms/mode { id, suspendMode } — change how a PC persists when stopped.
import { vmDeps } from '../../utils/vm/routeContext'
import { setSuspendMode } from '../../utils/vm/service'
import type { VmSuspendMode } from '~/widgets/vm/types'
import { requireUserId } from '../../utils/requestUser'

export default defineEventHandler(async (event) => {
  const userId = await requireUserId(event, 'Sign in to change your PC')
  const body = (await readBody(event)) as { id?: string; suspendMode?: string }
  const id = typeof body?.id === 'string' ? body.id : ''
  if (!id) throw createError({ statusCode: 400, statusMessage: 'missing id' })
  const mode = body?.suspendMode as VmSuspendMode
  if (mode !== 'hibernate' && mode !== 'keep_alive') throw createError({ statusCode: 400, statusMessage: 'invalid suspendMode' })
  return { vm: await setSuspendMode(vmDeps(event), userId, id, mode) }
})

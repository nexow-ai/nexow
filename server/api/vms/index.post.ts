// POST /api/vms { os, size, suspendMode } — launch a new PC.
// Preconditions: engine on, terms accepted, within tier caps. The server mints the
// vm_key (stamped into the widget code by the client) so two PCs never collide.
import { vmDeps, requireVmEngine, requireVmTerms, requireVmLaunchAllowed } from '../../utils/vm/routeContext'
import { launchVm } from '../../utils/vm/service'
import { VM_USERNAME_RE, VM_PASSWORD_MIN, VM_PASSWORD_MAX } from '~/widgets/vm/types'
import type { VmOs, VmSize, VmSuspendMode } from '~/widgets/vm/types'
import { requireUserId } from '../../utils/requestUser'

const OSES: VmOs[] = ['windows', 'ubuntu', 'kali']
const SIZES: VmSize[] = ['small', 'medium', 'large']
const MODES: VmSuspendMode[] = ['hibernate', 'keep_alive']

export default defineEventHandler(async (event) => {
  requireVmEngine(event)
  const userId = await requireUserId(event, 'Sign in to launch a PC')
  const body = (await readBody(event)) as { os?: string; size?: string; suspendMode?: string; username?: string; password?: string }
  const os = body?.os as VmOs
  const size = (body?.size as VmSize) || 'small'
  const suspendMode = (body?.suspendMode as VmSuspendMode) || 'hibernate'
  if (!OSES.includes(os)) throw createError({ statusCode: 400, statusMessage: 'invalid os' })
  if (!SIZES.includes(size)) throw createError({ statusCode: 400, statusMessage: 'invalid size' })
  if (!MODES.includes(suspendMode)) throw createError({ statusCode: 400, statusMessage: 'invalid suspendMode' })

  let credentials: { username: string; password: string } | undefined
  if (os !== 'windows') {
    const username = String(body?.username ?? '')
    const password = String(body?.password ?? '')
    if (!VM_USERNAME_RE.test(username) || username === 'root') throw createError({ statusCode: 400, statusMessage: 'invalid username' })
    if (password.length < VM_PASSWORD_MIN || password.length > VM_PASSWORD_MAX) throw createError({ statusCode: 400, statusMessage: 'invalid password length' })
    credentials = { username, password }
  }

  const deps = vmDeps(event)
  await requireVmTerms(deps, userId)
  await requireVmLaunchAllowed(deps, userId, size)

  const vmKey = crypto.randomUUID()
  const vm = await launchVm(deps, { userId, vmKey, os, size, suspendMode, credentials })
  return { vm }
})

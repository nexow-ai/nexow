// POST /api/vms/console { id } — a short-lived console (noVNC wss+password, or an iframe
// url) for the caller's running PC. The provider API token never leaves the server.
// Flat route (id in body, not a path param) to keep the Nitro typed-route union small.
import { vmDeps, requireVmEngine } from '../../utils/vm/routeContext'
import { vmConsole } from '../../utils/vm/service'
import { requireUserId } from '../../utils/requestUser'

export default defineEventHandler(async (event) => {
  requireVmEngine(event)
  const userId = await requireUserId(event, 'Sign in to open the console')
  const body = (await readBody(event)) as { id?: string }
  const id = typeof body?.id === 'string' ? body.id : ''
  if (!id) throw createError({ statusCode: 400, statusMessage: 'missing id' })
  return { console: await vmConsole(vmDeps(event), userId, id) }
})

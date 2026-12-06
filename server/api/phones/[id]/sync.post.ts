// Advance the phone one step, now. The browser calls this while a phone widget is
// on screen — every few seconds during a transition (provisioning, starting,
// saving), every ~20 s otherwise — the only driver on deployments with no cron,
// and what idle-saves a phone nobody is streaming. Same claim as the sweep, so the
// two never run the same row at once: a lost claim answers `busy` and the row as
// it was.

import { clientPhone } from '~/utils/phones/phoneKind'
import { requirePhonesConfig } from '../../../utils/phones/config'
import { loadOwnedPhone, phoneDeps, runPhoneStep } from '../../../utils/phones/runner'
import { uuidParam } from '../../../utils/phones/routes'
import { serviceRoleClient } from '../../../utils/supabaseService'
import { requireUserId } from '../../../utils/requestUser'

export default defineEventHandler(async (event) => {
  const userId = await requireUserId(event, 'Sign in to use phones')
  const config = requirePhonesConfig(event)
  const id = uuidParam(event, 'id')
  const db = serviceRoleClient()
  const row = await loadOwnedPhone(db, userId, id)
  if (!row) throw createError({ statusCode: 404, statusMessage: 'No such phone' })

  setResponseHeader(event, 'cache-control', 'no-store')
  try {
    const result = await runPhoneStep(db, row, phoneDeps(db, config), '/api/phones/sync')
    if (result.kind === 'busy') return { phone: clientPhone(result.row), busy: true }
    return { phone: clientPhone(result.row) }
  } catch (err) {
    console.warn('[phones] sync step failed', id, err instanceof Error ? err.message : err)
    const after = await loadOwnedPhone(db, userId, id)
    return { phone: clientPhone(after), failed: true }
  }
})

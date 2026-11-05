// Answer a trade confirmation a server-side Copilot run is waiting on.
//
// The run parked a `pending_confirm` on its row (place_order / close_position);
// every device the owner has open shows the same dialog, and the first answer
// wins. The runner polls the row and executes ONLY on 'approved' — a decline, a
// timeout, or a cancel all mean the trade is not placed.

import type { Json } from '~/types/database.types'
import type { CopilotRunConfirm } from '../../../../../app/copilot/copilotRun'
import { requestUserId } from '../../../../utils/requestUser'
import { serviceRoleClient } from '../../../../utils/supabaseService'

interface ConfirmBody {
  toolUseId?: string
  approved?: boolean
}

export default defineEventHandler(async (event) => {
  const userId = await requestUserId(event)
  if (!userId) throw createError({ statusCode: 401, statusMessage: 'Sign in first' })
  const id = getRouterParam(event, 'id') ?? ''
  if (!/^[0-9a-f-]{36}$/i.test(id)) throw createError({ statusCode: 400, statusMessage: 'Bad run id' })
  const body = await readBody<ConfirmBody>(event)
  const toolUseId = typeof body?.toolUseId === 'string' ? body.toolUseId : ''
  if (!toolUseId) throw createError({ statusCode: 400, statusMessage: 'Missing toolUseId' })

  const db = serviceRoleClient()
  const { data: run, error } = await db.from('copilot_runs').select('id, status, pending_confirm').eq('id', id).eq('user_id', userId).maybeSingle()
  if (error) throw createError({ statusCode: 500, statusMessage: 'Could not read the run' })
  if (!run) throw createError({ statusCode: 404, statusMessage: 'No such run' })
  const pending = run.pending_confirm as CopilotRunConfirm | null
  if (!pending || pending.toolUseId !== toolUseId) return { ok: false, reason: 'not-pending' }
  if (pending.decision) return { ok: true, decision: pending.decision, first: false }

  const decided: CopilotRunConfirm = {
    ...pending,
    decision: body?.approved === true ? 'approved' : 'declined',
    decidedAt: Date.now()
  }
  const { error: confirmError } = await db.from('copilot_runs').update({ pending_confirm: decided as unknown as Json }).eq('id', id)
  if (confirmError) throw createError({ statusCode: 503, statusMessage: 'Could not record the confirmation' })
  return { ok: true, decision: decided.decision, first: true }
})

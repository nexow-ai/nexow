// One phone, as its owner sees it. A pure read through RLS — no provider call
// (GET routes are not rate-limited by the guard, so nothing here may cost anything).

import { clientPhone } from '~/utils/phones/phoneKind'
import { requestClient, requireUserId } from '../../utils/requestUser'
import { uuidParam } from '../../utils/phones/routes'

export default defineEventHandler(async (event) => {
  await requireUserId(event, 'Sign in to use phones')
  const id = uuidParam(event, 'id')
  const client = await requestClient(event)
  const { data, error } = await client.from('phones').select('*').eq('id', id).maybeSingle()
  if (error) throw createError({ statusCode: 503, statusMessage: 'Could not read the phone' })
  if (!data) throw createError({ statusCode: 404, statusMessage: 'No such phone' })
  setResponseHeader(event, 'cache-control', 'no-store')
  return { phone: clientPhone(data) }
})

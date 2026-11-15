import { serverSupabaseClient } from '#supabase/server'
import { requireCollabTier, requireCollabSessionSlot } from '~~/server/utils/collabAccess'
import { serviceRoleClient } from '~~/server/utils/supabaseService'
import { collabSeats, collabSessionLimit } from '~/billing/collabTiers'
import { dataRpc } from '~/widgets/dataCollab/contracts'
import { appTable } from '~~/server/utils/widgetApps/deployments'
import { validateDataSource } from '~/widgets/dataCollab/source'
import type { DataSource } from '~/widgets/dataCollab/contracts'

export default defineEventHandler(async event => {
  const client = await serverSupabaseClient(event)
  if (!(await dataRpc<boolean>(client, 'widget_data_authorized'))) throw createError({ statusCode: 403, statusMessage: 'Sign in with the required verification to collaborate' })
  const { userId, tier } = await requireCollabTier(event, 'host')
  const body = await readBody<Record<string, unknown>>(event)
  if (!body || JSON.stringify(body).length > 3_000_000) throw createError({ statusCode: 400, statusMessage: 'Shared widget is too large' })
  const widgetId = typeof body.widgetId === 'string' ? body.widgetId.trim() : ''
  const title = typeof body.title === 'string' ? body.title.trim() : ''
  let source: DataSource
  try { source = validateDataSource(body.source) } catch { throw createError({ statusCode: 400, statusMessage: 'A valid frontend widget source is required' }) }
  if (!widgetId || widgetId.length > 200 || !title || title.length > 120) throw createError({ statusCode: 400, statusMessage: 'A built widget and title are required' })
  if (!Array.isArray(body.profiles) || body.profiles.length > 64 || body.profiles.some(id => typeof id !== 'string' || !/^[0-9a-f-]{36}$/i.test(id))) throw createError({ statusCode: 400, statusMessage: 'Choose valid friends' })
  if (!Array.isArray(body.items) || body.items.length > 1000) throw createError({ statusCode: 400, statusMessage: 'Too many data keys to share' })
  const db = serviceRoleClient()
  const { data: existing, error: existingError } = await appTable<{ id: string }>(db, 'widget_data_sessions').select('id').eq('owner_id', userId).eq('widget_id', widgetId).eq('active', true).maybeSingle()
  if (existingError) throw createError({ statusCode: 503, statusMessage: 'Could not verify collaboration' })
  if (!existing) await requireCollabSessionSlot(event, userId, tier)
  try {
    const id = await dataRpc<string>(db, 'create_widget_data_session', { p_owner: userId, p_widget: widgetId, p_title: title, p_source: source, p_items: body.items, p_profiles: [...new Set(body.profiles)], p_seat_limit: collabSeats(tier), p_session_limit: collabSessionLimit(tier) })
    return { id }
  } catch (error) {
    const message = error instanceof Error ? error.message : ''
    const known = ['widget_not_owned', 'not_a_friend', 'seat_limit', 'session_limit', 'invalid_source', 'invalid_items', 'personal_data_conflict'].find(key => message.includes(key))
    throw createError({ statusCode: known === 'personal_data_conflict' ? 409 : known ? 400 : 500, statusMessage: known ?? 'Could not invite friends' })
  }
})

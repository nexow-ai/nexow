import { requestClient } from '~~/server/utils/requestUser'
import { requireCollabTier, requireCollabSessionSlot } from '~~/server/utils/collabAccess'
import { serviceRoleClient } from '~~/server/utils/supabaseService'
import { collabSeats, collabSessionLimit } from '~/billing/collabTiers'
import { dataRpc } from '~/widgets/dataCollab/contracts'
import { appTable } from '~~/server/utils/widgetApps/deployments'
import { dataSourceOf, validateDataSource } from '~/widgets/dataCollab/source'
import { readWidgetEmbed } from '~~/server/utils/widgetEmbed'
import type { DataSource } from '~/widgets/dataCollab/contracts'

export default defineEventHandler(async event => {
  const client = await requestClient(event)
  if (!(await dataRpc<boolean>(client, 'widget_data_authorized'))) throw createError({ statusCode: 403, statusMessage: 'Sign in with the required verification to collaborate' })
  const { userId, tier } = await requireCollabTier(event, 'host')
  const body = await readBody<Record<string, unknown>>(event)
  if (!body || JSON.stringify(body).length > 3_000_000) throw createError({ statusCode: 400, statusMessage: 'Shared widget is too large' })
  const widgetId = typeof body.widgetId === 'string' ? body.widgetId.trim() : ''
  const title = typeof body.title === 'string' ? body.title.trim() : ''
  if (!widgetId || widgetId.length > 200 || !title || title.length > 120) throw createError({ statusCode: 400, statusMessage: 'A built widget and title are required' })
  // Native clients have no IndexedDB outbox. Seed from their authoritative
  // cloud widget after the running frame has drained its pending writes.
  let source: DataSource
  let revision: Record<string, unknown> | null = null
  let items = body.items
  try {
    if (body.source === undefined) {
      const embed = await readWidgetEmbed(serviceRoleClient(), userId, widgetId, true)
      if (!embed) throw new Error('widget_not_owned')
      source = dataSourceOf(embed)
      revision = { ...embed.sourceRevision, source: { code: embed.code, files: embed.files ?? null } }
      items = [
        ...Object.entries(embed.state ?? {}).map(([key, value]) => ({ kind: 'state', key, value })),
        ...(embed.storeItems ?? []).map(item => ({ kind: 'store', key: item.key, value: item.value }))
      ]
    } else source = validateDataSource(body.source)
  } catch { throw createError({ statusCode: 400, statusMessage: 'A valid independent frontend widget source is required' }) }
  if (!Array.isArray(body.profiles) || body.profiles.length > 64 || body.profiles.some(id => typeof id !== 'string' || !/^[0-9a-f-]{36}$/i.test(id))) throw createError({ statusCode: 400, statusMessage: 'Choose valid friends' })
  if (!Array.isArray(items) || items.length > 1000) throw createError({ statusCode: 400, statusMessage: 'Too many data keys to share' })
  const db = serviceRoleClient()
  const { data: existing, error: existingError } = await appTable<{ id: string }>(db, 'widget_data_sessions').select('id').eq('owner_id', userId).eq('widget_id', widgetId).eq('active', true).maybeSingle()
  if (existingError) throw createError({ statusCode: 503, statusMessage: 'Could not verify collaboration' })
  if (!existing) await requireCollabSessionSlot(event, userId, tier)
  try {
    const id = await dataRpc<string>(db, revision ? 'create_widget_data_session_native' : 'create_widget_data_session', { p_owner: userId, p_widget: widgetId, p_title: title, p_source: source, p_items: items, p_profiles: [...new Set(body.profiles)], p_seat_limit: collabSeats(tier), p_session_limit: collabSessionLimit(tier), ...(revision ? { p_revision: revision } : {}) })
    return { id }
  } catch (error) {
    const message = error instanceof Error ? error.message : ''
    const known = ['widget_not_owned', 'not_a_friend', 'seat_limit', 'session_limit', 'invalid_source', 'invalid_items', 'personal_data_conflict', 'source_conflict'].find(key => message.includes(key))
    throw createError({ statusCode: known === 'personal_data_conflict' || known === 'source_conflict' ? 409 : known ? 400 : 500, statusMessage: known ?? 'Could not invite friends' })
  }
})

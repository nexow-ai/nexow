// POST /api/widget-app/<id>/identity — store how this widget presents itself once installed.
//
// The dashboard writes `head.pwa` through its own replication, so this is for the apps host,
// which has no replication running and no local copy of the head. It's the same
// read-modify-write the mobile app does for `icon`: reads through the caller's RLS client and
// spreads what it found, so every other field rides along untouched.

import { createError, defineEventHandler, getRouterParam, readBody, setResponseHeader } from 'h3'
import type { Json } from '~/types/database.types'
import { parseWidgetPwa } from '~/widgets/pwa/identity'
import { requestClient, requestUserId } from '~~/server/utils/requestUser'
import { assertSafeWidgetId } from '~~/server/utils/widgetEmbed'

export default defineEventHandler(async (event) => {
  setResponseHeader(event, 'cache-control', 'no-store')
  const widgetId = assertSafeWidgetId(getRouterParam(event, 'id') ?? '')
  const userId = await requestUserId(event)
  if (!userId) throw createError({ statusCode: 401, statusMessage: 'Sign in to install this widget' })

  const body = await readBody<{ pwa?: unknown }>(event)
  const pwa = parseWidgetPwa(body?.pwa)
  if (!pwa) throw createError({ statusCode: 400, statusMessage: 'Invalid app identity' })

  const db = await requestClient(event)
  const { data: row, error: readError } = await db
    .from('user_docs')
    .select('data, deleted')
    .eq('user_id', userId)
    .eq('collection', 'widget')
    .eq('doc_id', widgetId)
    .maybeSingle()
  if (readError) throw createError({ statusCode: 500, statusMessage: 'Could not read the widget' })
  if (!row || row.deleted) throw createError({ statusCode: 404, statusMessage: 'Widget unavailable' })

  const { error } = await db.from('user_docs').upsert(
    {
      user_id: userId,
      collection: 'widget',
      doc_id: widgetId,
      data: { ...(row.data as Record<string, unknown>), pwa } as unknown as Json,
      deleted: false,
      origin: 'widget-app'
    },
    { onConflict: 'user_id,collection,doc_id' }
  )
  if (error) throw createError({ statusCode: 500, statusMessage: 'Could not save the app identity' })
  return { pwa }
})

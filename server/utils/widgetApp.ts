import { createError, setHeader, type H3Event } from 'h3'
import { serverSupabaseClient } from '#supabase/server'
import type { Database } from '~/types/database.types'
import { assertSafeWidgetId, readWidgetEmbed } from './widgetEmbed'

/** Cookie session validated by Auth; all reads use the caller's RLS client. */
export async function readWidgetApp(event: H3Event, rawId: string) {
  setHeader(event, 'cache-control', 'private, no-store')
  setHeader(event, 'vary', 'Cookie')
  const id = assertSafeWidgetId(rawId)
  const db = await serverSupabaseClient<Database>(event)
  const { data, error } = await db.auth.getUser()
  if (error && (error.status === 0 || (error.status ?? 0) >= 500)) {
    throw createError({ statusCode: 503, statusMessage: 'Sign-in service temporarily unavailable' })
  }
  if (error || !data.user) throw createError({ statusCode: 401, statusMessage: 'Sign in to open this widget' })
  const widget = await readWidgetEmbed(db, data.user.id, id)
  if (!widget) throw createError({ statusCode: 404, statusMessage: 'Widget unavailable or access not granted' })
  return widget
}

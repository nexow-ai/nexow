import { createError, setHeader, type H3Event } from 'h3'
import { serverSupabaseClient } from '#supabase/server'
import type { Database } from '~/types/database.types'
import { assertSafeWidgetId, readWidgetEmbed } from './widgetEmbed'

/** The widget's last rendered still, as served for a Home Screen icon. */
export interface WidgetAppThumbnail { type: string, bytes: Uint8Array }

// The web stores a widget's last frame as a small square data URL (360×360 JPEG
// today). Anything else, or anything implausibly large, is not served as an icon.
const THUMBNAIL_RE = /^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/]+={0,2})$/
const MAX_THUMBNAIL_CHARS = 1_500_000

export function decodeWidgetThumbnail(dataUrl: unknown): WidgetAppThumbnail | null {
  if (typeof dataUrl !== 'string' || dataUrl.length > MAX_THUMBNAIL_CHARS) return null
  const m = THUMBNAIL_RE.exec(dataUrl)
  if (!m) return null
  const binary = atob(m[2]!)
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i)
  return { type: m[1]!, bytes }
}

/** Cookie session validated by Auth; all reads use the caller's RLS client. */
async function widgetAppSession(event: H3Event, rawId: string) {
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
  return { db, userId: data.user.id, id, widget }
}

export async function readWidgetApp(event: H3Event, rawId: string) {
  return (await widgetAppSession(event, rawId)).widget
}

/**
 * The widget plus, when its owner chose no icon, its last rendered still — the
 * picture the mobile grid shows — so the Home Screen icon matches the app.
 */
export async function readWidgetAppIcon(event: H3Event, rawId: string) {
  const { db, userId, id, widget } = await widgetAppSession(event, rawId)
  if (widget.icon?.url) return { widget, thumbnail: null }
  const { data } = await db
    .from('user_docs')
    .select('data, deleted')
    .eq('user_id', userId)
    .eq('collection', 'thumbnail')
    .eq('doc_id', id)
    .maybeSingle()
  const row = data as { data?: { dataUrl?: unknown } | null, deleted?: boolean } | null
  const thumbnail = row && !row.deleted ? decodeWidgetThumbnail(row.data?.dataUrl) : null
  return { widget, thumbnail }
}
